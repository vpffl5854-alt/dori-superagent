/**
 * The 맥손 tab as the Herdr app sees it: which tabs exist, closing them and opening a fresh one running `mac serve`.
 * Kept out of deploy-restart.ts so that file stays under the 250-line cap and the app's argv has one home.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** The app path is read when the tab is driven, not at import: a process whose HOME changes later must follow it. */
const herdrApp = (): string => join(process.env["HOME"] ?? "", ".local/bin/herdr-app");
export const MAC_SPACE = "슈퍼도리";
export const MAC_TAB = "맥손";
const MAC_CMD = "dori-skill mac serve";

/** The app cannot be asked at all (not installed, not running, bad JSON): the check is skipped, not failed. */
export const UNREACHABLE = "herdr-app unreachable";

const unreachable = (cause: unknown): Error => {
  const why = cause instanceof Error ? cause.message : String(cause);
  return new Error(`${UNREACHABLE}: ${why.slice(0, 160)}`);
};

type HerdrSpace = {
  id: string;
  name: string;
  tabs?: { id: string; name: string; terminals?: { terminal: string }[] }[];
};

/** The app's tab commands, parsed here so a failed `tab.close` is a throw rather than a silent "no tab found". */
const tab = async (verb: "close" | "new", args: readonly string[]): Promise<void> => {
  // oxlint-disable-next-line typescript/await-thenable -- Bun.spawn returns a promise; the rule reads it as sync here
  const r = await Bun.spawn([herdrApp(), "do", `tab.${verb}`, ...args], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(r.stderr).text()) || (await new Response(r.stdout).text());
  const code = await r.exited;
  if (code !== 0) throw new Error(`herdr-app tab.${verb}: ${out.trim().slice(0, 160)}`);
};

/** The app's spaces as `ls` reports them, so a tab is opened in the space by its id (the app's own name for it). */
const macSpaces = async (): Promise<HerdrSpace[]> => {
  let r: ReturnType<typeof Bun.spawn>;
  try {
    r = Bun.spawn([herdrApp(), "ls"], { stdout: "pipe", stderr: "pipe" });
  } catch (e) {
    throw unreachable(e);
  }
  const raw = await new Response(r.stdout as ReadableStream<Uint8Array>).text();
  if ((await r.exited) !== 0) throw unreachable(new Error("herdr-app ls failed"));
  try {
    return (JSON.parse(raw) as { spaces?: HerdrSpace[] }).spaces ?? [];
  } catch (e) {
    throw unreachable(e);
  }
};

/** The 맥손 tabs in `space`, settled ones included; throws when there is no such space. */
export const macTabs = async (space: string): Promise<{ id: string; name: string }[]> => {
  const found = (await macSpaces()).find((s) => s.name === space || s.id === space);
  if (!found) throw new Error(`no ${space} space`);
  return (found.tabs ?? []).filter((t) => t.name === MAC_TAB);
};

/** `herdr-app do tab.new` arguments for a fresh 맥손 tab in `spaceId`: the space by id, the folder.
 *
 * No `--argv`/`--task`: `tab.new`'s `argv` names an agent program with `task` as its first message, and a shell page would
 * be a bare shell that serves nothing (2026-12-10 review, HIGH). The serve is typed into the new terminal instead, the same
 * way `ops/host/mac-hand` starts it.
 */
export const tabNewArgs = (spaceId: string, folder: string): string[] => [
  "--space",
  spaceId,
  "--name",
  MAC_TAB,
  "--folder",
  folder,
];

/** The terminal id of the 맥손 tab in `spaceId`, as the app lists it; `undefined` when the tab has no terminal yet. */
const macTerminal = async (spaceId: string): Promise<string | undefined> => {
  // oxlint-disable-next-line typescript/await-thenable -- Bun.spawn returns a promise; the rule reads it as sync here
  const r = await Bun.spawn([herdrApp(), "ls"], { stdout: "pipe", stderr: "pipe" });
  const raw = await new Response(r.stdout).text();
  const code = await r.exited;
  if (code !== 0) throw new Error("herdr-app ls failed");
  const space = (JSON.parse(raw) as { spaces?: HerdrSpace[] }).spaces?.find(
    (s) => s.id === spaceId || s.name === MAC_SPACE,
  );
  return (space?.tabs ?? []).find((t) => t.name === MAC_TAB)?.terminals?.[0]?.terminal;
};

/** A terminal address the app reports: `t<digits>`, nothing else. Anything else is not typed into a shell. */
const TERMINAL_ID = /^t[0-9]+$/;

/** The shell the serve is typed into needs only these to start `dori-skill mac serve`; every other variable stays home. */
const PAGE_ENV = new Set(["HOME", "PATH", "SHELL", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "XDG_RUNTIME_DIR"]);

/** The `hc send` argv and environment a serve start uses: the address is checked, the text follows `--` literally. */
export const serveArgs = (
  terminal: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { argv: string[]; env: Record<string, string | undefined> } | { refused: string } => {
  if (!TERMINAL_ID.test(terminal)) return { refused: "herdr-app named a terminal that is not t<digits>" };
  // The deploy may run inside a Herdr pane: the new page's shell must not inherit the deploy's terminal (inHerdr refuses).
  const passed: Record<string, string | undefined> = { ...env };
  delete passed["HC_TERMINAL_ID"];
  delete passed["HC_SCOPE"];
  // The page only needs to find its tools and its home: passing the deploy's whole environment put every token it holds
  // (DORI_SLACK_TOKEN, the vault variables, ...) into a long-lived interactive shell (2026-12-10 review).
  for (const key of Object.keys(passed)) {
    if (!PAGE_ENV.has(key)) delete passed[key];
  }
  // The page's shell is not a login shell, so the rc line that puts the bun bin dir on PATH never runs there: without it
  // `dori-skill mac serve` dies with "command not found" while the restart reports success (2026-12-10 review).
  const home = env["HOME"] ?? "";
  const toolPath = [join(home, ".bun/bin"), join(home, ".local/bin")].join(":");
  passed["PATH"] = passed["PATH"] ? `${toolPath}:${passed["PATH"]}` : toolPath;
  return {
    argv: [join(env["HOME"] ?? "", ".local/bin/hc"), "send", "--", terminal, MAC_CMD],
    env: Object.fromEntries(Object.entries(passed).filter(([, v]) => v !== undefined)) as Record<string, string>,
  };
};
const startServe = async (terminal: string, folder: string): Promise<void> => {
  const plan = serveArgs(terminal);
  if ("refused" in plan) throw new Error(plan.refused);
  const [cmd = "", ...argv] = plan.argv;
  // oxlint-disable-next-line typescript/await-thenable -- Bun.spawn returns a promise; the rule reads it as sync here
  const r = await Bun.spawn([cmd, ...argv], {
    cwd: folder,
    env: plan.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = (await new Response(r.stderr).text()) || (await new Response(r.stdout).text());
  if ((await r.exited) !== 0) throw new Error(`hc send mac serve: ${out.trim().slice(0, 160)}`);
};

/**
 * Stops the 맥손 tab and opens a fresh one: `tab.close` ends its terminal and what runs in it (bun `mac serve`
 * included), and only then `tab.new` puts the tab back in the space running `mac serve`. A settled tab (`tab.settle`,
 * out of sight but still serving) is found by name here too, where the space's selected tab would miss it.
 */
export const macTab = async (
  sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
  closeTries = 20,
  liveRepo?: string,
): Promise<void> => {
  // Everything the new tab needs is settled BEFORE the old one is closed (2026-12-10 review, MEDIUM): a missing space or
  // folder used to surface after `tab.close`, leaving the serve stopped with no tab to bring it back.
  // The space by its id, as `ls` names it: the name is what a person reads, and the app opens a tab in `--space` by id.
  const space = (await macSpaces()).find((s) => s.name === MAC_SPACE || s.id === MAC_SPACE);
  if (!space) throw new Error(`no ${MAC_SPACE} space`);
  const home = process.env["HOME"] ?? "";
  // The live checkout when configured (`liveRepo`), else the one beside this repo (what the tests make).
  const isRepo = (p: string): boolean => existsSync(join(p, "skills/dori-mode/scripts/src"));
  const repo = [liveRepo, join(home, "dori-superagent"), join(home, ".dori-superagent")].find(
    (p): p is string => typeof p === "string" && isRepo(p),
  );
  const folder = join(home, ".dori-superagent");
  if (!repo) throw new Error(`no dori checkout to serve from (${folder})`);
  mkdirSync(folder, { recursive: true });
  for (const t of await macTabs(MAC_SPACE)) await tab("close", ["--id", t.id, "--confirmed", "true"]);
  // Closing may take a moment to leave the list; a tab left behind would make the new one the second 맥손.
  for (let i = 0; i < closeTries && (await macTabs(MAC_SPACE)).length > 0; i++) await sleep(250);
  const left = await macTabs(MAC_SPACE);
  if (left.length > 0) throw new Error(`old 맥손 tab did not close (${left.map((t) => t.id).join(", ")})`);
  await tab("new", tabNewArgs(space.id, folder));
  // The page is a bare shell; the serve has to be started in it, or the reopen heals nothing.
  for (let i = 0; i < closeTries; i++) {
    const terminal = await macTerminal(space.id);
    if (terminal) {
      await startServe(terminal, folder);
      return;
    }
    await sleep(150);
  }
  throw new Error("new 맥손 tab has no terminal to start mac serve in");
};

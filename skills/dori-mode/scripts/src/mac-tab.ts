/**
 * The 맥손 tab as the Herdr app sees it: which tabs exist, closing them and opening a fresh one running `mac serve`.
 * Kept out of deploy-restart.ts so that file stays under the 250-line cap and the app's argv has one home.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

/** The app path is read when the tab is driven, not at import: a process whose HOME changes later must follow it. */
const herdrApp = (): string => join(process.env["HOME"] ?? "", ".local/bin/herdr-app");
export const MAC_SPACE = "슈퍼도리";
export const MAC_TAB = "맥손";

type HerdrSpace = { id: string; name: string; tabs?: { id: string; name: string }[] };

/** The app's tab commands, parsed here so a failed `tab.close` is a throw rather than a silent "no tab found". */
const tab = async (verb: "close" | "new", args: readonly string[]): Promise<void> => {
  const r = await Bun.spawn([herdrApp(), "do", `tab.${verb}`, ...args], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(r.stderr).text()) || (await new Response(r.stdout).text());
  if ((await r.exited) !== 0) throw new Error(`herdr-app tab.${verb}: ${out.trim().slice(0, 160)}`);
};

/** The app's spaces as `ls` reports them, so a tab is opened in the space by its id (the app's own name for it). */
const macSpaces = async (): Promise<HerdrSpace[]> => {
  const r = await Bun.spawn([herdrApp(), "ls"], { stdout: "pipe", stderr: "pipe" });
  const raw = await new Response(r.stdout).text();
  if ((await r.exited) !== 0) throw new Error("herdr-app ls failed");
  return (JSON.parse(raw) as { spaces?: HerdrSpace[] }).spaces ?? [];
};

/** The 맥손 tabs in `space`, settled ones included; throws when there is no such space. */
export const macTabs = async (space: string): Promise<{ id: string; name: string }[]> => {
  const found = (await macSpaces()).find((s) => s.name === space || s.id === space);
  if (!found) throw new Error(`no ${space} space`);
  return (found.tabs ?? []).filter((t) => t.name === MAC_TAB);
};

/**
 * Whether this Mac has no 맥손 tab at all: a tab that exists but runs no serve is the state a restart heals. Asked of the
 * app's own tab list, not of `hc ls` (2026-12-10 review of #41): hc lists terminals by name and misses a settled tab,
 * which is exactly the bare-shell tab left behind when a serve dies.
 */
export const noMacTab = async (): Promise<boolean> => {
  try {
    return (await macTabs(MAC_SPACE)).length === 0;
  } catch (e) {
    // No 슈퍼도리 space is no tab; an unreadable app is a failure the caller sees instead of a silent skip.
    if (e instanceof Error && e.message.startsWith("no ")) return true;
    throw e;
  }
};

/**
 * `mac serve` as one argv array, for the app's `--argv`: the running bun, this repo's CLI, the command. The app hands
 * it to the terminal as a program, so no shell parses it and a path with a space stays one argument.
 */
export const macServeArgv = (bunPath: string, repo: string): string[] => [
  bunPath,
  join(repo, "skills/dori-mode/scripts/src/cli.ts"),
  "mac",
  "serve",
];

/** `herdr-app do tab.new` arguments for a fresh 맥손 tab in `spaceId`: the space by id, the serve as argv. */
export const tabNewArgs = (spaceId: string, folder: string, argv: readonly string[]): string[] => [
  "--space",
  spaceId,
  "--name",
  MAC_TAB,
  "--folder",
  folder,
  "--argv",
  JSON.stringify(argv),
];

/**
 * Stops the 맥손 tab and opens a fresh one: `tab.close` ends its terminal and what runs in it (bun `mac serve`
 * included), and only then `tab.new` puts the tab back in the space running `mac serve`. A settled tab (`tab.settle`,
 * out of sight but still serving) is found by name here too, where the space's selected tab would miss it.
 */
export const macTab = async (
  sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
  closeTries = 20,
): Promise<void> => {
  for (const t of await macTabs(MAC_SPACE)) await tab("close", ["--id", t.id, "--confirmed", "true"]);
  // Closing may take a moment to leave the list; a tab left behind would make the new one the second 맥손.
  for (let i = 0; i < closeTries && (await macTabs(MAC_SPACE)).length > 0; i++) await sleep(250);
  const left = await macTabs(MAC_SPACE);
  if (left.length > 0) throw new Error(`old 맥손 tab did not close (${left.map((t) => t.id).join(", ")})`);
  // The space by its id, as `ls` names it: the name is what a person reads, and the app opens a tab in `--space` by id.
  const space = (await macSpaces()).find((s) => s.name === MAC_SPACE || s.id === MAC_SPACE);
  if (!space) throw new Error(`no ${MAC_SPACE} space`);
  const home = process.env["HOME"] ?? "";
  // The tab serves the live checkout beside this one when it is there, else this repo itself (what the tests make).
  const isRepo = (p: string): boolean => existsSync(join(p, "skills/dori-mode/scripts/src"));
  const repo =
    [join(home, "dori-superagent"), join(home, ".dori-superagent")].find(isRepo) ?? join(home, ".dori-superagent");
  await tab("new", tabNewArgs(space.id, join(home, ".dori-superagent"), macServeArgv(process.execPath, repo)));
};

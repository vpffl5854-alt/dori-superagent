/** The service side of `dori deploy`: restart the long-running services and 맥손's tab on new code, and install packages. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoriConfig } from "./config.ts";
import { macDir } from "./mac-jobs.ts";
import { MAC_SPACE, macTab, macTabs, UNREACHABLE } from "./mac-tab.ts";
import { type Ran, run } from "./run.ts";

/** One label after `kickstart -k`: restarted, left out (this Mac lacks it or the owner disabled it), or stuck. */
export const classifyRestart = (
  label: string,
  kickCode: number,
  printCode: number,
  disabledList: string,
): "restarted" | "left-out" | "stuck" => {
  if (kickCode === 0) return "restarted";
  if (printCode === 113) return "left-out";
  return new RegExp(`"${label.replace(/\./g, "\\.")}" => (true|disabled)`).test(disabledList) ? "left-out" : "stuck";
};

/** True while `mac serve` runs a job: its marker names the serving pid, and that pid is still alive. */
export const macWorking = (config: DoriConfig): boolean => {
  try {
    const pid = Number(readFileSync(macDir(config, "working"), "utf8").split(" ")[0]);
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * How the 맥손 tab is found, however it was launched: `dori-skill mac serve` and `dori mac serve` both exec into
 * `bun …/cli.ts mac serve` / `bun …/dori.js mac serve`. Only a bun process counts, so the `hc send <t> "… mac serve"`
 * that mac-hand runs for a moment is never taken for a serve that came back.
 */
export const MAC_SERVE = "^([^ ]*/)?bun .* mac serve$";
const MAC_WAIT_MS = 240_000;
const MAC_KICK_MS = 30_000;
const MAC_POLL_MS = 5_000;

/** What restarting touches, injectable so the tests drive it without launchctl or a real 맥손 tab. */
export type RestartIo = {
  readonly run: typeof run;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly macWorking: () => boolean;
  /** Marks the 맥손 tab as still on the old code (or clears the mark), so 맥손 머리 skips instead of testing old code. */
  readonly macStale: (stale: boolean) => void;
  /** Stops the 맥손 tab and opens a fresh one running `mac serve`; a throw means it could not. */
  readonly macTab: () => Promise<void>;
  /** The 맥손 tabs the app reports; throws when there is no such space (the real app, or a test's stub). */
  readonly macTabs: () => Promise<{ id: string; name: string }[]>;
};

/** Where the "맥손 tab was not restarted on the new code" mark lives; `macBlocked` reads it. */
export const macStalePath = (config: DoriConfig): string => macDir(config, "stale");

/** Why the app must not be driven: under the test runner from a HOME outside the temp dir (2026-12-10: a probe with
 * the owner's real HOME closed and reopened the live 맥손 tab). `undefined` means it may run. */
export const refusalForTest = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  temp = tmpdir(),
): string | undefined => {
  const home = env["HOME"] ?? "";
  if (env["NODE_ENV"] !== "test" || home.startsWith(temp)) return undefined;
  return `refusing to drive the real herdr-app under a test (HOME=${home}); set HOME to a temp dir`;
};

const realIo = (config: DoriConfig): RestartIo => ({
  // The env as it is now, not Bun's start-time copy: a test's PATH/HOME stubs must reach these children, and without this
  // a rig's stubs never applied and restartAll drove the real Mac (2026-12-10: the owner's 맥손 tab was restarted twice).
  run: (argv, opts) => run(argv, { ...opts, env: process.env }),
  sleep: (ms) => Bun.sleep(ms),
  now: () => Date.now(),
  macWorking: () => macWorking(config),
  macTab: async () => {
    // A test that reaches the real app has closed the owner's live 맥손 tab (2026-12-10, a probe with the real HOME).
    const refusal = refusalForTest();
    if (refusal) throw new Error(refusal);
    // The configured live checkout when there is one (the deploy's own DeployConfig field), else macTab's search.
    await macTab(undefined, undefined, (config as { readonly liveRepo?: string }).liveRepo);
  },
  macTabs: () => macTabs(MAC_SPACE),
  macStale: (stale) =>
    stale
      ? writeFileSync(macStalePath(config), new Date().toISOString())
      : rmSync(macStalePath(config), { force: true }),
});

/**
 * Restarts each service and checks it is running again; one this Mac does not have (launchctl 113) or the owner turned
 * off is left out, not counted as failed. A service the gate restarted that is not up afterwards is a failure.
 */
export const restartAll = async (
  config: DoriConfig,
  labels: readonly string[],
  io: RestartIo = realIo(config),
  /** Filled with the labels left out (missing on this Mac or turned off), so the owner sees them too. */
  leftOut: string[] = [],
  /** `herdr-app` was unreachable: the 맥손 check was skipped (its own reason), not passed and not failed. */
  skipMac: string[] = [],
): Promise<string[]> => {
  const uid = process.getuid?.() ?? 501;
  const stuck: string[] = [];
  const restarted: string[] = [];
  const disabled = (await io.run(["launchctl", "print-disabled", `gui/${uid}`], { timeoutMs: 10_000 })).out;
  for (const label of labels) {
    const target = `gui/${uid}/${label}`;
    const k = await io.run(["launchctl", "kickstart", "-k", target], { timeoutMs: 30_000 });
    const printed = k.code === 0 ? 0 : (await io.run(["launchctl", "print", target], { timeoutMs: 10_000 })).code;
    const kind = classifyRestart(label, k.code, printed, disabled);
    if (kind === "restarted") restarted.push(label);
    if (kind === "stuck") stuck.push(label);
    if (kind === "left-out") leftOut.push(label);
  }
  // A tab that cannot be reopened is a failed check, not a crash that skips the 맥손 mark and every service after it.
  await restartMac(io, uid, disabled, stuck, skipMac).catch((e: unknown) =>
    stuck.push(`mac serve (맥손 탭): ${e instanceof Error ? e.message : String(e)}`),
  );
  await io.sleep(5_000);
  // Only a job launchd keeps alive must be running now; an interval job that ran and exited is fine.
  for (const label of restarted) {
    const plist = join(process.env["HOME"] ?? "", "Library/LaunchAgents", `${label}.plist`);
    // KeepAlive true, or a dict of conditions, means launchd keeps it running; false or absent means it may exit.
    const raw = await io.run(["plutil", "-extract", "KeepAlive", "raw", "-o", "-", plist], { timeoutMs: 10_000 });
    // Exempt only a job whose plist says KeepAlive false (or none); an unreadable plist must still prove it runs.
    const readable = (await io.run(["plutil", "-lint", plist], { timeoutMs: 10_000 })).code === 0;
    const xml = async () =>
      (await io.run(["plutil", "-extract", "KeepAlive", "xml1", "-o", "-", plist], { timeoutMs: 10_000 })).code === 0;
    const kept = !readable || (raw.code === 0 ? raw.out.trim() === "true" : await xml());
    if (!kept) continue;
    // Running now, and not crash-looping on the new code: launchd's run count must not climb over ten seconds.
    const runs = async () => {
      const p = await io.run(["launchctl", "print", `gui/${uid}/${label}`], { timeoutMs: 10_000 });
      return { up: p.code === 0 && /state = running/.test(p.out), n: Number(/\bruns = (\d+)/.exec(p.out)?.[1] ?? 0) };
    };
    const first = await runs();
    if (!first.up) {
      stuck.push(label);
      continue;
    }
    await io.sleep(10_000);
    const later = await runs();
    if (!later.up || later.n > first.n) stuck.push(`${label} (계속 다시 켜짐)`);
  }
  return stuck;
};

/**
 * 맥손's queue runs in a terminal tab (`mac serve`), not launchd. A job it is running is waited for (up to 10 minutes)
 * and never killed; a tab that cannot be brought back (com.dori.mac-hand missing or off) is not stopped at all. Either
 * way the tab is marked as still on the old code, so 맥손 머리 skips rather than passing on old code.
 */
/** No 맥손 tab at all: only then is there nothing to heal. Asks the injected tab list, so a test drives this too. */
/** Only an empty list is "no 맥손 tab". A missing space is its own answer: the machine may serve elsewhere (or the
 * space was renamed), and reporting "nothing to restart" there would pass a check nobody made (2026-12-10 review). */
type Tabs = { readonly tabs: "none" | "some" } | { readonly noSpace: string };

const macTabsOrSpace = async (io: RestartIo): Promise<Tabs> => {
  try {
    return { tabs: (await io.macTabs()).length === 0 ? "none" : "some" };
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("no ")) return { noSpace: e.message };
    throw e;
  }
};

const restartMac = async (
  io: RestartIo,
  uid: number,
  disabled: string,
  stuck: string[],
  /** `herdr-app` was unreachable: the 맥손 check was skipped (its own reason), not passed and not failed. */
  skipMac: string[],
): Promise<void> => {
  try {
    const pattern = MAC_SERVE;
    // `killGroup` bounds the read itself, not just the command (2026-12-10 review of #41): a fake `pgrep` whose shell
    // keeps stdout open made `run` wait on a pipe that never ended, and restartAll never returned. The group kill ends it.
    const pgrep = (): Promise<Ran> => io.run(["pgrep", "-f", pattern], { timeoutMs: 10_000, killGroup: true });
    const up = async () => (await pgrep()).code === 0;
    // No serve is exactly the state this heals: a tab left as a bare shell after the serve died. Keep going and open the
    // tab again; only a machine with no 맥손 tab at all is nothing to do (the tab itself is the check inside macTab).
    if (!(await up())) {
      const seen = await macTabsOrSpace(io);
      if ("noSpace" in seen) {
        skipMac.push(seen.noSpace);
        return io.macStale(false);
      }
      if (seen.tabs === "none") return io.macStale(false);
    }
    // mac-hand runs as a one-shot every 300 s, so its `print` answers non-zero most of the time: that state must not
    // skip the reopen (2026-12-10 review, HIGH). It decides only whether the kickstart fallback can help.
    const hand = await io.run(["launchctl", "print", `gui/${uid}/com.dori.mac-hand`], { timeoutMs: 10_000 });
    const handOff = hand.code !== 0 || /"com\.dori\.mac-hand" => (true|disabled)/.test(disabled);
    for (let i = 0; i < 120 && io.macWorking(); i++) await io.sleep(5_000);
    if (io.macWorking()) return io.macStale(true);
    // Fresh means the old pid is gone and another one serves: an old process that outlived the stop is not a restart.
    const pids = async () => (await pgrep()).out.split("\n").filter(Boolean);
    const old = new Set(await pids());
    // The tab itself is stopped and reopened: killing the serve alone leaves the tab's shell, and every mac-hand run then
    // sees a tab it already has and types into it, so nothing ever starts a new `mac serve`. mac-hand's kickstart stays as
    // the fallback for a tab this cannot close (closed by hand, or an app that no longer takes the command).
    let closed: string | undefined;
    try {
      await io.macTab();
    } catch (e) {
      closed = e instanceof Error ? e.message : String(e);
      // The app being unreachable (no window, closed, bad JSON) is not a restart that failed: the check is skipped and
      // said, not counted (2026-12-10 review, MEDIUM). A tab that could be reached but not reopened stays a failure.
      if (closed.startsWith(UNREACHABLE)) {
        skipMac.push(closed);
        return io.macStale(false);
      }
      await io.run(["pkill", "-f", pattern], { timeoutMs: 10_000 });
    }
    for (let i = 0; i < 20 && (await pids()).some((p) => old.has(p)); i++) await io.sleep(500);
    // The page macTab opened is the one answer that counts: whatever serves there runs the new code, and a serve that
    // starts during the kickstarts (mac-hand opening its own tab then) is new code too.
    const fresh = (now: string[]) => now.length > 0 && !now.some((p) => old.has(p));
    if (fresh(await pids())) return io.macStale(false);
    if (handOff) {
      io.macStale(true);
      stuck.push(`mac serve (맥손 탭)${closed ? `: ${closed}` : ""}: mac-hand is off`);
      return;
    }
    // mac-hand may first have to open Herdr or a new tab: wait up to MAC_WAIT_MS of wall-clock time (a kickstart runs the
    // script, which can itself take a while), kickstarting again once MAC_KICK_MS has passed since the last one.
    const start = io.now();
    let kicked = Number.NEGATIVE_INFINITY;
    while (io.now() - start < MAC_WAIT_MS) {
      if (io.now() - kicked >= MAC_KICK_MS) {
        kicked = io.now();
        await io.run(["launchctl", "kickstart", `gui/${uid}/com.dori.mac-hand`], { timeoutMs: MAC_KICK_MS });
      }
      await io.sleep(MAC_POLL_MS);
      if (fresh(await pids())) return io.macStale(false);
    }
    io.macStale(true);
    stuck.push(`mac serve (맥손 탭: 옛 serve 가 안 꺼짐)${closed ? `: ${closed}` : ""}`);
  } catch (e) {
    // The app being unreachable is a skipped check, not a restart that failed (2026-12-10 review, MEDIUM).
    if (e instanceof Error && e.message.startsWith(UNREACHABLE)) {
      skipMac.push(e.message);
      return io.macStale(false);
    }
    throw e;
  }
};

/** `bun install` in the live checkout and the skill, as the upstream sync does after a merge. */
export const installIn = async (live: string): Promise<string | undefined> => {
  for (const cwd of [live, join(live, "skills/dori-mode/scripts")]) {
    const r = await run(["bun", "install", "--frozen-lockfile"], { cwd, timeoutMs: 600_000 });
    if (r.code !== 0) return `${cwd}: ${(r.err || r.out).slice(-160)}`;
  }
  return undefined;
};

/** The service side of `dori deploy`: restart the long-running services and 맥손's tab on new code, and install packages. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoriConfig } from "./config.ts";
import { macDir } from "./mac-jobs.ts";
import { superagentHost } from "./mac-host.ts";
import { MAC_SPACE, macTab, macTabs } from "./mac-tab.ts";
import { MAC_SERVE, restartMac } from "./deploy-restart-mac.ts";
import { run } from "./run.ts";

export { MAC_SERVE };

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
    const pid = Number(readFileSync(macDir(superagentHost(config), "working"), "utf8").split(" ")[0]);
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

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
export const macStalePath = (config: DoriConfig): string => macDir(superagentHost(config), "stale");

/** Why the app must not be driven: under the test runner from a HOME outside the temp dir (2026-12-10: a probe with
 * the owner's real HOME closed and reopened the live 맥손 tab). `undefined` means it may run. */
/**
 * Why the app must not be driven: from a test runner (`bun test`), or under the test runner from a HOME outside the temp
 * dir - the 2026-12-10 probe with the owner's real HOME closed and reopened the live 맥손 tab. A rig that means to drive
 * the real spawn path under `bun test` opts in with `HERDR_RIG=1`. `undefined` means it may run.
 */
export const refusalForTest = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  temp = tmpdir(),
): string | undefined => {
  const home = env["HOME"] ?? "";
  if (env["HERDR_RIG"] === "1") return undefined;
  const inTest =
    env["NODE_ENV"] === "test" || env["BUN_TEST"] === "1" || /bun-test|bun test/.test(process.argv.join(" "));
  if (!inTest || home.startsWith(temp)) return undefined;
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
export const installIn = async (live: string): Promise<string | undefined> => {
  for (const cwd of [live, join(live, "skills/dori-mode/scripts")]) {
    const r = await run(["bun", "install", "--frozen-lockfile"], { cwd, timeoutMs: 600_000 });
    if (r.code !== 0) return `${cwd}: ${(r.err || r.out).slice(-160)}`;
  }
  return undefined;
};

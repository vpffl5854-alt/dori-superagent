/**
 * `dori mac power sleep|restart|shutdown` (지브 2026-12-09·12-10: 폰에서 "컴 꺼줘"). Sleep is `pmset sleepnow`.
 * Restart and shut down go the way the Apple menu does (System Events, no password), and only when that is refused
 * fall back to `sudo` with the Mac password asked through 도리방's 🔐 button, piped into sudo and dropped.
 * (2026-12-09 these "needed sudo" only because tccd was broken after the SecurityAgent kill; System Events is the
 * normal path.)
 */
import { appendFileSync } from "node:fs";
import type { DoriConfig } from "./config.ts";
import { isStopped, macDir } from "./mac-jobs.ts";
import { askPassword } from "./mac-password-ask.ts";
import { run, type Runner } from "./run.ts";

export type PowerDeps = {
  readonly run: Runner;
  readonly askPassword: (why: string) => Promise<string | undefined>;
  readonly sudo: (pw: string, argv: readonly string[]) => Promise<{ code: number; err: string }>;
  /** The owner's 멈춰 (`mac stop`): read before every step, so a wrongly routed "컴 꺼줘" can still be stopped. */
  readonly stopped: () => boolean;
  /** Every outcome, failures included, kept as a receipt (`<stateDir>/mac/power.log`). */
  readonly record: (line: string) => void;
};

const WORD = { restart: "재부팅", shutdown: "종료" } as const;

export const power = async (action: string | undefined, d: PowerDeps): Promise<string> => {
  const out = await step(action, d);
  // A receipt that cannot be written (full disk) must not turn a power-off that went out into a failure.
  if (!out.startsWith("usage")) {
    try {
      d.record(`${new Date().toISOString()} ${out}`);
    } catch {}
  }
  return out;
};

const step = async (action: string | undefined, d: PowerDeps): Promise<string> => {
  if (action !== "sleep" && action !== "restart" && action !== "shutdown")
    return "usage: dori-skill mac power sleep|restart|shutdown";
  const tag = `MAC_${action.toUpperCase()}`;
  const stopped = `${tag}_STOPPED`;
  if (d.stopped()) return stopped;
  if (action === "sleep") {
    const r = await d.run(["pmset", "sleepnow"]);
    return r.code === 0 ? `${tag}_NOW` : `${tag}_FAILED rc=${r.code} ${r.err.trim().slice(0, 160)}`;
  }
  const verb = action === "restart" ? "restart" : "shut down";
  const se = await d.run(["osascript", "-e", `tell application "System Events" to ${verb}`], { timeoutMs: 20_000 });
  if (se.code === 0) return `${tag}_NOW system-events`;
  const argv = ["shutdown", action === "restart" ? "-r" : "-h", "now"];
  if (d.stopped()) return stopped;
  if ((await d.run(["sudo", "-n", ...argv])).code === 0) return `${tag}_NOW sudo-n`;
  if (d.stopped()) return stopped;
  const why = `맥 ${WORD[action]}에 맥 암호가 필요해요 (System Events 거부: rc=${se.code} ${se.err.trim().slice(0, 80)})`;
  const pw = await d.askPassword(why);
  if (d.stopped()) return stopped;
  if (!pw) return `${tag}_NO_PASSWORD`;
  const r = await d.sudo(pw, argv);
  return r.code === 0 ? `${tag}_NOW sudo` : `${tag}_SUDO_FAILED rc=${r.code}`; // sudo's own words stay out of the log
};

/** Only a power-off that went out exits 0; no password, sudo refused, 멈춰, a failure or usage exit 1 (#62 review). */
export const powerOk = (out: string): boolean => /^MAC_[A-Z]+_NOW\b/.test(out);

/** sudo reading the password on stdin (-S), with no cached ticket (-k) and no prompt text; the password never hits argv. */
export const sudoWith = async (pw: string, argv: readonly string[]): Promise<{ code: number; err: string }> => {
  const p = Bun.spawn(["sudo", "-S", "-k", "-p", "", ...argv], {
    stdin: new Blob([`${pw}\n`]),
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
  return { code, err };
};

/** The real deps: 도리방's 🔐, `sudo -S`, the owner's 멈춰 and `<stateDir>/mac/power.log`. */
export const powerDeps = (config: DoriConfig): PowerDeps => ({
  run,
  sudo: sudoWith,
  askPassword: (why) => askPassword(config, why),
  stopped: () => isStopped(config),
  record: (line) => appendFileSync(macDir(config, "power.log"), `${line}\n`),
});

/** How long a queued power-off stays valid: a `mac do` or a 멈춰 that kept 맥손 busy must not turn the Mac off later. */
export const POWER_JOB_TTL_MS = 5 * 60_000;
/** A job with no `at` (queued before it was kept) is treated as long past, so it never fires hours later. */
export const powerJobStale = (job: { readonly at?: number }, now: number): boolean =>
  typeof job.at !== "number" || now - job.at > POWER_JOB_TTL_MS;
/** 도리방 hears why an old queued power-off was dropped instead of run. */
export const powerStaleSay = (action: string): string =>
  `늦어서 맥을 안 껐어요 (${action} 요청이 ${POWER_JOB_TTL_MS / 60_000}분 넘게 기다렸어요). 다시 끄려면 말해 주세요`;
/**
 * From 도리방 the lead queues the power-off for the 맥손 tab (`mac power X --queue`) and answers at once, so a 🔐 wait
 * never holds the lead's turn (#62 review, 지브 2026-12-10). The job rides the plain job shape with `power` set.
 */
export type PowerJob = {
  readonly id: string;
  readonly goal: string;
  readonly send: boolean;
  readonly power: string;
  readonly at: number;
};
export const isPowerJob = (job: object): job is PowerJob => typeof (job as { power?: unknown }).power === "string";
/** What 도리방 hears when the queued power-off did not go out (one that did takes the Mac down with it). */
export const powerSay = (out: string): string | undefined =>
  powerOk(out)
    ? undefined
    : /_STOPPED/.test(out)
      ? "멈춰서 맥을 안 껐어요"
      : /_NO_PASSWORD/.test(out)
        ? "암호가 안 와서 맥을 안 껐어요"
        : `맥을 못 껐어요 (${out.slice(0, 120)})`;

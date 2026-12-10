/**
 * `dori mac power sleep|restart|shutdown` (지브 2026-12-09·12-10: 폰에서 "컴 꺼줘"). Sleep is `pmset sleepnow`.
 * Restart and shut down go the way the Apple menu does (System Events, no password), and only when that is refused
 * fall back to `sudo` with the Mac password asked through 도리방's 🔐 button, piped into sudo and dropped.
 * (2026-12-09 these "needed sudo" only because tccd was broken after the SecurityAgent kill; System Events is the
 * normal path.)
 */
import type { Runner } from "./run.ts";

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
  if (!out.startsWith("usage")) d.record(`${new Date().toISOString()} ${out}`);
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
  return r.code === 0 ? `${tag}_NOW sudo` : `${tag}_SUDO_FAILED rc=${r.code} ${r.err.trim().slice(0, 120)}`;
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

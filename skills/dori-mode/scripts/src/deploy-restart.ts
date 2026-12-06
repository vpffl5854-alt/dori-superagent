/** The service side of `dori deploy`: restart the long-running services and 맥손's tab on new code, and install packages. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DoriConfig } from "./config.ts";
import { macDir } from "./mac-jobs.ts";
import { run } from "./run.ts";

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

const keptAlive = async (label: string): Promise<boolean> => {
  const plist = join(process.env["HOME"] ?? "", "Library/LaunchAgents", `${label}.plist`);
  return (await run(["plutil", "-extract", "KeepAlive", "xml1", "-o", "-", plist], { timeoutMs: 10_000 })).code === 0;
};

const alive = async (target: string): Promise<boolean> => {
  const p = await run(["launchctl", "print", target], { timeoutMs: 10_000 });
  return p.code === 0 && /state = running/.test(p.out);
};

/**
 * Restarts each service and checks it is running again; one this Mac does not have (launchctl 113) is left out, not
 * counted as failed. A service the gate restarted that is not up afterwards is a failure.
 */
export const restartAll = async (config: DoriConfig, labels: readonly string[]): Promise<string[]> => {
  const uid = process.getuid?.() ?? 501;
  const stuck: string[] = [];
  const restarted: string[] = [];
  const disabled = (await run(["launchctl", "print-disabled", `gui/${uid}`], { timeoutMs: 10_000 })).out;
  for (const label of labels) {
    const target = `gui/${uid}/${label}`;
    const k = await run(["launchctl", "kickstart", "-k", target], { timeoutMs: 30_000 });
    const printed = k.code === 0 ? 0 : (await run(["launchctl", "print", target], { timeoutMs: 10_000 })).code;
    const kind = classifyRestart(label, k.code, printed, disabled);
    if (kind === "restarted") restarted.push(label);
    if (kind === "stuck") stuck.push(label);
  }
  // 맥손's queue runs in a terminal tab (`mac serve`), not launchd. A job it is running is waited for (up to 10 minutes),
  // then the tab is stopped and com.dori.mac-hand asked, until it is back on the new code.
  // A job 맥손 is running is waited for (up to 10 minutes) and never killed: if it is still going, the tab is left
  // on the old code and 맥손 머리 skips ("다른 일을 하는 중") rather than losing the owner's job.
  for (let i = 0; i < 120 && macWorking(config); i++) await Bun.sleep(5_000);
  if (macWorking(config)) {
    await Bun.sleep(5_000);
    for (const label of restarted)
      if ((await keptAlive(label)) && !(await alive(`gui/${uid}/${label}`))) stuck.push(label);
    return stuck;
  }
  const up = async () => (await run(["pgrep", "-f", "src/cli.ts mac serve"], { timeoutMs: 10_000 })).code === 0;
  // Only a tab that was up and does not come back is a failure; a Mac without the tab lets 맥손 머리 skip instead.
  const wasUp = await up();
  await run(["pkill", "-f", "src/cli.ts mac serve"], { timeoutMs: 10_000 });
  for (let i = 0; i < 20 && (await up()); i++) await Bun.sleep(500);
  let macUp = false;
  for (let i = 0; i < 9 && wasUp && !macUp; i++) {
    await run(["launchctl", "kickstart", `gui/${uid}/com.dori.mac-hand`], { timeoutMs: 30_000 });
    await Bun.sleep(10_000);
    macUp = await up();
  }
  if (wasUp && !macUp) stuck.push("mac serve (맥손 탭)");
  await Bun.sleep(5_000);
  // Only a job launchd keeps alive must be running now; an interval job that ran and exited is fine.
  for (const label of restarted)
    if ((await keptAlive(label)) && !(await alive(`gui/${uid}/${label}`))) stuck.push(label);
  return stuck;
};

/** `bun install` in the live checkout and the skill, as the upstream sync does after a merge. */
export const installIn = async (live: string): Promise<string | undefined> => {
  for (const cwd of [live, join(live, "skills/dori-mode/scripts")]) {
    const r = await run(["bun", "install", "--frozen-lockfile"], { cwd, timeoutMs: 600_000 });
    if (r.code !== 0) return `${cwd}: ${(r.err || r.out).slice(-160)}`;
  }
  return undefined;
};

/**
 * Queued power-offs for the 맥손 tab (#62 review). A job that waited past `POWER_JOB_TTL_MS` (a 멈춰, a long `mac do`)
 * must not turn the Mac off hours later: it is dropped with a word to 도리방, and `mac stop` drops them all.
 */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DoriConfig } from "./config.ts";
import { macDir } from "./mac-jobs.ts";
import { type PowerJob, powerJobStale, powerStaleSay } from "./mac-power.ts";

/** Does one queued power-off: run it when it is fresh, tell 도리방 when it is too old, print what happened. */
export const reportQueuedPower = async (
  job: PowerJob,
  now: number,
  d: {
    readonly power: () => Promise<string>;
    readonly say: (text: string) => Promise<void>;
  },
): Promise<string | undefined> => {
  if (powerJobStale(job, now)) {
    console.log(`MAC_POWER_STALE ${job.id} ${job.power}`);
    await d.say(powerStaleSay(job.power));
    return undefined;
  }
  const out = await d.power();
  console.log(`MAC_POWER_JOB ${job.id} ${out}`);
  return out;
};

/** `mac stop`: drops every queued power-off and answers their ids; other queued work stays. */
export const dropQueuedPower = (config: DoriConfig): string[] => {
  const dropped: string[] = [];
  const dir = macDir(config, "queue");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const path = join(dir, f);
    const job = JSON.parse(readFileSync(path, "utf8")) as { id?: string; power?: unknown };
    if (typeof job.power !== "string") continue;
    rmSync(path, { force: true });
    dropped.push(job.id ?? f);
  }
  return dropped;
};

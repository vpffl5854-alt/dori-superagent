/** Which fault each night lane took, beside its key under <stateDir>/fixer/taken/ (incidents.ts, cli-incidents.ts). */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { laneEnded, laneFile } from "./fixer-places.ts";

/**
 * How long a taken record with no lane file holds its fault: `dori start` is called only after the fixer's own steps
 * (fetch 2m + worktree 2m + install 10m + start 3m), so a scan in that window must still see the fault taken.
 */
export const TAKEN_GRACE_MS = 20 * 60_000;

/**
 * After its lane ended, a taken fault stays out of reporting this long: the owner sees the night's result in the morning
 * before the same fault is filed as a new issue.
 */
export const HANDLED_MS = 12 * 3_600_000;

export type Taken = {
  /** Keys whose record holds its fault: the lane is open, or `dori start` has not been called yet within grace. */
  readonly keys: () => string[];
  readonly of: (key: string) => string | undefined;
  /** The newest record (`at`) whose signature is `sig`: a later night's record is never hidden by an older one. */
  readonly ofKey: (sig: string) => string | undefined;
  readonly record: (key: string, sig: string) => void;
  readonly drop: (key: string) => void;
  /** The moment lane `key` ended (`closedAt`), recorded beside its taken fault; undefined while it has not. */
  readonly endedAt: (key: string) => string | undefined;
};

type Entry = { readonly sig: string; readonly at: number; readonly ended?: string };

/**
 * The one record of what a night lane took; nothing here writes a lane file, since `dori start` refuses a key that has
 * one. A record holds the fault while `dori start` has not been called or the lane is still open; once the lane ended
 * the end time is kept beside it (both are swept a day later), so a scan knows the fault was worked on.
 */
export const takenStore = (
  dir: string,
  home: string | undefined,
  now: () => number = Date.now,
  grace = TAKEN_GRACE_MS,
): Taken => {
  const entries = new Map<string, Entry>();
  const takenDir = join(dir, "taken");
  for (const f of existsSync(takenDir) ? readdirSync(takenDir) : []) {
    if (!f.endsWith(".json")) continue;
    try {
      const o = JSON.parse(readFileSync(join(takenDir, f), "utf8")) as {
        sig?: unknown;
        at?: unknown;
        ended?: unknown;
      };
      if (typeof o.sig === "string" && o.sig)
        entries.set(basename(f, ".json"), {
          sig: o.sig,
          at: Number(o.at) || 0,
          ...(typeof o.ended === "string" ? { ended: o.ended } : {}),
        });
    } catch {
      console.log(`FIXER_TAKEN_UNREADABLE ${f}`);
    }
  }
  const save = (key: string, e: Entry): void => {
    mkdirSync(join(dir, "taken"), { recursive: true });
    writeFileSync(join(dir, "taken", `${key}.json`), JSON.stringify(e, null, 2));
  };
  const continues = (key: string): boolean => {
    const lane = laneFile(home, key);
    if (lane && !laneEnded(lane)) return true;
    return lane === undefined && now() - (entries.get(key)?.at ?? 0) < grace;
  };
  const sweep = (): void => {
    for (const [key, e] of entries) {
      if (continues(key)) continue;
      const lane = laneFile(home, key);
      if (!e.ended && lane && laneEnded(lane)) {
        const ended = { ...e, ended: lane.closedAt ?? new Date(now()).toISOString() };
        entries.set(key, ended);
        save(key, ended);
        continue;
      }
      if (e.ended ? now() - Date.parse(e.ended) >= HANDLED_MS : lane === undefined) {
        try {
          rmSync(join(dir, "taken", `${key}.json`), { force: true });
        } catch {}
        entries.delete(key);
      }
    }
  };
  return {
    keys: () => {
      sweep();
      return [...entries].filter(([key]) => continues(key)).map(([key]) => key);
    },
    of: (key) => entries.get(key)?.sig,
    ofKey: (sig) => [...entries].filter(([, e]) => e.sig === sig).sort(([, a], [, b]) => b.at - a.at)[0]?.[0],
    record: (key, sig) => {
      const at = now();
      entries.set(key, { sig, at });
      save(key, { sig, at });
    },
    drop: (key) => {
      entries.delete(key);
      try {
        rmSync(join(dir, "taken", `${key}.json`), { force: true });
      } catch {}
    },
    endedAt: (key) => {
      sweep();
      return entries.get(key)?.ended;
    },
  };
};

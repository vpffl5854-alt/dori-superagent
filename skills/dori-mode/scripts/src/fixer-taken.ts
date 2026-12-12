/** Which fault each night lane took, beside its key under <stateDir>/fixer/taken/ (incidents.ts, cli-incidents.ts). */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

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
  /** The key whose record carries `sig` (ended or not): a fault is asked about by signature. */
  readonly ofKey: (sig: string) => string | undefined;
  readonly record: (key: string, sig: string) => void;
  readonly drop: (key: string) => void;
  /** The moment lane `key` ended (`closedAt`), recorded beside its taken fault; undefined while it has not. */
  readonly endedAt: (key: string) => string | undefined;
};

type Entry = { readonly sig: string; readonly at: number; readonly ended?: string };

/** The registry's lane file: `closedAt` and `status` are what this reader trusts (see `statusOf` in the skill registry). */
export const laneFile = (home: string | undefined, key: string): { status: string; closedAt?: string } | undefined => {
  if (!home) return undefined;
  try {
    const l = JSON.parse(readFileSync(join(home, "lanes", `${key}.json`), "utf8")) as {
      status?: unknown;
      closedAt?: unknown;
    };
    return {
      status: typeof l.status === "string" ? l.status : "working",
      ...(typeof l.closedAt === "string" ? { closedAt: l.closedAt } : {}),
    };
  } catch {
    return undefined;
  }
};

/** The skill registry's `statusOf`: a lane with `closedAt` is closed, whatever its status field still says; `not-done` is a failed claim. */
export const laneEnded = (l: { status: string; closedAt?: string }): boolean =>
  l.closedAt !== undefined || l.status === "closed" || l.status === "not-done";

/**
 * The one record of what a night lane took; nothing here writes a lane file, since `dori start` refuses a key that has
 * one. A record holds the fault while `dori start` has not been called or the lane is still open; once the lane ended
 * the end time is kept beside it (they are swept together the next day), so a scan knows the fault was worked on.
 */
export const takenStore = (
  dir: string,
  home: string | undefined,
  now: () => number = Date.now,
  grace = TAKEN_GRACE_MS,
): Taken => {
  const entries = new Map<string, Entry>();
  try {
    for (const f of readdirSync(join(dir, "taken")).filter((n) => n.endsWith(".json"))) {
      const o = JSON.parse(readFileSync(join(dir, "taken", f), "utf8")) as {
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
    }
  } catch {}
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
        const at = lane.closedAt ?? new Date(now()).toISOString();
        entries.set(key, { ...e, ended: at });
        save(key, { ...e, ended: at });
        continue;
      }
      if (now() - Date.parse(e.ended ?? "") >= HANDLED_MS) {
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
    ofKey: (sig) => [...entries].find(([, e]) => e.sig === sig)?.[0],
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

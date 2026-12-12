/** Which fault each night lane took, beside its key under <stateDir>/fixer/taken/ (incidents.ts, cli-incidents.ts). */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isOpenLane, laneFiles } from "./fixer-places.ts";

/**
 * How long a taken record without a lane file holds its fault: longer than the fixer's own steps before `dori start`
 * (fetch 2m + worktree 2m + install 10m + start 3m), so a scan during a slow install still sees it; a lane that never
 * opened (worktree or start failed, or nothing came of it) must not suppress the fault for good.
 */
export const TAKEN_GRACE_MS = 20 * 60_000;

export type Taken = {
  /** Keys whose record still holds: its lane is open, or no lane file exists yet and the record is younger than grace. */
  readonly keys: () => string[];
  /** The signature `<key>` took, or undefined when that lane took none. */
  readonly of: (key: string) => string | undefined;
  readonly record: (key: string, sig: string) => void;
  readonly forget: (key: string) => void;
  readonly holds: (key: string) => boolean;
  /**
   * The lane that finished (`done` or `lost`) holding `sig`, as read from disk: a finished lane's file is never removed,
   * so every later scan gets the same answer.
   */
  readonly finished: (sig: string) => { lane: string; at: string } | undefined;
};

type Entry = { readonly sig: string; readonly at: number };
type Lane = { readonly sig: string; readonly status: string };

const laneOf = (home: string | undefined, key: string): Lane | undefined => {
  if (!home) return undefined;
  try {
    const l = JSON.parse(readFileSync(join(home, "lanes", `${key}.json`), "utf8")) as {
      sig?: unknown;
      status?: unknown;
    };
    return typeof l.status === "string" ? { sig: typeof l.sig === "string" ? l.sig : "", status: l.status } : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A night lane records the fault it took before it starts, so a scan running while its worktree is made leaves the
 * fault; the fixer also writes the lane's file (key and the signature) before anything slow runs, which is how the
 * scanner maps a lane that is still starting to its fault. A key whose lane is open holds it; one with no lane file
 * holds only within `grace`. A finished lane's file is kept: it is how a later scan knows the fault was worked on.
 */
export const takenStore = (
  dir: string,
  home: string | undefined,
  now: () => number = Date.now,
  grace = TAKEN_GRACE_MS,
): Taken => {
  const entries = new Map<string, Entry>();
  const seen = new Map<string, string>();
  const load = (): void => {
    try {
      for (const f of readdirSync(join(dir, "taken")).filter((n) => n.endsWith(".json"))) {
        const key = basename(f, ".json");
        if (entries.has(key)) continue;
        const o = JSON.parse(readFileSync(join(dir, "taken", f), "utf8")) as { sig?: unknown; at?: unknown };
        if (typeof o.sig === "string" && o.sig) entries.set(key, { sig: o.sig, at: Number(o.at) || 0 });
      }
    } catch {}
  };
  load();
  const holds = (key: string): boolean => {
    const lane = laneOf(home, key);
    if (lane && isOpenLane(lane.status)) return true;
    return (lane === undefined || lane.status === "lost") && now() - (entries.get(key)?.at ?? 0) < grace;
  };
  const sweep = (): void => {
    load();
    for (const key of [...entries.keys()]) {
      if (holds(key)) continue;
      const lane = laneOf(home, key);
      if (lane && !isOpenLane(lane.status)) seen.set(key, seen.get(key) ?? new Date(now()).toISOString());
      try {
        rmSync(join(dir, "taken", `${key}.json`), { force: true });
      } catch {}
      entries.delete(key);
    }
  };
  return {
    holds: (key) => holds(key),
    keys: () => {
      sweep();
      return [...entries.keys()];
    },
    of: (key) => entries.get(key)?.sig,
    record: (key, sig) => {
      mkdirSync(join(dir, "taken"), { recursive: true });
      const at = now();
      entries.delete(key);
      writeFileSync(join(dir, "taken", `${key}.json`), JSON.stringify({ sig, at }, null, 2));
      entries.set(key, { sig, at });
    },
    // Dropping a record for a lane that never opened: the file goes too, so its signature holds again at once.
    forget: (key) => {
      try {
        rmSync(join(dir, "taken", `${key}.json`), { force: true });
      } catch {}
      entries.delete(key);
    },
    finished: (sig) => {
      for (const l of laneFiles(home ?? "")) {
        if (!l.key.startsWith("fix-self-") || l.sig !== sig || isOpenLane(l.status)) continue;
        const at = seen.get(l.key) ?? new Date(now()).toISOString();
        seen.set(l.key, at);
        return { lane: l.key, at };
      }
      return undefined;
    },
  };
};

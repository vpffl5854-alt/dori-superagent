/** Which fault each night lane took, beside its key under <stateDir>/fixer/taken/ (incidents.ts, cli-incidents.ts). */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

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
};

type Entry = { readonly sig: string; readonly at: number };

const laneStatus = (home: string | undefined, key: string): string | undefined => {
  if (!home) return undefined;
  try {
    const lane = JSON.parse(readFileSync(join(home, "lanes", `${key}.json`), "utf8")) as { status?: unknown };
    return typeof lane.status === "string" ? lane.status : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A night lane opens after `record`, so a scan passing while its worktree is made leaves the fault. A key whose lane is
 * done/lost is out at once; a key with no lane file at all is out once its record is older than `grace`.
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
      const o = JSON.parse(readFileSync(join(dir, "taken", f), "utf8")) as { sig?: unknown; at?: unknown };
      if (typeof o.sig === "string" && o.sig) entries.set(basename(f, ".json"), { sig: o.sig, at: Number(o.at) || 0 });
    }
  } catch {}
  const holds = (key: string): boolean => {
    const status = laneStatus(home, key);
    if (status === "done" || status === "lost") return false;
    if (status !== undefined) return true;
    return now() - (entries.get(key)?.at ?? 0) < grace;
  };
  // A finished, dropped or never-opened lane's record is swept once it stops holding: nightly keys otherwise pile up.
  const sweep = (): void => {
    for (const key of [...entries.keys()]) if (!holds(key)) entries.delete(key);
  };
  return {
    keys: () => {
      sweep();
      return [...entries.keys()];
    },
    of: (key) => entries.get(key)?.sig,
    record: (key, sig) => {
      mkdirSync(join(dir, "taken"), { recursive: true });
      const at = now();
      writeFileSync(join(dir, "taken", `${key}.json`), JSON.stringify({ sig, at }, null, 2));
      entries.set(key, { sig, at });
    },
    forget: (key) => {
      rmSync(join(dir, "taken", `${key}.json`), { force: true });
      entries.delete(key);
    },
  };
};

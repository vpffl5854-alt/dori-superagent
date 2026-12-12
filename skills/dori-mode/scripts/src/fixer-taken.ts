/** Which fault each night lane took, beside its key under <stateDir>/fixer/taken/ (incidents.ts, cli-incidents.ts). */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export type Taken = {
  /** Every lane key with a taken record; a key whose lane `done`/`lost` already is not in it. */
  readonly keys: () => string[];
  /** The signature `<key>` took, or undefined when that lane took none. */
  readonly of: (key: string) => string | undefined;
  readonly record: (key: string, sig: string) => void;
};

const CLOSED = ["done", "lost"];

/**
 * A night lane opens after this is written, so a scan that passes while its worktree is made already leaves the fault.
 * A key whose `<home>/lanes/<key>.json` says done/lost is out of `keys`: that lane no longer holds anything.
 */
export const takenStore = (dir: string, home?: string): Taken => {
  const byKey = new Map<string, string>();
  try {
    for (const f of readdirSync(join(dir, "taken")).filter((n) => n.endsWith(".json"))) {
      const sig = (JSON.parse(readFileSync(join(dir, "taken", f), "utf8")) as { sig?: unknown }).sig;
      if (typeof sig === "string" && sig) byKey.set(basename(f, ".json"), sig);
    }
  } catch {}
  const finished = (key: string): boolean => {
    if (!home) return false;
    try {
      const lane = JSON.parse(readFileSync(join(home, "lanes", `${key}.json`), "utf8")) as { status?: unknown };
      return typeof lane.status === "string" && CLOSED.includes(lane.status);
    } catch {
      return false;
    }
  };
  return {
    keys: () => [...byKey.keys()].filter((key) => !finished(key)),
    of: (key) => byKey.get(key),
    record: (key, sig) => {
      mkdirSync(join(dir, "taken"), { recursive: true });
      writeFileSync(join(dir, "taken", `${key}.json`), JSON.stringify({ sig }, null, 2));
      byKey.set(key, sig);
    },
  };
};

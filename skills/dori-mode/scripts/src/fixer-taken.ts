/** Which fault each night lane took, beside its key under <stateDir>/fixer/taken/ (incidents.ts, cli-incidents.ts). */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export type Taken = {
  /** The signature `<key>` took, or undefined when that lane took none. */
  readonly of: (key: string) => string | undefined;
  readonly record: (key: string, sig: string) => void;
};

/** A night lane opens after this is written, so a scan that passes while its worktree is made already leaves the fault. */
export const takenStore = (dir: string): Taken => {
  const byKey = new Map<string, string>();
  try {
    for (const f of readdirSync(join(dir, "taken")).filter((n) => n.endsWith(".json"))) {
      const sig = (JSON.parse(readFileSync(join(dir, "taken", f), "utf8")) as { sig?: unknown }).sig;
      if (typeof sig === "string" && sig) byKey.set(basename(f, ".json"), sig);
    }
  } catch {}
  return {
    of: (key) => byKey.get(key),
    record: (key, sig) => {
      mkdirSync(join(dir, "taken"), { recursive: true });
      writeFileSync(join(dir, "taken", `${key}.json`), JSON.stringify({ sig }, null, 2));
      byKey.set(key, sig);
    },
  };
};

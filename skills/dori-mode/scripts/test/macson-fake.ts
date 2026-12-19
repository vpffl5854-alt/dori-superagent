/**
 * A stand-in 맥손 checkout for the tests: a temp folder holding the contract (copied from macson-contract.ts, so the
 * loader's check passes) and an index.ts that hands back the object the test built. `DORI_MACSON_DIR` points at it
 * until `off()`, so the real path through `openMacson` (find, compare, import) runs, only 맥손 itself is fake.
 */
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Macson, MacsonJob } from "../src/macson-contract.ts";

const OFF = "/nonexistent/macson-off-in-tests";
const CONTRACT = join(import.meta.dir, "..", "src", "macson-contract.ts");

export type FakeMacson = {
  readonly dir: string;
  readonly queued: MacsonJob[];
  readonly calls: string[];
  /** Back to "맥손 is not installed" (the preload's setting). */
  readonly off: () => void;
};

export const fakeMacson = (over: Partial<Macson> = {}): FakeMacson => {
  const dir = mkdtempSync(join(tmpdir(), "macson-fake-"));
  mkdirSync(join(dir, "src"));
  copyFileSync(CONTRACT, join(dir, "src", "mac-host.ts"));
  const key = `__macsonFake_${dir.replace(/\W/g, "_")}`;
  writeFileSync(
    join(dir, "src", "index.ts"),
    `export const macson = (globalThis as Record<string, unknown>)["${key}"];\n`,
  );
  const queued: MacsonJob[] = [];
  const calls: string[] = [];
  const api: Macson = {
    cli: async (_host, a) => void calls.push(`cli ${a.positionals.join(" ")}`),
    goalOf: (text) => /^\s*맥(?:에서)?\s+(.+)$/su.exec(text)?.[1]?.trim(),
    enqueue: (_host, job) => void queued.push(job),
    queued: () => queued.length,
    decidePending: (_host, id, go) => {
      calls.push(`decide ${id} ${go}`);
      return false;
    },
    markSolved: (_host, id) => void calls.push(`solved ${id}`),
    parsePress: (data) => {
      const m = /^mac:(go|drop|solved):([A-Za-z0-9-]+)$/.exec(data ?? "");
      return m?.[1] && m[2] ? { action: m[1] as "go" | "drop" | "solved", id: m[2] } : undefined;
    },
    parseConsentPress: () => undefined,
    recordDecision: () => false,
    parseSealed: () => undefined,
    keepSealed: () => undefined,
    fixableFailures: () => [],
    ...over,
  };
  (globalThis as Record<string, unknown>)[key] = api;
  process.env["DORI_MACSON_DIR"] = dir;
  return {
    dir,
    queued,
    calls,
    off: () => {
      process.env["DORI_MACSON_DIR"] = OFF;
    },
  };
};

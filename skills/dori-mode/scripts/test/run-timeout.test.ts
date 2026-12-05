/**
 * The shared runner's contract at its own boundary: a timed-out command comes back as 124 with `killed by … (timeout)`
 * even when a grandchild holds its pipes open, keeps the output it had already written, and a normal command still
 * returns its output trimmed (or untouched with `preserveOutput`).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { run } from "../src/run.ts";
import { withState } from "./channel-fakes.ts";
import { killGrandchild } from "./run-fixtures.ts";

test("a command whose forked grandchild holds the pipes still returns at its budget, with the output it wrote", () =>
  withState(async (stateDir) => {
    // Inline `bash -c`, not a fresh script file: macOS scans a new executable on first run, which can eat a short
    // budget before the first line is printed.
    const pidFile = join(stateDir, "grandchild.pid");
    try {
      const r = await run(["/bin/bash", "-c", `echo 렌더 시작; sleep 30 & echo $! >> ${pidFile}; wait`], {
        timeoutMs: 1_000,
      });
      expect(r.code).toBe(124);
      expect(r.err).toMatch(/killed by SIGKILL \(timeout\)/);
      expect(r.out).toBe("렌더 시작");
      // The budget killed the whole group, so the forked grandchild did not outlive the call.
      const gc = Number(readFileSync(pidFile, "utf8").trim());
      expect(() => process.kill(gc, 0)).toThrow();
    } finally {
      killGrandchild(pidFile);
    }
  }));

test("a command that exits normally returns its output trimmed, or untouched with preserveOutput", async () => {
  const trimmed = await run(["/bin/sh", "-c", "printf '  답\\n\\n'; printf 'warn\\n' >&2"]);
  expect(trimmed).toEqual({ code: 0, out: "답", err: "warn" });
  const kept = await run(["/bin/sh", "-c", "printf '  답\\n\\n'"], { preserveOutput: true });
  expect(kept.out).toBe("  답\n\n");
  expect((await run(["/bin/sh", "-c", "exit 3"])).code).toBe(3);
});

test("a command that exits but leaves a grandchild holding the pipes is still bounded by its budget", () =>
  withState(async (stateDir) => {
    const pidFile = join(stateDir, "grandchild.pid");
    try {
      const r = await run(["/bin/bash", "-c", `echo 끝; sleep 30 & echo $! >> ${pidFile}; exit 0`], {
        timeoutMs: 1_000,
      });
      expect(r.code).toBe(124);
      expect(r.out).toBe("끝");
    } finally {
      killGrandchild(pidFile);
    }
  }));

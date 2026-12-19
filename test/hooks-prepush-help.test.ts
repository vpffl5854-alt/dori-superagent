import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// test/hooks-prepush.test.ts is at the repository's 250-line cap (scripts/check-loc.ts), so the two --help cases live
// here and reuse its harness shape: a stub `ps` that prints the table the matcher reads, and a stub `bun` that answers
// the guard's one -e call. The assertions are the CLI's behaviour, not the hook's wording.
const hook = join(import.meta.dir, "..", "ops", "hooks", "pre-push");
const roots: string[] = [];
const bin = (): string => {
  const root = mkdtempSync(join(tmpdir(), "dori-prepush-help-"));
  roots.push(root);
  return join(root, "bin");
};
const put = (dir: string, name: string, body: string): string => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), body);
  chmodSync(join(dir, name), 0o755);
  return dir;
};

function guard(line: string): number | null {
  const psDir = bin();
  const table = join(dirname(psDir), "ps.txt");
  writeFileSync(table, `${line}\n`);
  put(psDir, "ps", `#!/bin/sh\ncat '${table}'\n`);
  const bunDir = put(bin(), "bun", '#!/bin/sh\n[ "$1" = "-e" ] || exit 1\nexit 1\n');
  const r = Bun.spawnSync(["/bin/bash", hook, "origin", "https://example.invalid/r.git"], {
    cwd: join(import.meta.dir, ".."),
    stdin: new Blob(["refs/heads/x 1111 refs/heads/x 2222\n"]),
    env: { ...process.env, PATH: `${psDir}:${bunDir}:/usr/bin:/bin`, DORI_ALLOW_PUSH_DURING_REVIEW: "", GIT_DIR: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return r.exitCode ?? null;
}

describe("--help on a review line", () => {
  test("a bare --help after the review argument is still only a usage", () => {
    // `dori review o/r#20 --help` prints the usage and starts no review, so the push is not blocked.
    expect(guard(" 4242  00:03  bun ./bin/dori.js review o/r#20 --help")).toBe(0);
  });

  test("--help given as a flag's value is not the CLI's own help", () => {
    // `--help=yes` passes a value, so the review after it starts and the push is blocked.
    expect(guard(" 4242  00:03  bun ./bin/dori.js --help=yes review o/r#20")).not.toBe(0);
  });

  test("the bool form after the review argument is still only a usage", () => {
    // The CLI splits `--help=yes` to its boolean and prints usage from that position too, so it starts no review and
    // must not block the push of every lane (2026-12-10 review).
    expect(guard(" 4242  00:03  bun ./bin/dori.js review o/r#20 --help=yes")).toBe(0);
  });
});

process.on("exit", () => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

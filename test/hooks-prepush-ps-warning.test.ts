import { afterEach, expect, test } from "bun:test";
import { BOOLEAN_FLAGS } from "../src/cli-args.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// The ps-warning record in a throwaway checkout. The harness is the shape of test/hooks-prepush.test.ts, which the
// 250-line cap pushed these cases out of; the assertions are when the hook speaks and when it stays quiet.
const hook = resolve(import.meta.dir, "../ops/hooks/pre-push");
const realGit = Bun.which("git") ?? "/usr/bin/git";
const { DORI_ALLOW_PUSH_DURING_REVIEW: _o, GIT_DIR: _g, GIT_WORK_TREE: _w, ...cleanEnv } = process.env;
const gitEnv = { ...cleanEnv, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const roots: string[] = [];
const shell = "/usr/bin:/bin";
const afterEachDir = () => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
};
const binDir = (prefix: string): string => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  mkdirSync(join(root, "bin"));
  return join(root, "bin");
};
const put = (bin: string, name: string, script: string): string => {
  writeFileSync(join(bin, name), script);
  chmodSync(join(bin, name), 0o755);
  return bin;
};

/** A bin dir whose `ps` exits `exitCode` without printing the table. */
function psStub(exitCode: number): string {
  return put(binDir("dori-prepush-"), "ps", `#!/bin/sh\nexit ${exitCode}\n`);
}

/** A bin dir whose `bun` answers the hook's one -e call from `list`; empty stands for a bun that cannot import. */
function fakeBun(list = [...BOOLEAN_FLAGS].join(" ")): string {
  return put(
    binDir("dori-bun-"),
    "bun",
    `#!/bin/sh\n[ "$1" = "-e" ] || exit 1\n${list ? `echo '${list}'` : "exit 1"}\n`,
  );
}

const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync([realGit, ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const checkout = (): string => {
  const repo = join(mkdtempSync(join(tmpdir(), "dori-hooks-")), "repo");
  roots.push(dirname(repo));
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  return repo;
};
// A private copy per run, since "../.." holds a "src" symlink to this repo, the way the hook's shim locates it.
const hookCopy = (): string => {
  const root = mkdtempSync(join(tmpdir(), "dori-hook-bin-"));
  roots.push(root);
  mkdirSync(join(root, "ops", "hooks"), { recursive: true });
  symlinkSync(resolve(import.meta.dir, "..", "src"), join(root, "src"));
  writeFileSync(join(root, "ops", "hooks", "pre-push"), readFileSync(hook));
  return join(root, "ops", "hooks", "pre-push");
};

test("a ps that fails is said once an hour later, so its failure is not cached for the day", () => {
  const repo = checkout();
  const record = join(repo, ".git", "pre-push-ps-warning");
  const copy = hookCopy();
  const run = (bin = psStub(1)) =>
    Bun.spawnSync(["/bin/bash", copy], {
      cwd: repo,
      env: { ...gitEnv, PATH: `${bin}:${fakeBun("")}:${shell}` },
    });
  // The record carries when it was made, so the skip expires with the failure: quiet within the day, said again an hour on.
  const quiet = "could not read the process table";
  const first = run();
  const age = Date.now() / 1000 - Number(readFileSync(record, "utf8").trim().split(/ +/)[0]);
  expect([age < 120, first.stderr.toString().includes(quiet)]).toEqual([true, true]);
  // The first failure also names the platform limit, because the cache then keeps the guard blind.
  expect(first.stderr.toString()).toContain("cannot see a review here");
  expect(run().stderr.toString()).toBe("");
  writeFileSync(record, `${Date.now() / 1000 - 3601}\n`);
  const later = run();
  expect([later.stderr.toString().includes(quiet), later.stderr.toString().includes("cannot see")]).toEqual([
    true,
    false,
  ]);
});

test("a ps that fails is said once a day, and the override retires the record", () => {
  const repo = checkout();
  const record = join(repo, ".git", "pre-push-ps-warning");
  const copy = hookCopy();
  const run = (bin = psStub(1), extra: Record<string, string> = {}) =>
    Bun.spawnSync(["/bin/bash", copy], {
      cwd: repo,
      env: { ...gitEnv, ...extra, PATH: `${bin}:${fakeBun("")}:${shell}` },
    });
  // The override decides before ps runs and retires the record at once; the lead reviews while this lane tests, hence first.
  const over = run(psStub(1), { DORI_ALLOW_PUSH_DURING_REVIEW: "1" });
  expect([
    over.exitCode,
    existsSync(record),
    over.stderr.toString().includes("DORI_ALLOW_PUSH_DURING_REVIEW=1"),
  ]).toEqual([0, false, true]);
  // The record has to exist before its retirement means anything: the override left none, so a failing run makes one.
  expect(run().stderr.toString()).toContain("could not read the process table");
  expect(existsSync(record)).toBe(true);
  // The marker sits only on the advancing run: it then writes the record itself, and no retirement can survive it.
  writeFileSync(record, "marker\n");
  // A ps that answers again retires the record, and the next failure is a new one, said at once.
  run(shell);
  expect(existsSync(record)).toBe(false);
  // The next failure is new, not the stale one this case wrote: it has to say so.
  expect(run().stderr.toString()).toContain("could not read the process table");
});
afterEach(afterEachDir);

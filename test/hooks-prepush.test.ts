import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The real ops/hooks/pre-push against a stub `ps` on PATH, so each launch shape is exercised without starting a real
// review.
const SCRUBBED = ["DORI_ALLOW_PUSH_DURING_REVIEW", "GIT_DIR", "GIT_WORK_TREE"];
const hook = resolve(import.meta.dir, "../ops/hooks/pre-push");
const realGit = Bun.which("git") ?? "/usr/bin/git";
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A bin dir whose `ps` prints `line` and exits `exitCode`, standing in for a running process table. */
function psStub(line: string, exitCode = 0): string {
  const root = mkdtempSync(join(tmpdir(), "dori-prepush-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  // The line is read from a file, so `$`, backticks and backslashes reach the hook byte for byte.
  writeFileSync(join(root, "ps.txt"), `${line}\n`);
  writeFileSync(join(bin, "ps"), `#!/bin/sh\ncat '${join(root, "ps.txt")}'\nexit ${exitCode}\n`);
  chmodSync(join(bin, "ps"), 0o755);
  return bin;
}

const runHook = (path: string, extra: Record<string, string> = {}) => {
  const kept = Object.entries(process.env).filter(([k]) => !SCRUBBED.includes(k));
  const env = { ...Object.fromEntries(kept), ...extra, PATH: extra["PATH"] ?? path };
  return Bun.spawnSync(["/bin/bash", hook], { env, cwd: checkout(), stdin: new Uint8Array() });
};
const push = (line: string, extra: Record<string, string> = {}) => runHook(`${psStub(line)}:/usr/bin:/bin`, extra);

const review = (launcher: string) => ` 4242  00:03  ${launcher} review vpffl5854-alt/dori-superagent#20`;

test("blocks a review launched through the bin/dori shim or as bun <repo>/src/cli.ts", () => {
  const r = push(review("bun ./bin/dori.js"));
  expect([r.exitCode, r.stderr.toString().includes("push blocked")]).toEqual([1, true]);
  expect(push(review("bun /Users/jib/dori-superagent/src/cli.ts")).exitCode).toBe(1);
});

test("blocks a review launched through the global dori symlink or as a bare dori command", () => {
  const items = [review("bun /Users/jib/.bun/bin/dori"), " 4242  00:03  dori review vpffl5854-alt/dori-superagent#20"];
  for (const line of items) expect([line, push(line).exitCode]).toEqual([line, 1]);
});

test("names the PR, pid and elapsed time it found", () => {
  const err = push(review("bun ./bin/dori.js")).stderr.toString();
  expect(["#20", "4242", "00:03"].map((s) => err.includes(s))).toEqual([true, true, true]);
});

test("allows a push when nothing is reviewing, prose that only says review, and a quoted one", () => {
  const lines = ["  101  00:01  -zsh", " 4242  00:03  bun ./bin/dori.js report x reviewer y"];
  for (const line of lines) expect([line, push(line).exitCode, push(line).stderr.toString()]).toEqual([line, 0, ""]);
  const quoted = " 4242  00:03  git commit -m fix-review-of-src/cli.ts-in-vpffl5854-alt/dori-superagent#20";
  expect([quoted, push(quoted).exitCode]).toEqual([quoted, 0]);
});

test("allows a command that is not a review: review --help, or merge on a PR", () => {
  for (const line of ["  101  00:01  dori review --help", " 4242  00:03  bun ./bin/dori.js merge o/r#20"])
    expect([line, push(line).exitCode]).toEqual([line, 0]);
});

test("the override lets the push through and says so on stderr", () => {
  const r = push(review("bun ./bin/dori.js"), { DORI_ALLOW_PUSH_DURING_REVIEW: "1" });
  expect([r.exitCode, r.stderr.toString().includes("DORI_ALLOW_PUSH_DURING_REVIEW=1")]).toEqual([0, true]);
});

test("a ps that fails says so on every push, but the same failure only once a day", () => {
  const repo = checkout();
  const bin = psStub("", 1);
  const record = join(repo, ".git", "pre-push-ps-warning");
  const path = `${bin}:/usr/bin:/bin`;
  const run = () => Bun.spawnSync(["/bin/bash", "ops/hooks/pre-push"], { cwd: repo, env: { ...gitEnv, PATH: path } });
  const first = run();
  expect(first.exitCode).toBe(0);
  expect(first.stderr.toString()).toContain("could not read the process table");
  const record2 = readFileSync(record, "utf8").trim();
  // The record carries the time it was made, so the skip can expire instead of outliving the failure; the cause after
  // it is ps's own message, possibly empty.
  const age = Date.now() / 1000 - Number(record2.split(/ +/)[0]);
  expect(age >= 0 && age < 120).toBe(true);
  // The same failure within the day stays quiet rather than repeating every push.
  expect(run().stderr.toString()).toBe("");
  // A day later the same failure is said again.
  writeFileSync(record, `${Date.now() / 1000 - 86401}\n`);
  expect(run().stderr.toString()).toContain("could not read the process table");
  // A ps that answers retires the record.
  const quiet = "could not read the process table";
  const PATH = "/usr/bin:/bin";
  const answered = Bun.spawnSync(["/bin/bash", "ops/hooks/pre-push"], { cwd: repo, env: { ...gitEnv, PATH } });
  const retires = !answered.stderr.toString().includes(quiet) && !existsSync(record);
  // When ps breaks again, that is a new failure and is said at once.
  expect([retires, run().stderr.toString().includes(quiet)]).toEqual([true, true]);
});

test("a shape that only looks like a review is let through: the subcommand is a flag's value", () => {
  const lines = [
    " 4242  00:03  bun ./bin/dori.js --text review o/dori-superagent#20",
    " 4242  00:03  bun ./bin/dori.js show --review o/dori-superagent#20",
    // `review` here is the PR slot's successor: the bare token after it is a flag, not the subcommand.
    " 4242  00:03  bun ./bin/dori.js o/dori-superagent#20 review --model opus",
  ];
  for (const line of lines) expect([line, push(line).exitCode]).toEqual([line, 0]);
});

test("the push message names the PR the review runs, not the first #N on the command line", () => {
  // `review` may come before its PR; a later argument naming another PR must not stand in for it.
  const notes = push(" 4242  00:03  bun /r/src/cli.ts review o/r#20 --note o/other#7").stderr.toString();
  expect([notes.includes("o/r#20"), notes.includes("o/other#7")]).toEqual([true, false]);
});

const anchor = (t: string) => ` 4242  00:03  bun ./bin/dori.js ${t} o/dori-superagent#20`;
test("every way a review is launched is blocked, and each message names its PR", () => {
  const lines = [
    anchor("--model opus review"),
    anchor("--brief X review"),
    anchor("--text=hi --model=opus review"),
    anchor("--force review"),
    anchor("review --brief"),
    anchor("review"),
    " 4242  00:03  bun run /r/src/cli.ts review o/dori-superagent#20",
    " 4242  00:03  bunx dori review o/dori-superagent#20",
    " 4242  00:03  timeout 600 dori review o/dori-superagent#20",
    " 4242  00:03  dori review o/dori-superagent#20",
    " 4242  00:03  bun /Users/jib/.bun/bin/dori review o/dori-superagent#20",
    " 4242  00:03  bun /r/pr-9/jobs/#12/bin/dori.js review o/dori-superagent#20",
    " 4242  00:03  bun --smol /r/src/cli.ts --model opus review o/dori-superagent#20",
  ];
  for (const line of lines) {
    const r = push(line);
    expect([line, r.exitCode, r.stderr.toString().includes("o/dori-superagent#20")]).toEqual([line, 1, true]);
  }
});

// An environment-dependent smoke test (GNU/BSD `ps -eo ... -ww`, no stub): an unusual platform fails here first; the
// hook contract itself is covered by the stub-`ps` tests above.
test("the real ps reads the process table without the failure message", () => {
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/pre-push"], {
    cwd: checkout(),
    env: { ...gitEnv, PATH: "/usr/bin:/bin" },
  });
  expect(r.stderr.toString()).not.toContain("could not read the process table");
});

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync([realGit, ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const copyOps = (repo: string) => {
  mkdirSync(join(repo, "ops", "hooks"), { recursive: true });
  for (const name of ["pre-push", "install-hooks"]) {
    writeFileSync(join(repo, "ops", "hooks", name), readFileSync(join(resolve(import.meta.dir, "../ops/hooks"), name)));
  }
};
const checkout = (): string => {
  const root = mkdtempSync(join(tmpdir(), "dori-hooks-"));
  roots.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  copyOps(repo);
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "hooks");
  return repo;
};
test("install-hooks writes the guard into a fresh checkout", () => {
  const repo = checkout();
  // The checkout's own copy, so the installer's default root (its script location) is this throwaway repo.
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks"], { cwd: repo, env: gitEnv });
  expect(r.exitCode).toBe(0);
  expect(existsSync(join(repo, ".git", "hooks", "pre-push"))).toBe(true);
});

test("install-hooks from a lane worktree installs into the shared hooks dir, not a stray path", () => {
  const repo = checkout();
  git(repo, "worktree", "add", "-q", join(repo, "..", "lane"), "HEAD");
  const lane = join(repo, "..", "lane");
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks"], { cwd: lane, env: gitEnv });
  expect(r.exitCode).toBe(0);
  // A worktree's .git is a file, so --git-path answers absolute; the guard must still land in the one shared dir.
  expect(existsSync(join(repo, ".git", "hooks", "pre-push"))).toBe(true);
  // A path prefixed with the root by mistake would write a second pre-push somewhere under the worktree.
  expect([...new Bun.Glob("**/pre-push").scanSync({ cwd: lane, dot: true })]).toEqual(["ops/hooks/pre-push"]);
});

test("install-hooks replaces an earlier version of this same guard", () => {
  const repo = checkout();
  // The 2026-12-04 hook lived only in .git/hooks; upgrading a machine that already has it must not be refused.
  // Written to disk, not a template the shell expands: the bytes are the legacy guard's own test.
  const legacy = `#!/bin/bash\nif [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ]; then\n  exit 0\nfi\n`;
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), legacy);
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks"], { cwd: repo, env: gitEnv });
  expect(r.exitCode).toBe(0);
  expect(readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8")).toContain("push blocked");
});

test("install-hooks refuses to replace a hook it did not write", () => {
  const repo = checkout();
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), "#!/bin/sh\necho foreign\n");
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks"], { cwd: repo, env: gitEnv });
  expect(r.exitCode).toBe(1);
  expect(readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8")).toContain("foreign");
});

test("install-hooks does not mistake a foreign hook that only mentions the override variable for ours", () => {
  const repo = checkout();
  const foreign = "#!/bin/sh\n# DORI_ALLOW_PUSH_DURING_REVIEW is handled by another tool\necho foreign\n";
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), foreign);
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks"], { cwd: repo, env: gitEnv });
  expect(r.exitCode).toBe(1);
  expect(readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8")).toBe(foreign);
});

test("install-hooks does not mistake a foreign hook that tests the override variable for ours", () => {
  const repo = checkout();
  // The closest neighbour to that guard: the same test, but the override only short-circuits one step.
  const foreign = `#!/bin/sh\nmake sure: [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ] && echo\nexit 0\n`;
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), foreign);
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks"], { cwd: repo, env: gitEnv });
  expect([r.exitCode, readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8") === foreign]).toEqual([1, true]);
});

test("install-hooks with several roots writes the guard into each repository", () => {
  const first = checkout();
  const second = checkout();
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks", first, second], { cwd: first, env: gitEnv });
  expect(r.exitCode).toBe(0);
  for (const repo of [first, second])
    expect(readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8")).toContain("push blocked");
});

test("a foreign root does not undo an earlier root's install, and the failure is named", () => {
  const mine = checkout();
  const theirs = checkout();
  writeFileSync(join(theirs, ".git", "hooks", "pre-push"), "#!/bin/sh\necho foreign\n");
  const r = Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks", mine, theirs], { cwd: mine, env: gitEnv });
  const named = r.stderr.toString().includes(`failed in 1 of 2 roots: ${theirs}`);
  const kept = readFileSync(join(mine, ".git", "hooks", "pre-push"), "utf8").includes("push blocked");
  expect([r.exitCode, named, kept]).toEqual([1, true, true]);
});

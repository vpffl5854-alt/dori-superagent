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

// The real ops/hooks/pre-push against a stub `ps` on PATH, so each launch shape is exercised without a real review, and
// in a throwaway checkout, so its ps-warning cache never lands in this repository's .git.
const hook = resolve(import.meta.dir, "../ops/hooks/pre-push");
const realGit = Bun.which("git") ?? "/usr/bin/git";
const { DORI_ALLOW_PUSH_DURING_REVIEW: _o, GIT_DIR: _g, GIT_WORK_TREE: _w, ...cleanEnv } = process.env;
const harnessBin = () => dirname(Bun.which("bun") ?? "/usr/bin/bun");
const gitEnv = { ...cleanEnv, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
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

const review = (launcher: string) => ` 4242  00:03  ${launcher} review vpffl5854-alt/dori-superagent#20`;
const anchor = (t: string) => ` 4242  00:03  bun ./bin/dori.js ${t} o/dori-superagent#20`;
const stubPath = (line: string) => [psStub(line), harnessBin(), "/usr/bin", "/bin"].join(":");
const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync([realGit, ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const copyOps = (repo: string) => {
  mkdirSync(join(repo, "ops", "hooks"), { recursive: true });
  for (const name of ["pre-push", "install-hooks"])
    writeFileSync(join(repo, "ops", "hooks", name), readFileSync(resolve(import.meta.dir, "../ops/hooks", name)));
};
let slug = 0;
const checkout = (): string => {
  const repo = join(mkdtempSync(join(tmpdir(), `dori-hooks-${++slug}-`)), "repo");
  roots.push(dirname(repo));
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  copyOps(repo);
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "hooks");
  return repo;
};
// A private copy per run, since install-hooks tests overwrite ops/hooks; "../.." holds a "src" symlink to this repo.
const hookCopy = (): string => {
  const root = mkdtempSync(join(tmpdir(), "dori-hook-bin-"));
  roots.push(root);
  mkdirSync(join(root, "ops", "hooks"), { recursive: true });
  symlinkSync(resolve(import.meta.dir, "..", "src"), join(root, "src"));
  const copy = join(root, "ops", "hooks", "pre-push");
  writeFileSync(copy, readFileSync(hook));
  return copy;
};
const runHook = (path: string, extra: Record<string, string> = {}) => {
  const env = { ...gitEnv, ...extra, PATH: extra["PATH"] ?? `${harnessBin()}:${path}` };
  return Bun.spawnSync(["/bin/bash", hookCopy()], { env, cwd: checkout(), stdin: new Uint8Array() });
};
const push = (line: string, extra: Record<string, string> = {}) => runHook(stubPath(line), extra);
const install = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks", ...args], { cwd, env: gitEnv });
const guardOf = (repo: string) =>
  readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8").includes("push blocked");

test("a review launched through any dori entry point is blocked, and each message names its PR", () => {
  const any = [review("bun ./bin/dori.js"), review("bun /Users/jib/dori-superagent/src/cli.ts"), review("dori")];
  const blocked = (line: string) => [line, push(line).exitCode, push(line).stderr.toString().includes("#20")];
  for (const line of any) expect(blocked(line)).toEqual([line, 1, true]);
  const err = push(review("bun ./bin/dori.js")).stderr.toString();
  expect([err.includes("4242"), err.includes("00:03")]).toEqual([true, true]);
});

test("allows a push when nothing is reviewing, prose that only says review, and a quoted one", () => {
  const lines = ["  101  00:01  -zsh", " 4242  00:03  bun ./bin/dori.js report x reviewer y"];
  for (const line of lines) expect([line, push(line).exitCode, push(line).stderr.toString()]).toEqual([line, 0, ""]);
  const quoted = " 4242  00:03  git commit -m fix-review-of-src/cli.ts-in-vpffl5854-alt/dori-superagent#20";
  expect([quoted, push(quoted).exitCode]).toEqual([quoted, 0]);
});

test("allows a command that is not a review: merge on a PR, or a usage that --help stops first", () => {
  // `dori review o/r#1 --help` prints the usage and returns before any review starts (src/cli.ts), PR named or not.
  const lines = ["  101  00:01  dori review --help", " 4242  00:03  bun ./bin/dori.js --help review o/r#20"];
  for (const line of lines) expect([line, push(line).exitCode]).toEqual([line, 0]);
  expect(push(" 4242  00:03  bun ./bin/dori.js merge o/r#20").exitCode).toBe(0);
});

test("the subcommand is the first positional, and a flag the CLI calls boolean never swallows the review after it", async () => {
  // The CLI runs the first positional, so a PR before a non-review subcommand is not a review (src/cli.ts).
  const notReview = anchor("o/dori-superagent#20 review --model opus");
  // The hook reads src/cli-args.ts for the boolean list rather than a copy that can drift; `--flag=value` is that flag
  // and its value, never a value flag. Async spawns, awaited: a synchronous spawn of the help line stalls here.
  const repo = checkout();
  const copy = hookCopy();
  const at = (t: string) =>
    Bun.spawn(["/bin/bash", copy], { env: { ...gitEnv, PATH: stubPath(anchor(t)) }, cwd: repo });
  const plain = Bun.spawn(["/bin/bash", copy], { env: { ...gitEnv, PATH: stubPath(notReview) }, cwd: repo });
  for (const flag of BOOLEAN_FLAGS) {
    const [bare, valued] = [at(`--${flag} review`), at(`--${flag}=yes review`)];
    await Promise.all([bare.exited, valued.exited]);
    // `--help` prints the usage and never reviews, so only it is let through; every other boolean flag lets the review
    // through to be blocked.
    expect([flag, bare.exitCode, valued.exitCode]).toEqual([flag, flag === "help" ? 0 : 1, 1]);
  }
  await plain.exited;
  expect(plain.exitCode).toBe(0);
});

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
    " 4242  00:03  bun /Users/jib/.bun/bin/dori review o/dori-superagent#20",
    " 4242  00:03  bun /r/pr-9/jobs/#12/bin/dori.js review o/dori-superagent#20",
  ];
  for (const line of lines) {
    const r = push(line);
    expect([line, r.exitCode, r.stderr.toString().includes("o/dori-superagent#20")]).toEqual([line, 1, true]);
  }
});

test("the push message names the PR the review runs, not the first #N on the command line", () => {
  const notes = push(" 4242  00:03  bun /r/src/cli.ts review o/r#20 --note o/other#7").stderr.toString();
  expect([notes.includes("o/r#20"), notes.includes("o/other#7")]).toEqual([true, false]);
});

test("the override lets the push through and says so on stderr", () => {
  const r = push(review("bun ./bin/dori.js"), { DORI_ALLOW_PUSH_DURING_REVIEW: "1" });
  expect([r.exitCode, r.stderr.toString().includes("DORI_ALLOW_PUSH_DURING_REVIEW=1")]).toEqual([0, true]);
});

// An environment-dependent smoke test (GNU/BSD `ps -eo ... -ww`, no stub): an unusual platform fails here first.
test("the real ps reads the process table without the failure message", () => {
  const r = Bun.spawnSync(["/bin/bash", hookCopy()], { cwd: checkout(), env: { ...gitEnv, PATH: "/usr/bin:/bin" } });
  expect(r.stderr.toString()).not.toContain("could not read");
});

test("install-hooks writes the guard into a fresh checkout", () => {
  // The checkout's own copy, so the installer's default root (its script location) is this throwaway repo.
  const repo = checkout();
  expect([install(repo).exitCode, guardOf(repo)]).toEqual([0, true]);
});

test("install-hooks from a lane worktree installs into the shared hooks dir, not a stray path", () => {
  const repo = checkout();
  const lane = join(repo, "..", "lane");
  git(repo, "worktree", "add", "-q", lane, "HEAD");
  // A worktree's .git is a file, so --git-path answers absolute: the guard lands in the one shared dir, nowhere under it.
  const stray = [...new Bun.Glob("**/pre-push").scanSync({ cwd: lane, dot: true })];
  const r = install(lane);
  expect([r.exitCode, existsSync(join(repo, ".git", "hooks", "pre-push")), ...stray]).toEqual([
    0,
    true,
    "ops/hooks/pre-push",
  ]);
});

test("install-hooks replaces an earlier version of this same guard", () => {
  const repo = checkout();
  // The 2026-12-04 hook lived only in .git/hooks; upgrading a machine that already has it must not be refused.
  const legacy = `#!/bin/bash\nif [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ]; then\n  exit 0\nfi\n`;
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), legacy);
  expect([install(repo).exitCode, guardOf(repo)]).toEqual([0, true]);
});

test("install-hooks refuses to replace a hook it did not write", () => {
  const repo = checkout();
  const foreign = "#!/bin/sh\n# DORI_ALLOW_PUSH_DURING_REVIEW is handled by another tool\necho foreign\n";
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), foreign);
  expect([install(repo).exitCode, readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8")]).toEqual([1, foreign]);
});

test("install-hooks does not mistake a foreign hook that only mentions the override variable for ours", () => {
  const repo = checkout();
  const foreign = `#!/bin/sh\nmake sure: [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ] && echo\nexit 0\n`;
  writeFileSync(join(repo, ".git", "hooks", "pre-push"), foreign);
  const kept = readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8") === foreign;
  expect([install(repo).exitCode, kept]).toEqual([1, true]);
});

test("install-hooks with several roots writes the guard into each repository", () => {
  const [first, second] = [checkout(), checkout()];
  expect([install(first, first, second).exitCode, guardOf(first), guardOf(second)]).toEqual([0, true, true]);
});

test("a foreign root does not undo an earlier root's install, and the failure is named", () => {
  const [mine, theirs] = [checkout(), checkout()];
  writeFileSync(join(theirs, ".git", "hooks", "pre-push"), "#!/bin/sh\necho foreign\n");
  const r = install(mine, mine, theirs);
  expect([r.exitCode, r.stderr.toString().includes(`failed in 1 of 2 roots: ${theirs}`), guardOf(mine)]).toEqual([
    1,
    true,
    true,
  ]);
});

test("a ps that fails is said once a day, and the override retires the record", () => {
  const repo = checkout();
  const record = join(repo, ".git", "pre-push-ps-warning");
  const copy = hookCopy();
  const run = (bin = psStub("", 1), extra: Record<string, string> = {}) =>
    Bun.spawnSync(["/bin/bash", copy], {
      cwd: repo,
      env: { ...gitEnv, ...extra, PATH: `${bin}:${harnessBin()}:/usr/bin:/bin` },
    });
  const says = (r: ReturnType<typeof run>, s: string) => r.stderr.toString().includes(s);
  const quiet = "could not read the process table";
  // The record carries when it was made, so the skip expires with the failure. An override decides before ps runs, so it
  // retires the record at once; the lead's review is running while this lane tests, hence the override first.
  const over = run(psStub("", 1), { DORI_ALLOW_PUSH_DURING_REVIEW: "1" });
  expect([over.exitCode, existsSync(record), says(over, "DORI_ALLOW_PUSH_DURING_REVIEW=1")]).toEqual([0, false, true]);
  // The first failure also names the platform limit, because the cache then keeps the guard blind.
  const first = run();
  const age = Date.now() / 1000 - Number(readFileSync(record, "utf8").trim().split(/ +/)[0]);
  expect([age < 120, says(first, quiet), says(first, "cannot see a review here")]).toEqual([true, true, true]);
  // The same failure within the day stays quiet; an hour later it is said again, without the platform line.
  expect(run().stderr.toString()).toBe("");
  writeFileSync(record, `${Date.now() / 1000 - 3601}\n`);
  const later = run();
  expect([says(later, quiet), says(later, "cannot see")]).toEqual([true, false]);
  // A ps that answers again retires the record, and the next failure is a new one, said at once.
  run("/usr/bin/:/bin");
  expect([existsSync(record), says(run(), quiet)]).toEqual([false, true]);
});

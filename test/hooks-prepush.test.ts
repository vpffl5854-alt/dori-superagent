import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The real ops/hooks/pre-push against a stub `ps` on PATH, so each launch shape is exercised without starting a real
// review. 2026-12-05: the guard grepped for `dori.js review`, which caught the bin/dori shim and let
// `bun <repo>/src/cli.ts review` — the command the lane rules document — pass untouched.
const hook = resolve(import.meta.dir, "../ops/hooks/pre-push");
const realGit = Bun.which("git") ?? "/usr/bin/git";
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A bin dir whose `ps` prints one fixed command line, standing in for a running process table. */
function psStub(line: string): string {
  const root = mkdtempSync(join(tmpdir(), "dori-prepush-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ps"), `#!/bin/sh\nprintf '%s\\\\n' "${line.replaceAll('"', '\\"')}"\n`);
  chmodSync(join(bin, "ps"), 0o755);
  return bin;
}

const push = (line: string, extra: Record<string, string> = {}) => {
  const env: Record<string, string> = {
    PATH: `${psStub(line)}:/usr/bin:/bin`,
    ...extra,
  };
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !(k in env)) env[k] = v;
  return Bun.spawnSync(["/bin/bash", hook], { env, stdin: new TextEncoder().encode("") });
};

const review = (launcher: string) => ` 4242  00:03  ${launcher} review vpffl5854-alt/dori-superagent#20`;

test("blocks a review launched through the bin/dori shim", () => {
  expect(push(review("bun ./bin/dori.js")).exitCode).toBe(1);
});

test("blocks a review launched as bun <repo>/src/cli.ts — the documented command", () => {
  const r = push(review("bun /Users/jib/dori-superagent/src/cli.ts"));
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("push blocked");
});

test("blocks a review launched through the global dori symlink", () => {
  const r = push(review("bun /Users/jib/.bun/install/global/node_modules/dori-mode-scripts/src/cli.ts"));
  expect(r.exitCode).toBe(1);
});

test("names the PR, pid and elapsed time it found", () => {
  const r = push(review("bun ./bin/dori.js"));
  const err = r.stderr.toString();
  expect(err).toContain("#20");
  expect(err).toContain("4242");
  expect(err).toContain("00:03");
});

test("allows a push when nothing is reviewing", () => {
  const r = push("  101  00:01  -zsh");
  expect(r.exitCode).toBe(0);
  expect(r.stderr.toString()).toBe("");
});

test("allows prose that merely contains the word review", () => {
  expect(push(" 4242  00:03  bun ./bin/dori.js report x reviewer y").exitCode).toBe(0);
});

test("allows dori review --help, which names no PR", () => {
  expect(push("  101  00:01  dori review --help").exitCode).toBe(0);
});

test("allows merge and report on the same PR", () => {
  expect(push(" 4242  00:03  bun ./bin/dori.js merge vpffl5854-alt/dori-superagent#20").exitCode).toBe(0);
});

test("the override lets the push through and says so on stderr", () => {
  const r = push(review("bun ./bin/dori.js"), { DORI_ALLOW_PUSH_DURING_REVIEW: "1" });
  expect(r.exitCode).toBe(0);
  expect(r.stderr.toString()).toContain("DORI_ALLOW_PUSH_DURING_REVIEW=1");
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
  expect(existsSync(join(lane, "Users"))).toBe(false);
});

test("install-hooks replaces an earlier version of this same guard", () => {
  const repo = checkout();
  // The 2026-12-04 hook lived only in .git/hooks; upgrading a machine that already has it must not be refused.
  // Written to disk, not a template the shell expands: the bytes are the legacy guard's own test.
  const legacy = `#!/bin/bash\nif [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ]; then exit 0; fi\n`;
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

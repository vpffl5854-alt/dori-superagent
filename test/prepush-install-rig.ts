import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// ops/hooks/install-hooks over throwaway checkouts: it installs a shim that runs the body at HEAD, replaces this
// guard's own earlier copies, and leaves a hook it did not write alone.
export const realGit = Bun.which("git") ?? "/usr/bin/git";
export const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
export const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

export const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync([realGit, ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
export const real = (name: string) => readFileSync(resolve(import.meta.dir, "../ops/hooks", name));
let slug = 0;
/** A checkout with this repository's installer and shim, and `ops/hooks/pre-push` unless `omit` says otherwise. */
export const checkout = (opts: { omit?: string[]; write?: Record<string, string> } = {}): string => {
  const repo = join(mkdtempSync(join(tmpdir(), `dori-install-hooks-${++slug}-`)), "repo");
  roots.push(dirname(repo));
  mkdirSync(join(repo, "ops", "hooks"), { recursive: true });
  for (const name of ["pre-push", "install-hooks", "pre-push-mirror"]) {
    if (opts.omit?.includes(name)) continue;
    writeFileSync(join(repo, "ops", "hooks", name), real(name), { mode: 0o755 });
  }
  for (const [path, body] of Object.entries(opts.write ?? {})) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body, { mode: 0o755 });
  }
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "hooks");
  return repo;
};
export const install = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks", ...args], { cwd, env: gitEnv });
// --git-path hooks answers the shared dir (absolute inside a worktree), which is where the shim lands either way.
export const hookPath = (repo: string) => resolve(repo, git(repo, "rev-parse", "--git-path", "hooks"), "pre-push");
// Installed means: the shim is there and it resolves a body from that checkout's HEAD.
export const probe = (cwd: string, hook = hookPath(cwd)) =>
  Bun.spawnSync(["/bin/bash", hook, "--path-is-not-a-push"], { cwd, env: gitEnv });
export const guardOf = (repo: string) => probe(repo).stdout.toString().trim() === "ran guard";
// The shim is the installed file: the one that resolves a body at the checkout's HEAD rather than carrying a copy of it.
export const shimOf = (repo: string) => readFileSync(hookPath(repo), "utf8").includes("pre-push guard, shim");

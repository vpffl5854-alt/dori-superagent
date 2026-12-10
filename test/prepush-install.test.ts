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
const realGit = Bun.which("git") ?? "/usr/bin/git";
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync([realGit, ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const real = (name: string) => readFileSync(resolve(import.meta.dir, "../ops/hooks", name));
let slug = 0;
/** A checkout with this repository's installer and shim, and `ops/hooks/pre-push` unless `omit` says otherwise. */
const checkout = (opts: { omit?: string[]; write?: Record<string, string> } = {}): string => {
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
const install = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["/bin/bash", "ops/hooks/install-hooks", ...args], { cwd, env: gitEnv });
// --git-path hooks answers the shared dir (absolute inside a worktree), which is where the shim lands either way.
const hookPath = (repo: string) => resolve(repo, git(repo, "rev-parse", "--git-path", "hooks"), "pre-push");
// Installed means: the shim is there and it resolves a body from that checkout's HEAD.
const probe = (cwd: string, hook = hookPath(cwd)) =>
  Bun.spawnSync(["/bin/bash", hook, "--path-is-not-a-push"], { cwd, env: gitEnv });
const guardOf = (repo: string) => probe(repo).stdout.toString().trim() === "ran guard";
// The shim is the installed file: the one that resolves a body at the checkout's HEAD rather than carrying a copy of it.
const shimOf = (repo: string) => readFileSync(hookPath(repo), "utf8").includes("pre-push guard, shim");

test("install-hooks writes the shim into a fresh checkout, and it resolves the body", () => {
  // The checkout's own copy, so the installer's default root (its script location) is this throwaway repo.
  const repo = checkout();
  expect([install(repo).exitCode, shimOf(repo), guardOf(repo)]).toEqual([0, true, true]);
});

test("the shim runs the body of the checkout being pushed, from a lane worktree too", () => {
  // Lanes push from worktrees, which share the repository's hooks dir: the body must come from the lane's HEAD, and the
  // installed file must not be a copy of it.
  const marker = join(mkdtempSync(join(tmpdir(), "dori-shim-body-")), "ran.txt");
  const repo = checkout({ write: { "ops/hooks/pre-push": `#!/bin/bash\necho BODY_RAN > "${marker}"\n` } });
  roots.push(dirname(marker));
  const lane = join(repo, "..", "lane");
  git(repo, "worktree", "add", "-q", lane, "HEAD");
  const r = install(lane);
  const pushed = Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
    cwd: lane,
    env: gitEnv,
  });
  expect([r.exitCode, shimOf(repo), pushed.exitCode, readFileSync(marker, "utf8")]).toEqual([0, true, 0, "BODY_RAN\n"]);
});

test("the shim runs the working-tree body, never the HEAD blob a pushed branch could plant", () => {
  // 2026-12-10 review (HIGH): the shim read the body with `git cat-file blob HEAD:ops/hooks/pre-push`, so a checkout
  // on an untrusted branch executed that branch's script on every push, before anyone had read it. The body must come
  // from the working tree the pusher can see. The committed body here would write HEAD_RAN; the working tree writes
  // TREE_RAN, and only the second may run.
  const dir = mkdtempSync(join(tmpdir(), "dori-shim-tree-"));
  roots.push(dir);
  const headMarker = join(dir, "head.txt");
  const treeMarker = join(dir, "tree.txt");
  const repo = checkout({ write: { "ops/hooks/pre-push": `#!/bin/bash\necho HEAD_RAN > "${headMarker}"\n` } });
  install(repo);
  writeFileSync(join(repo, "ops/hooks/pre-push"), `#!/bin/bash\necho TREE_RAN > "${treeMarker}"\n`, { mode: 0o755 });
  const pushed = Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
    cwd: repo,
    env: gitEnv,
  });
  expect([
    pushed.exitCode,
    existsSync(headMarker),
    existsSync(treeMarker) ? readFileSync(treeMarker, "utf8") : "",
  ]).toEqual([0, false, "TREE_RAN\n"]);
});

test("install-hooks from a lane worktree installs into the shared hooks dir, not a stray path", () => {
  const repo = checkout();
  const lane = join(repo, "..", "lane");
  git(repo, "worktree", "add", "-q", lane, "HEAD");
  // A worktree's .git is a file, so --git-path answers absolute: the shim lands in the one shared dir, nowhere under it.
  const stray = [...new Bun.Glob("**/pre-push").scanSync({ cwd: lane, dot: true })];
  const r = install(lane);
  expect([r.exitCode, existsSync(hookPath(repo)), probe(lane).stdout.toString().trim(), ...stray]).toEqual([
    0,
    true,
    "ran guard",
    "ops/hooks/pre-push",
  ]);
});

test("install-hooks replaces a stale copy of this guard with the shim", () => {
  // 2026-12-07: the live checkout ran an installed copy that had fallen 70 lines behind ops/hooks/pre-push and refused
  // every push. A copy carrying this guard's header is ours, and the shim takes its place.
  const repo = checkout();
  writeFileSync(hookPath(repo), real("pre-push"), { mode: 0o755 });
  const r = install(repo);
  expect([r.exitCode, shimOf(repo), readFileSync(hookPath(repo), "utf8").includes("push blocked")]).toEqual([
    0,
    true,
    false,
  ]);
});

test("install-hooks replaces an earlier version of this same guard", () => {
  // The 2026-12-04 hook lived only in .git/hooks: the override test on a line, then an `exit 0`.
  const repo = checkout();
  const legacy = `#!/bin/bash\nif [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ]; then\n  exit 0\nfi\n`;
  writeFileSync(hookPath(repo), legacy);
  expect([install(repo).exitCode, shimOf(repo)]).toEqual([0, true]);
});

test("install-hooks refuses to replace a hook it did not write", () => {
  const repo = checkout();
  const foreign = "#!/bin/sh\n# DORI_ALLOW_PUSH_DURING_REVIEW is handled by another tool\necho foreign\n";
  writeFileSync(hookPath(repo), foreign);
  expect([install(repo).exitCode, readFileSync(hookPath(repo), "utf8")]).toEqual([1, foreign]);
});

test("install-hooks does not mistake a foreign hook that only mentions the override variable for ours", () => {
  // The test on a line, with no if and no exit 0 after it, is not the legacy pair that follows the if line.
  const repo = checkout();
  const foreign = `#!/bin/sh\necho'able: [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ] && echo\nexit 0\n`;
  writeFileSync(hookPath(repo), foreign);
  expect([install(repo).exitCode, readFileSync(hookPath(repo), "utf8") === foreign]).toEqual([1, true]);
});

test("install-hooks with several roots writes the shim into each repository", () => {
  const [first, second] = [checkout(), checkout()];
  expect([install(first, first, second).exitCode, guardOf(first), guardOf(second)]).toEqual([0, true, true]);
});

test("a foreign root does not undo an earlier root's install, and the failure is named", () => {
  const [mine, theirs] = [checkout(), checkout()];
  writeFileSync(hookPath(theirs), "#!/bin/sh\necho foreign\n");
  const r = install(mine, mine, theirs);
  expect([r.exitCode, r.stderr.toString().includes(`failed in 1 of 2 roots: ${theirs}`), guardOf(mine)]).toEqual([
    1,
    true,
    true,
  ]);
});

test("install-hooks exits 3 for a root whose HEAD has no body, apart from an install and a failure", () => {
  // install.sh printed a body-less root as installed before: the shim was there, so nothing guards its pushes and the
  // operator read success. The outcome has its own status and its own machine-readable line.
  const repo = checkout({ omit: ["pre-push"] });
  const r = install(repo);
  const err = r.stderr.toString();
  // git names the root through its resolved toplevel (/private/var/... for /var/... on macOS), so the line is matched at its end.
  expect([r.exitCode, err.includes(`install-hooks: unresolved: ${realpathSync(repo)}\n`), shimOf(repo)]).toEqual([
    3,
    true,
    true,
  ]);
  const mixed = checkout();
  const both = install(mixed, mixed, repo);
  expect([both.exitCode, both.stderr.toString().includes("install-hooks: failed in")]).toEqual([3, false]);
});

test("each push runs the body from a work dir of its own, and leaves none behind", () => {
  // Two pushes at once used to share one pre-push.body beside the shim. Each run now writes its body to a fresh dir
  // whose name the body reports, and the trap removes it however the push ends: a refusal (here exit 1) leaves nothing.
  const spy = join(mkdtempSync(join(tmpdir(), "dori-shim-spy-")), "spy");
  roots.push(dirname(spy));
  const body = `#!/bin/bash\nprintf '%s\\n' "$0" >> '${spy}'\nexit "\${FAIL:-0}"\n`;
  const repo = checkout({ write: { "ops/hooks/pre-push": body } });
  install(repo);
  const push = (env: Record<string, string> = {}) =>
    Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
      cwd: repo,
      env: { ...gitEnv, ...env },
    }).exitCode;
  const [first, second] = [push(), push({ FAIL: "1" })];
  const ran = readFileSync(spy, "utf8").trim().split("\n");
  const dirs = ran.map((p) => dirname(p));
  expect([first, second]).toEqual([0, 1]);
  expect([new Set(dirs).size, ran.every((p) => /\/pre-push$/.test(p))]).toEqual([2, true]);
  // Removed however the push ended: the run that exited 1 left nothing behind either.
  expect(dirs.filter((d) => existsSync(d))).toEqual([]);
  expect(readdirSync(join(hookPath(repo), "..")).filter((n) => n.startsWith(".pre-push."))).toEqual([]);
  // The body must not depend on its copy's depth: it asks git for the checkout (\`rev-parse --show-toplevel\`), so a copy
  // under \`<git dir>/.pre-push.X/hooks\` (whose \`../..\` is the git dir) still reads that checkout's src/cli-args.ts.
  const bodyText = readFileSync(join(import.meta.dir, "..", "ops", "hooks", "pre-push"), "utf8");
  expect(bodyText).toContain("git rev-parse --show-toplevel");
  expect(bodyText).not.toContain('dirname "$0")/../..');
});

test("the push's stdin, git's ref-update list, reaches the body unchanged", () => {
  // git hands a pre-push hook the ref lines on stdin. The copy the shim writes must not cut the body off from them.
  const seen = join(mkdtempSync(join(tmpdir(), "dori-shim-stdin-")), "stdin.txt");
  roots.push(dirname(seen));
  const body = `#!/bin/bash\ncat >'${seen}'\n`;
  const repo = checkout({ write: { "ops/hooks/pre-push": body } });
  install(repo);
  const refs =
    "refs/heads/lane 1111111111111111111111111111111111111111 refs/heads/lane 2222222222222222222222222222222222222222\n";
  const r = Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
    cwd: repo,
    env: gitEnv,
    stdin: new TextEncoder().encode(refs),
  });
  expect([r.exitCode, readFileSync(seen, "utf8")]).toEqual([0, refs]);
});

test("a body at HEAD but not in the working tree is refused, not pushed unguarded", () => {
  // 2026-12-10 (lead's rule): the shim never runs HEAD's blob (that is the 2026-12-07 hole), but a checkout whose file
  // was moved out from under the push is refused loudly instead of passing as unguarded.
  const repo = checkout({ write: { "ops/hooks/pre-push": "#!/bin/bash\nexit 0\n" } });
  install(repo);
  rmSync(join(repo, "ops/hooks/pre-push"));
  const run = Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
    cwd: repo,
    env: gitEnv,
  });
  expect([run.exitCode, run.stderr.toString().includes("PREPUSH_BODY_MISSING")]).toEqual([1, true]);
});

test("the body is handed git's arguments (the pushed remote first) whatever stdin is", () => {
  // git runs a hook as pre-push <remote> <url>; a shim that shifts the first argument on a TTY takes the remote away.
  const seen = join(mkdtempSync(join(tmpdir(), "dori-shim-args-")), "args.txt");
  roots.push(dirname(seen));
  const body = '#!/bin/bash\nprintf \'%s|%s\\n\' "$1" "$2" >\'' + seen + "'\n";
  const repo = checkout({ write: { "ops/hooks/pre-push": body } });
  install(repo);
  const r = Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
    cwd: repo,
    env: gitEnv,
    stdin: "inherit",
  });
  expect([r.exitCode, readFileSync(seen, "utf8").trim()]).toEqual([0, "origin|https://example.invalid/r.git"]);
});

test("a checkout whose HEAD has no body still gets the shim, which keeps its pushes and says why", () => {
  // A checkout older than the guard (no ops/hooks/pre-push at HEAD) is not a failure: the shim it gets explains
  // itself, so its pushes go through unguarded instead of stopping with a stack of bash errors. It is not an install
  // either (exit 3, unresolved: line), which is what install.sh reads to keep the root out of "installed".
  const repo = checkout({ omit: ["pre-push"] });
  const r = install(repo);
  const run = Bun.spawnSync(["/bin/bash", hookPath(repo), "origin", "https://example.invalid/r.git"], {
    cwd: repo,
    env: gitEnv,
  });
  expect([r.exitCode, shimOf(repo), r.stderr.toString().includes("no ops/hooks/pre-push is in")]).toEqual([
    3,
    true,
    true,
  ]);
  expect([run.exitCode, run.stderr.toString().includes("nothing guards this push")]).toEqual([0, true]);
});

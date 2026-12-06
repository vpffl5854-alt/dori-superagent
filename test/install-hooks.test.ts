import { expect, test } from "bun:test";
import { afterEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// install.sh over a checkout of a local upstream, focused on the pre-push guard it now installs and fails without.
const script = resolve(import.meta.dir, "../install.sh");
const realHooks = resolve(import.meta.dir, "../ops/hooks");
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const gitDir = dirname(Bun.which("git") ?? "/usr/bin/git");
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync(["git", ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const hooksInstalled = (repo: string) => readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8");

function setup() {
  const root = mkdtempSync(join(tmpdir(), "dori-install-hooks-"));
  roots.push(root);
  const upstream = join(root, "upstream");
  const src = join(root, "src");
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(join(upstream, "skills/dori-mode/scripts/src"), { recursive: true });
  mkdirSync(join(upstream, "skills/dori-mode/references"), { recursive: true });
  mkdirSync(join(upstream, "ops/hooks"), { recursive: true });
  for (const name of ["pre-push", "install-hooks"]) {
    writeFileSync(join(upstream, "ops/hooks", name), readFileSync(join(realHooks, name)), { mode: 0o755 });
  }
  writeFileSync(join(upstream, "skills/dori-mode/scripts/src/cli.ts"), "v1\n");
  writeFileSync(join(upstream, "skills/dori-mode/references/config.example.json"), "{}\n");
  git(upstream, "init", "-q", "-b", "main");
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "v1");
  git(root, "clone", "-q", upstream, src);
  mkdirSync(home);
  mkdirSync(bin);
  const realBun = Bun.which("bun") ?? "/usr/local/bin/bun";
  writeFileSync(join(bin, "bun"), `#!/bin/sh\n[ "$1" = "-e" ] || exit 0\nshift\nexec '${realBun}' -e "$1"\n`);
  chmodSync(join(bin, "bun"), 0o755);
  const install = () => {
    const r = Bun.spawnSync(["bash", script], {
      env: {
        ...gitEnv,
        HOME: home,
        XDG_STATE_HOME: join(home, ".local/state"),
        XDG_CONFIG_HOME: join(home, ".config"),
        DORI_SRC: src,
        SKILLS_DIR: join(home, "skills"),
        PATH: `${bin}:${gitDir}:${dirname(realBun)}:/usr/bin:/bin`,
        DORI_NO_DORITERM: "1",
      },
    });
    return { code: r.exitCode, err: r.stderr.toString() };
  };
  return { upstream, src, home, install };
}

test("a fresh install carries the pre-push guard: the clone, and the liveRepo when config.json already names it", () => {
  // Given a home whose config.json already names the lanes' liveRepo.
  const { home, src, install } = setup();
  const live = join(home, "live");
  mkdirSync(live);
  mkdirSync(join(home, ".dori"));
  git(live, "init", "-q", "-b", "main");
  // GIT_CONFIG_GLOBAL=/dev/null makes `git init <dir>` guess bare, so the fixture repo is marked non-bare explicitly.
  git(live, "config", "core.bare", "false");
  writeFileSync(join(home, ".dori", "config.json"), `{"liveRepo":"${live}"}\n`);
  // When install.sh runs; then the guard is in the install clone and in liveRepo, where the lanes push from.
  const r = install();
  expect(r.code).toBe(0);
  expect(r.err).not.toContain("pre-push guard was not installed");
  expect(hooksInstalled(src)).toContain("push blocked");
  expect(hooksInstalled(live)).toContain("push blocked");
});

test("an install whose guard cannot be installed fails instead of reporting success", () => {
  // Given an upstream that ships pre-push without its installer (a lost exec bit or a renamed script).
  const { upstream, home, src, install } = setup();
  git(upstream, "rm", "-q", "ops/hooks/install-hooks");
  git(upstream, "commit", "-qm", "drop installer");
  const r = install();
  // Then the install fails and names the missing installer; it does not exit 0 with no guard.
  expect(r.code).toBe(1);
  expect(r.err).toContain("ops/hooks/install-hooks is missing or not executable");
  expect(existsSync(join(src, ".git", "hooks", "pre-push"))).toBe(false);
  expect(existsSync(join(home, ".dori/config.json"))).toBe(true);
});

import { afterEach, expect, test } from "bun:test";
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
/** A pre-push for `shell` whose first statement is the override if line, then `body`. */
const guardHook = (shell: string, body: string) =>
  `#!/bin/${shell}\nif [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ]; then\n${body}`;
const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync(["git", ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const foreignHook = (repo: string) => {
  // GIT_CONFIG_GLOBAL=/dev/null makes `git init <dir>` guess bare, and a bare repo keeps its hooks inside .git.
  const hooks = join(git(repo, "rev-parse", "--absolute-git-dir"), "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\necho foreign\n");
  return join(hooks, "pre-push");
};
const readHook = (repo: string) =>
  readFileSync(join(git(repo, "rev-parse", "--absolute-git-dir"), "hooks", "pre-push"), "utf8");
// Guarded means the shim is installed and it resolves this checkout's ops/hooks/pre-push at HEAD.
const guarded = (repo: string) => {
  const hook = join(git(repo, "rev-parse", "--absolute-git-dir"), "hooks", "pre-push");
  const r = Bun.spawnSync(["/bin/bash", hook, "--path-is-not-a-push"], { cwd: repo, env: gitEnv });
  return readHook(repo).includes("pre-push guard, shim") && r.stdout.toString().trim() === "ran guard";
};
const writeConfig = (home: string, liveRepo: string) => {
  mkdirSync(join(home, ".dori"), { recursive: true });
  writeFileSync(join(home, ".dori", "config.json"), `${JSON.stringify({ liveRepo })}\n`);
};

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
  for (const name of ["pre-push", "install-hooks", "pre-push-mirror"]) {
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
  // DORI_HOME from the developer's shell would otherwise point this install at their real config.
  const { DORI_HOME: _ambientHome, ...fixtureEnv } = process.env;
  const realBun = Bun.which("bun") ?? "/usr/local/bin/bun";
  writeFileSync(join(bin, "bun"), `#!/bin/sh\n[ "$1" = "-e" ] || exit 0\nshift\nexec '${realBun}' -e "$1"\n`);
  chmodSync(join(bin, "bun"), 0o755);
  const install = () => {
    const r = Bun.spawnSync(["bash", script], {
      env: {
        ...fixtureEnv,
        HOME: home,
        XDG_STATE_HOME: join(home, ".local/state"),
        XDG_CONFIG_HOME: join(home, ".config"),
        DORI_SRC: src,
        SKILLS_DIR: join(home, "skills"),
        PATH: `${bin}:${gitDir}:${dirname(realBun)}:/usr/bin:/bin`,
        DORI_NO_DORITERM: "1",
      },
    });
    return { code: r.exitCode, err: r.stderr.toString(), out: r.stdout.toString() };
  };
  return { upstream, src, home, install };
}

/** A directory that is a checkout carrying this repository's guard at HEAD, as liveRepo must be for its shim to resolve a body. */
const hookCheckout = (dir: string): void => {
  mkdirSync(join(dir, "ops/hooks"), { recursive: true });
  for (const name of ["pre-push", "install-hooks", "pre-push-mirror"])
    writeFileSync(join(dir, "ops/hooks", name), readFileSync(join(realHooks, name)), { mode: 0o755 });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "hooks");
};

/** A home whose config.json already names `liveRepo` as `live`, a checkout on this machine; the live checkout it makes. */
const withLive = (liveRepo: string) => {
  const fixture = setup();
  const live = join(fixture.home, "live");
  hookCheckout(live);
  writeConfig(fixture.home, liveRepo === "live" ? live : liveRepo);
  return { ...fixture, live };
};
const dropBody = (live: string) => {
  git(live, "rm", "-q", "--cached", "ops/hooks/pre-push");
  git(live, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "drop body");
  rmSync(join(live, "ops/hooks/pre-push"), { force: true }); // the shim reads the working tree, so the file goes too
};

test("install-hooks does not take the override test for ours without the exit that follows it", () => {
  // A foreign hook that only mentions the variable, in the if shape of the legacy guard but warning and carrying on:
  // replacing it would drop another tool's guard for the window it covers.
  const { src, install } = setup();
  const foreign = `#!/bin/sh\nif [ "\${DORI_ALLOW_PUSH_DURING_REVIEW:-}" = "1" ]; then\n  echo warning: the review guard is off\nfi\nexit 0\n`;
  const hook = join(git(src, "rev-parse", "--absolute-git-dir"), "hooks", "pre-push");
  writeFileSync(hook, foreign);
  const kept = readFileSync(hook, "utf8") === foreign;
  expect([install().code, kept]).toEqual([0, true]);
});

test("a fresh install carries the pre-push guard: the clone, and the liveRepo when config.json already names it", () => {
  // Given a home whose config.json already names the lanes' liveRepo; when install.sh runs, then the guard is in the
  // install clone and in liveRepo, where the lanes push from.
  const { src, live, install } = withLive("live");
  const r = install();
  expect([r.code, r.err.includes("pre-push guard was not installed")]).toEqual([0, false]);
  expect([guarded(src), guarded(live)]).toEqual([true, true]);
});

test("a liveRepo written as ~/... gets the guard too, the way the harness reads that spelling", () => {
  // Given config.json naming liveRepo as `~/live`, the spelling src/live-repo.ts expands to $HOME/live; when install.sh
  // runs, then the guard lands there, and install.sh does not claim it is not a checkout.
  const { src, live, install } = withLive("~/live");
  const r = install();
  expect([r.code, r.err.includes("is not a git checkout"), guarded(src), guarded(live)]).toEqual([
    0,
    false,
    true,
    true,
  ]);
});

test("a liveRepo with a space gets the guard, and is not read as two roots", () => {
  // Given config.json naming liveRepo under "My Projects"; when install.sh runs, then the unquoted expansion that
  // split it into two roots is gone: the one checkout is guarded and nothing says it is not a checkout.
  const { home, install } = setup();
  const live = join(home, "My Projects", "live");
  mkdirSync(join(home, "My Projects"), { recursive: true });
  hookCheckout(live);
  writeConfig(home, live);
  const r = install();
  expect([r.code, r.err.includes("is not a git checkout"), guarded(live)]).toEqual([0, false, true]);
});

test("a relative liveRepo is refused by name, not resolved against wherever install.sh was run", () => {
  // A relative liveRepo is named and left unguarded; the checkout is still guarded.
  const { home, src, install } = setup();
  writeConfig(home, "live");
  const r = install();
  expect([r.code, r.err.includes("liveRepo live is a relative path")]).toEqual([0, true]);
  const stray = join(home, "live", ".git/hooks/pre-push");
  expect([Boolean(readHook(src)), existsSync(stray)]).toEqual([true, false]);
});

test("install-hooks takes the if form for ours only with the exit that follows it", () => {
  // A foreign hook with the legacy if line but no exit 0 after it (here a warning that carries on) is not this guard:
  // replacing it would drop another tool's guard for the window it covers. The if form with the exit 0 is replaced.
  const installOver = (content: string): [number | null, string] => {
    const { src } = setup();
    const hooks = join(git(src, "rev-parse", "--absolute-git-dir"), "hooks");
    writeFileSync(join(hooks, "pre-push"), content);
    // The checkout's own copy, so the installer's default root is this fixture and not this repository.
    const r = Bun.spawnSync(["bash", join(src, "ops/hooks/install-hooks")], { cwd: src, env: gitEnv });
    return [r.exitCode, readFileSync(join(hooks, "pre-push"), "utf8")];
  };
  const foreign = guardHook("sh", "  echo warning: off\nfi\nexit 0\n");
  const legacy = guardHook("bash", "  exit 0\nfi\n");
  const [theirs, kept] = installOver(foreign);
  const [ours, now] = installOver(legacy);
  expect([theirs, kept, ours, now.includes("pre-push guard, shim")]).toEqual([1, foreign, 0, true]);
});

test("install-hooks replaces this repository's own guard, header and all", () => {
  // A clone of this repo already carries the guard; a re-install over it must not refuse its own file.
  const { src, live, install } = withLive("live");
  const hooks = join(git(src, "rev-parse", "--absolute-git-dir"), "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "pre-push"), readFileSync(join(realHooks, "pre-push")), { mode: 0o755 });
  expect([readHook(src).includes("# dori pre-push guard"), install().code]).toEqual([true, 0]);
  expect([guarded(src), guarded(live)]).toEqual([true, true]);
});

test("a foreign pre-push hook in liveRepo is not replaced, and the install still finishes with the clone's guard", () => {
  // Given a liveRepo whose own pre-push belongs to another tool; then it is left alone and named, the clone is guarded,
  // and no line claims this checkout was installed.
  const { src, live, install, home } = withLive("~/live");
  const foreign = foreignHook(live);
  writeConfig(home, live);
  const r = install();
  const reason = r.err.includes("exists and is not this guard") && r.err.includes(`NOT installed in: ${live}`);
  expect([r.code, r.out.includes("installed in"), reason]).toEqual([0, false, true]);
  expect([guarded(src), readFileSync(foreign, "utf8")]).toEqual([true, "#!/bin/sh\necho foreign\n"]);
});

test("a foreign hook on either checkout is reported per root, and the other one is still written", () => {
  // Given a foreign hook in the clone only; then that root is named, the hook is untouched, liveRepo is written, and no
  // line claims the guard is everywhere.
  const { src, live, install, home } = withLive("live");
  const theirs = foreignHook(src);
  writeConfig(home, live);
  const r = install();
  const named = r.err.includes(`The pre-push guard was not installed in ${src}`);
  const claims = [r.out.includes("installed in"), r.err.includes(`not installed in ${live}`)];
  expect([r.code, named, ...claims]).toEqual([0, true, false, false]);
  expect([readFileSync(theirs, "utf8"), guarded(live)]).toEqual(["#!/bin/sh\necho foreign\n", true]);
});

test("a liveRepo whose HEAD has no body is reported as not installed, the clone alone as guarded", () => {
  const { src, live, install } = withLive("live");
  dropBody(live);
  const r = install();
  // The clone is the only root "installed" may name: a line naming both would read as a guarded liveRepo.
  const summary = r.out + r.err;
  const guardedLine =
    summary.includes(`Installed in: ${src}`) && summary.includes(`NOT installed (no body at HEAD) in: ${live}`);
  expect([r.code, guarded(src), guarded(live), guardedLine]).toEqual([0, true, false, true]);
  expect(summary).toContain(`Pre-push guard: NOT installed in ${live}: its working tree has no ops/hooks/pre-push`);
});

test("an install whose guard cannot be installed fails instead of reporting success", () => {
  // Given an upstream that ships pre-push without its installer (a lost exec bit or a renamed script).
  const { upstream, home, src, install } = setup();
  git(upstream, "rm", "-q", "ops/hooks/install-hooks");
  git(upstream, "commit", "-qm", "drop installer");
  const r = install();
  // Then the install fails, says the checkout is older than the guard, and leaves no guard claimed.
  const why = r.err.includes("is missing or not executable") && r.err.includes("does not ship");
  expect([r.code, why]).toEqual([1, true]);
  const [shim, config] = [join(src, ".git/hooks/pre-push"), join(home, ".dori/config.json")];
  expect([existsSync(shim), existsSync(config)]).toEqual([false, true]);
});

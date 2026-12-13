import { afterEach, expect, test } from "bun:test";
import { BOOLEAN_FLAGS } from "../src/cli-args.ts";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// A review behind a boolean flag is still blocked when bun is off the hook's PATH. The harness is the shape of
// test/hooks-prepush.test.ts, which the 250-line cap pushed these cases out of; the assertions are the hook's behaviour.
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

/** A bin dir whose `ps` prints `line` and exits 0. */
function psStub(line: string): string {
  const bin = binDir("dori-prepush-");
  writeFileSync(join(dirname(bin), "ps.txt"), `${line}\n`);
  return put(bin, "ps", `#!/bin/sh\ncat '${join(dirname(bin), "ps.txt")}'\n`);
}

/** A bin dir whose `bun` answers the hook's one -e call from `list`; empty stands for a bun that cannot import. */
function fakeBun(list = [...BOOLEAN_FLAGS].join(" ")): string {
  return put(
    binDir("dori-bun-"),
    "bun",
    `#!/bin/sh\n[ "$1" = "-e" ] || exit 1\n${list ? `echo '${list}'` : "exit 1"}\n`,
  );
}

const anchor = (t: string) => ` 4242  00:03  bun ./bin/dori.js ${t} o/dori-superagent#20`;
const git = (cwd: string, ...argv: string[]): string => {
  const r = Bun.spawnSync([realGit, ...argv], { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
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
const checkout = (): string => {
  const repo = join(mkdtempSync(join(tmpdir(), "dori-hooks-")), "repo");
  roots.push(dirname(repo));
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  return repo;
};
const run = (path: string) =>
  Bun.spawnSync(["/bin/bash", hookCopy()], {
    env: { ...gitEnv, PATH: path },
    cwd: checkout(),
    stdin: "inherit",
  });
const bareRun = (line: string) => run(`${psStub(line)}:${fakeBun("")}:${shell}`).exitCode;

// Git hands a hook PATH=/usr/bin:/bin, where bun (usually ~/.bun/bin) is not, so the list read from src/cli-args.ts is
// empty, and an empty list is no shorter: every flag then takes a value and `--force review o/r#1` passes. The hook says
// so and reads its own copy; the empty stub ps reports nothing reviewing. Only --help ends at the usage.
// `run` is a spawnSync, so these runs are serial at about half a second each: the flag cases come in threes, because nine
// in one test sat at the 5s default and a loaded machine pushed it over (2026-12-13). The copy check runs once, not per part.
test("without bun's list the hook says its list is built in, and its copy is the CLI's", () => {
  expect(run(`${fakeBun("")}:${shell}`).stderr.toString()).toContain("built-in copy of the CLI boolean flags");
  // The built-in copy is what the flag cases run, so a flag added to src/cli-args.ts and not to it would pass there.
  const flags = [...BOOLEAN_FLAGS];
  const copy = /built-in copy[^\n]*\n\s*booleans="([^"]*)"/.exec(readFileSync(hook, "utf8"))?.[1];
  expect(copy === undefined ? "no built-in copy" : copy.split(" ")).toEqual(flags);
});
// Three flags per test keeps each run well inside the 5s default, and the parts are derived from the list itself: a
// tenth flag joins the last part instead of being checked by nothing, which a fixed nine would let through unchallenged.
const PARTS = 3;
const flagParts = (flags: readonly string[]): readonly (readonly string[])[] => {
  const chunk = Math.ceil(flags.length / PARTS);
  return Array.from({ length: Math.ceil(flags.length / chunk) }, (_, i) => flags.slice(i * chunk, (i + 1) * chunk));
};
const parts = flagParts([...BOOLEAN_FLAGS]);
// Every flag gets its own run: the parts are only a budget, and a hardcoded split would leave a tenth flag to no test.
const covered = (chunks: readonly (readonly string[])[]) => chunks.flat();
test("the flag parts cover every boolean flag once, including one the CLI gains later", () => {
  expect([...covered(parts)].sort()).toEqual([...BOOLEAN_FLAGS].sort());
  const grown = [...BOOLEAN_FLAGS, "freshly-added"];
  expect(covered(flagParts(grown))).toEqual(grown);
});
for (const [part, flags] of parts.entries())
  test(`without bun's list, a review behind a boolean flag is still blocked (part ${part + 1} of ${parts.length})`, () => {
    expect(flags.map((f) => [f, bareRun(anchor(`--${f} review`))])).toEqual(
      flags.map((f) => [f, f === "help" ? 0 : 1]),
    );
  });
afterEach(afterEachDir);

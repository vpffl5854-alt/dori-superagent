import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BARE_ROOT,
  PATCHED,
  ROOTED_MARK,
  RUNTIME_FN,
  SPAWN,
  patchCopy,
  patchSource,
  runRuntimeFn,
} from "../scripts/patches/omo-format-cwd.mjs";

const HOME = process.env["HOME"] ?? "";
const OMO_JS = join(HOME, ".omo/binary-runtime");
const BIOME = join(import.meta.dir, "../node_modules/.bin/biome");
const OUTSIDE = join(tmpdir(), "omo-format-outside");

function repoTree() {
  const root = mkdtempSync(join(tmpdir(), "omo-format-cwd-") + "-");
  const repo = join(root, "repo");
  const worktree = join(root, "repo-wt");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(worktree, "src"), { recursive: true });
  writeFileSync(join(worktree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "lane")}\n`);
  writeFileSync(join(repo, "src", "a.ts"), "");
  writeFileSync(join(worktree, "src", "b.ts"), "");
  return { root, repo, worktree };
}

function outsideRoot() {
  return join(tmpdir(), "omo-format-outside-root");
}

describe("omo formatOnMutation cwd (PR #102 후속)", () => {
  test("spawn 할 때 cwd 를 들여쓰기 플래그로 덮지 않는다", () => {
    expect(PATCHED).not.toContain("--indent");
    expect(PATCHED).not.toContain("--write");
    expect(PATCHED).toContain('stdio:"ignore"');
  });

  test("cwd 가 이미 파일의 레포 루트면 그대로 둔다", () => {
    const { repo } = repoTree();
    expect(runRuntimeFn(join(repo, "src", "a.ts"), repo)).toBe(repo);
  });

  test("레포 안 파일이라도 cwd 레포지토리 밖이면 그 파일 레포 루트로 옮긴다", () => {
    const { root, worktree } = repoTree();
    const other = join(root, "other");
    mkdirSync(other, { recursive: true });
    expect(runRuntimeFn(join(worktree, "src", "b.ts"), other)).toBe(worktree);
  });

  test("cwd 레포가 다르면 파일의 레포 루트로 옮긴다", () => {
    const { root, repo, worktree } = repoTree();
    const ownRepo = join(root, "own");
    mkdirSync(join(ownRepo, ".git"), { recursive: true });
    mkdirSync(join(ownRepo, "src"), { recursive: true });
    writeFileSync(join(ownRepo, "src", "c.ts"), "");
    expect(runRuntimeFn(join(ownRepo, "src", "c.ts"), ownRepo)).toBe(ownRepo);
    expect(runRuntimeFn(join(repo, "src", "a.ts"), worktree)).toBe(repo);
  });

  test("레포 밖 파일은 상위 .git 이 없는 한 설정 없는 임시 루트로 격리한다", () => {
    const { root } = repoTree();
    const loose = join(root, "loose.ts");
    writeFileSync(loose, "");
    expect(runRuntimeFn(loose, OUTSIDE)).toBe(BARE_ROOT);
    expect(existsSync(join(BARE_ROOT, "sub"))).toBe(true);
  });

  test("상위 레포에 든 파일은 상위 레포 루트를 쓴다", () => {
    const { root } = repoTree();
    const outer = join(root, "outer");
    const inner = join(outer, "pkg");
    mkdirSync(join(outer, ".git"), { recursive: true });
    mkdirSync(join(inner, "src"), { recursive: true });
    writeFileSync(join(inner, "src", "d.ts"), "");
    expect(runRuntimeFn(join(inner, "src", "d.ts"), OUTSIDE)).toBe(outer);
    expect(runRuntimeFn(join(inner, "src", "d.ts"), inner)).toBe(inner);
  });

  test("없는 파일은 cwd 를 바꾸지 않는다", () => {
    const { root } = repoTree();
    const missing = join(root, "missing.ts");
    expect(runRuntimeFn(missing, OUTSIDE)).toBe(OUTSIDE);
    expect(runRuntimeFn(missing, root)).toBe(root);
  });

  for (const [style, width, indent] of [
    ["tab", 4, "\t"],
    ["space", 4, "    "],
    ["space", 2, "  "],
  ] as const) {
    test(`${style}/${width} 레포는 설정 들여쓰기를 유지한다`, () => {
      const { root } = repoTree();
      const repo = join(root, `repo-${style}${width}`);
      mkdirSync(join(repo, ".git"), { recursive: true });
      writeFileSync(
        join(repo, "biome.json"),
        JSON.stringify({
          formatter: { enabled: true, indentStyle: style, indentWidth: width },
          linter: { enabled: false },
        }),
      );
      if (!existsSync(BIOME)) return;
      const file = join(repo, "sample.ts");
      writeFileSync(file, "export const o = {\n  a: 1,\n  b: [1, 2],\n};\n");
      const cwd = runRuntimeFn(file, OUTSIDE);
      expect(cwd).toBe(repo);
      const run = Bun.spawnSync([BIOME, "format", "--write", file], { cwd });
      expect(run.exitCode).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(`export const o = {\n${indent}a: 1,\n${indent}b: [1, 2],\n};\n`);
    });
  }

  test("레포 밖 파일은 상위 레포의 탭 설정을 받지 않는다", () => {
    if (!existsSync(BIOME)) return;
    const { root, repo } = repoTree();
    writeFileSync(
      join(repo, "biome.json"),
      JSON.stringify({ formatter: { enabled: true, indentStyle: "tab" }, linter: { enabled: false } }),
    );
    const loose = join(root, "loose.ts");
    writeFileSync(loose, "export const o = {\n  a: 1,\n};\n");
    const cwd = runRuntimeFn(loose, repo);
    expect(cwd).toBe(BARE_ROOT);
    const iso = mkdtempSync(join(tmpdir(), "omo-format-bare-") + "-");
    mkdirSync(join(iso, "sub"), { recursive: true });
    const run = Bun.spawnSync([BIOME, "format", "--write", loose], { cwd: iso });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString() + run.stderr.toString()).not.toContain("root of the project");
  });

  test("런타임 함수 본문은 require 만으로 동작한다", () => {
    const { repo, root } = repoTree();
    const probe = join(root, "probe.cjs");
    const loose = join(outsideRoot(), "probe-loose.cjs");
    mkdirSync(join(outsideRoot(), "sub"), { recursive: true });
    writeFileSync(loose, "");
    writeFileSync(
      probe,
      `const fn = ${RUNTIME_FN};\nconsole.log(JSON.stringify([fn(${JSON.stringify(join(repo, "src", "a.ts"))}, ${JSON.stringify(root)}), fn(${JSON.stringify(loose)}, ${JSON.stringify(outsideRoot())})]));\n`,
    );
    const run = Bun.spawnSync([process.execPath, probe], { cwd: "/" });
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual([repo, BARE_ROOT]);
  });

  test("spawn 지점이 있으면 고치고, 이미 고친 본은 그대로", () => {
    const source = `let a=1;XX(d.command,d.args,{cwd:n,stdio:"ignore",shell:d.shell,windowsHide:!0});`;
    const { source: out, changed } = patchSource(source);
    expect(changed).toBe(true);
    expect(out).toContain(ROOTED_MARK);
    expect(out).not.toContain("--indent");
    const again = patchSource(out);
    expect(again.changed).toBe(false);
    expect(again.source).toBe(out);
  });

  test("spawn 지점이 없는 본은 고치지 않고 거부한다", () => {
    expect(() => patchSource("let a=1;")).toThrow("spawn site not found");
  });

  test("고친 사본은 문법이 맞고 원문은 그대로 둔다", () => {
    const dir = mkdtempSync(join(tmpdir(), "omo-format-copy-"));
    const fake = join(dir, "fake.js");
    const original = `export function f(e,n){let d=f0([a,"format","--write",e]);return ${SPAWN}}`;
    writeFileSync(fake, original);
    const res = patchCopy(fake, dir);
    expect(res.changed).toBe(true);
    expect(res.path.startsWith(dir)).toBe(true);
    expect(readFileSync(fake, "utf8")).toBe(original);
    const check = Bun.spawnSync(["bun", "build", "--no-bundle", res.path, "--outdir", join(dir, "dist")], { cwd: dir });
    expect(check.exitCode).toBe(0);
  });

  test("설치된 omo.js 원문에 적용해도 문법이 깨지지 않는다", () => {
    const versions = existsSync(OMO_JS) ? readdirSync(OMO_JS).sort() : [];
    if (versions.length === 0) return;
    const file = join(OMO_JS, versions.at(-1) ?? "", "plugin/extensions/omo.js");
    if (!existsSync(file)) return;
    const { source, changed } = patchSource(readFileSync(file, "utf8"));
    expect(changed).toBe(true);
    expect(source).toContain(ROOTED_MARK);
    const dir = mkdtempSync(join(tmpdir(), "omo-format-real-"));
    const out = join(dir, "omo.js");
    writeFileSync(out, source);
    const check = Bun.spawnSync(["bun", "build", "--no-bundle", out, "--outdir", join(dir, "dist")], { cwd: dir });
    expect(check.exitCode).toBe(0);
  });
});

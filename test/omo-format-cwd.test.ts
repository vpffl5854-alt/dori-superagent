import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BARE_ROOT,
  ROOTED_MARK,
  RUNTIME_FN,
  SPAWN_SHAPE,
  locateArgs,
  patchCopy,
  patchSource,
  runRuntimeFn,
} from "../scripts/patches/omo-format-cwd.mjs";

const HOME = process.env["HOME"] ?? "";
const OMO_RUNTIME = join(HOME, ".omo/binary-runtime");
const BIOME = join(import.meta.dir, "../node_modules/.bin/biome");
const OUTSIDE = join(tmpdir(), "omo-format-outside");

function repoTree() {
  const root = mkdtempSync(`${join(tmpdir(), "omo-format-cwd")}-`);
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

function synthetic(helper = "XX", file = "e", cwd = "n") {
  return `${helper}(d.command,d.args,{cwd:${cwd},stdio:"ignore",shell:d.shell,windowsHide:!0});function w1(${file},t,${cwd}){return 1}`;
}

function installedBuilds() {
  if (!existsSync(OMO_RUNTIME)) return [];
  return readdirSync(OMO_RUNTIME)
    .sort()
    .map((v) => ({ version: v, file: join(OMO_RUNTIME, v, "plugin/extensions/omo.js") }))
    .filter((b) => existsSync(b.file));
}

describe("omo formatOnMutation cwd (PR #102 후속)", () => {
  test("spawn 호출을 이름이 아니라 모양으로 찾는다", () => {
    for (const helper of ["XX", "BX", "z9"]) {
      const match = [...synthetic(helper).matchAll(new RegExp(SPAWN_SHAPE, "g"))];
      expect(match.length).toBe(1);
      expect(match[0]?.[0].startsWith(`${helper}(`)).toBe(true);
    }
  });

  test("패치한 문자열에 들여쓰기 플래그를 넣지 않는다", () => {
    const { source } = patchSource(synthetic());
    expect(source).not.toContain("--indent");
    expect(source).not.toContain("--write");
    expect(source).toContain(ROOTED_MARK);
  });

  test("cwd 가 이미 파일의 레포 루트면 그대로 둔다", () => {
    const { repo } = repoTree();
    expect(runRuntimeFn(join(repo, "src", "a.ts"), repo)).toBe(repo);
  });

  test("cwd 레포 밖 파일은 그 파일의 레포 루트로 옮긴다", () => {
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

  test(".git 이 파일인 워크트리도 레포 루트로 본다", () => {
    const { worktree } = repoTree();
    expect(runRuntimeFn(join(worktree, "src", "b.ts"), OUTSIDE)).toBe(worktree);
  });

  test("레포 밖 파일은 .git·biome 설정이 없는 임시 루트로 격리한다", () => {
    const { root } = repoTree();
    const loose = join(root, "loose.ts");
    writeFileSync(loose, "");
    expect(runRuntimeFn(loose, OUTSIDE)).toBe(BARE_ROOT);
    expect(existsSync(join(BARE_ROOT, "sub"))).toBe(true);
    expect(existsSync(join(BARE_ROOT, ".git"))).toBe(false);
    for (let cur = BARE_ROOT; cur !== dirname(cur); cur = dirname(cur)) {
      expect(existsSync(join(cur, ".git"))).toBe(false);
      expect(existsSync(join(cur, "biome.json"))).toBe(false);
      expect(existsSync(join(cur, "biome.jsonc"))).toBe(false);
    }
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
    test.skipIf(!existsSync(BIOME))(`${style}/${width} 레포는 설정 들여쓰기를 유지한다`, () => {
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
      const file = join(repo, "sample.ts");
      writeFileSync(file, "export const o = {\n  a: 1,\n  b: [1, 2],\n};\n");
      const cwd = runRuntimeFn(file, OUTSIDE);
      expect(cwd).toBe(repo);
      const run = Bun.spawnSync([BIOME, "format", "--write", file], { cwd });
      expect(run.exitCode).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(`export const o = {\n${indent}a: 1,\n${indent}b: [1, 2],\n};\n`);
    });
  }

  test.skipIf(!existsSync(BIOME))("레포 밖 파일은 상위 레포 설정을 받지 않는다", () => {
    const { root, repo } = repoTree();
    writeFileSync(
      join(repo, "biome.json"),
      JSON.stringify({ formatter: { enabled: true, indentStyle: "tab" }, linter: { enabled: false } }),
    );
    const loose = join(root, "loose.ts");
    writeFileSync(loose, "export const o = {\n  a: 1,\n};\n");
    const cwd = runRuntimeFn(loose, repo);
    expect(cwd).toBe(BARE_ROOT);
    const run = Bun.spawnSync([BIOME, "format", "--write", loose], { cwd });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString() + run.stderr.toString()).not.toContain("root of the project");
  });

  test("런타임 함수 본문은 require 만으로 동작한다", () => {
    const { repo, root } = repoTree();
    const probe = join(root, "probe.cjs");
    writeFileSync(
      probe,
      `const fn = ${RUNTIME_FN};\nconsole.log(JSON.stringify([fn(${JSON.stringify(join(repo, "src", "a.ts"))}, ${JSON.stringify(root)}), fn(${JSON.stringify(probe)}, ${JSON.stringify(OUTSIDE)})]));\n`,
    );
    const run = Bun.spawnSync([process.execPath, probe], { cwd: "/" });
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual([repo, BARE_ROOT]);
  });

  test("패치한 spawn 을 스텁으로 호출하면 cwd 가 실제로 넘어간다", () => {
    const { root, repo, worktree } = repoTree();
    const { source, changed, site } = patchSource(synthetic("z9", "fileArg", "cwdArg"));
    expect(changed).toBe(true);
    expect(site).toEqual({ call: "z9", helper: "d", file: "fileArg", cwd: "cwdArg", function: "w1" });
    const after = source.slice(source.indexOf("z9("));
    const call = after.slice(0, after.indexOf("windowsHide:!0})") + "windowsHide:!0})".length);
    const harness = [
      "const seen = [];",
      "const d = { command: 'biome', args: ['format','--write'], shell: false };",
      "const z9 = (command, args, opts) => { seen.push(opts.cwd); return 1; };",
      `const run = (fileArg, cwdArg) => { ${call} };`,
      `run(${JSON.stringify(join(worktree, "src", "b.ts"))}, ${JSON.stringify(OUTSIDE)});`,
      `run(${JSON.stringify(join(repo, "src", "a.ts"))}, ${JSON.stringify(root)});`,
      "console.log(JSON.stringify(seen));",
    ].join("\n");
    const probe = join(root, "harness.cjs");
    writeFileSync(probe, harness);
    const run = Bun.spawnSync([process.execPath, probe], { cwd: "/" });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual([worktree, repo]);
  });

  test("패치 식별자는 매치·함수 인자에서 온다", () => {
    const { source, site } = patchSource(synthetic("BX", "f9", "c7"));
    expect(source).toContain("(f9,c7)");
    expect(site).toMatchObject({ call: "BX", file: "f9", cwd: "c7", function: "w1" });
    expect(locateArgs(synthetic("BX", "e", "c7"), 10_000)?.cwd).toBe("c7");
  });

  test("감싼 함수를 못 찾으면 패치를 거부한다", () => {
    const bad = `XX(d.command,d.args,{cwd:n,stdio:"ignore",shell:d.shell,windowsHide:!0});let a=1;`;
    expect(() => patchSource(bad)).toThrow("no enclosing function");
  });

  test("spawn 지점이 없으면 throw 한다", () => {
    expect(() => patchSource("let a=1;")).toThrow("spawn site not found");
  });

  test("이미 패치된 사본은 changed:false 로 표시된다", () => {
    const { source } = patchSource(synthetic());
    const again = patchSource(source);
    expect(again.changed).toBe(false);
    expect(again.site).toBeNull();
  });

  test("patchCopy 는 changed·site 를 돌려주고 원문은 그대로 둔다", () => {
    const dir = mkdtempSync(join(tmpdir(), "omo-format-copy-"));
    const fake = join(dir, "fake.js");
    writeFileSync(fake, synthetic());
    const res = patchCopy(fake, dir);
    expect(res.changed).toBe(true);
    expect(res.site?.call).toBe("XX");
    expect(res.path).toBe(join(dir, "omo.js"));
    expect(readFileSync(fake, "utf8")).toBe(synthetic());
    const check = Bun.spawnSync(["bun", "build", "--no-bundle", res.path, "--outdir", join(dir, "dist")], { cwd: dir });
    expect(check.exitCode).toBe(0);
  });

  test("설치된 빌드마다 패치 지점을 찾고 문법이 맞는다", () => {
    const builds = installedBuilds();
    if (builds.length === 0) return;
    const covered: string[] = [];
    for (const build of builds) {
      const dir = mkdtempSync(join(tmpdir(), "omo-format-build-"));
      const fake = join(dir, "omo.js");
      writeFileSync(fake, readFileSync(build.file, "utf8"));
      const res = patchCopy(fake, dir);
      expect(res.changed).toBe(true);
      expect(readFileSync(res.path, "utf8")).toContain(ROOTED_MARK);
      const check = Bun.spawnSync(["bun", "build", "--no-bundle", res.path, "--outdir", join(dir, "dist")], {
        cwd: dir,
      });
      expect(check.exitCode).toBe(0);
      covered.push(build.version);
    }
    console.log(`covered omo builds: ${covered.join(", ")}`);
  });
});

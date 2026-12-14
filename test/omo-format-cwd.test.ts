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
const noBiome = !existsSync(BIOME);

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
    .map((version) => ({ version, file: join(OMO_RUNTIME, version, "plugin/extensions/omo.js") }))
    .filter((build) => existsSync(build.file));
}

function runProbe(dir: string, name: string, lines: string[]) {
  const probe = join(dir, name);
  writeFileSync(probe, lines.join("\n"));
  return Bun.spawnSync([process.execPath, probe], { cwd: "/" });
}

describe("omo formatOnMutation cwd (PR #102 후속)", () => {
  test("spawn 호출을 이름이 아니라 모양으로 찾는다", () => {
    for (const helper of ["XX", "BX", "z9"]) {
      const match = [...synthetic(helper).matchAll(new RegExp(SPAWN_SHAPE, "g"))];
      expect(match.length).toBe(1);
      expect(match[0]?.[0].startsWith(`${helper}(`)).toBe(true);
    }
  });

  test("패치한 문자열과 빌드 결과에 들여쓰기 플래그를 넣지 않는다", () => {
    const { source } = patchSource(synthetic());
    expect(source).not.toContain("--indent");
    expect(source).not.toContain("--write");
    expect(source).toContain(ROOTED_MARK);
  });

  test("cwd 레포가 다르면 파일의 레포 루트로 옮긴다", () => {
    const { root, repo, worktree } = repoTree();
    const ownRepo = join(root, "own");
    mkdirSync(join(ownRepo, ".git"), { recursive: true });
    mkdirSync(join(ownRepo, "src"), { recursive: true });
    writeFileSync(join(ownRepo, "src", "c.ts"), "");
    expect(runRuntimeFn(join(repo, "src", "a.ts"), repo)).toBe(repo);
    expect(runRuntimeFn(join(ownRepo, "src", "c.ts"), ownRepo)).toBe(ownRepo);
    expect(runRuntimeFn(join(repo, "src", "a.ts"), worktree)).toBe(repo);
  });

  test(".git 파일 워크트리·상위 레포·없는 파일 판정", () => {
    const { root } = repoTree();
    const outer = join(root, "outer");
    const inner = join(outer, "pkg");
    mkdirSync(join(outer, ".git"), { recursive: true });
    mkdirSync(join(inner, "src"), { recursive: true });
    writeFileSync(join(inner, "src", "d.ts"), "");
    const missing = join(root, "missing.ts");
    const { worktree } = repoTree();
    expect(runRuntimeFn(join(worktree, "src", "b.ts"), OUTSIDE)).toBe(worktree);
    expect(runRuntimeFn(join(inner, "src", "d.ts"), OUTSIDE)).toBe(outer);
    expect(runRuntimeFn(missing, OUTSIDE)).toBe(OUTSIDE);
  });

  test("레포 밖 파일은 .git·biome 설정이 없는 임시 루트로 격리한다", () => {
    const { root } = repoTree();
    const loose = join(root, "loose.ts");
    writeFileSync(loose, "");
    expect(runRuntimeFn(loose, OUTSIDE)).toBe(BARE_ROOT);
    for (let cur = BARE_ROOT; cur !== dirname(cur); cur = dirname(cur)) {
      for (const marker of [".git", "biome.json", "biome.jsonc"]) expect(existsSync(join(cur, marker))).toBe(false);
    }
  });

  test("런타임 함수는 require 만으로 동작한다", () => {
    const { repo, root } = repoTree();
    const run = runProbe(root, "probe.cjs", [
      `const fn = ${RUNTIME_FN};`,
      `console.log(JSON.stringify([fn(${JSON.stringify(join(repo, "src", "a.ts"))}, ${JSON.stringify(root)}), fn(${JSON.stringify(join(root, "probe.cjs"))}, ${JSON.stringify(OUTSIDE)})]));`,
    ]);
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
    const run = runProbe(root, "harness.cjs", [
      "const seen = [];",
      "const d = { command: 'biome', args: ['format','--write'], shell: false };",
      "const z9 = (command, args, opts) => { seen.push(opts.cwd); return 1; };",
      `const run = (fileArg, cwdArg) => { ${call} };`,
      `run(${JSON.stringify(join(worktree, "src", "b.ts"))}, ${JSON.stringify(OUTSIDE)});`,
      `run(${JSON.stringify(join(repo, "src", "a.ts"))}, ${JSON.stringify(root)});`,
      "console.log(JSON.stringify(seen));",
    ]);
    expect(run.stderr.toString()).toBe("");
    expect(JSON.parse(run.stdout.toString())).toEqual([worktree, repo]);
  });

  test("식별자는 매치·함수 인자에서 오고, 못 찾으면 거부한다", () => {
    const { source, site } = patchSource(synthetic("BX", "f9", "c7"));
    expect(source).toContain("(f9,c7)");
    expect(site).toMatchObject({ call: "BX", file: "f9", cwd: "c7", function: "w1" });
    expect(locateArgs(synthetic("BX", "e", "c7"), 10_000)?.cwd).toBe("c7");
    expect(() => patchSource(`${synthetic().split(";")[0]};let a=1;`)).toThrow("no enclosing function");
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
  });

  for (const [style, width, indent] of [
    ["tab", 4, "\t"],
    ["space", 4, "    "],
    ["space", 2, "  "],
  ] as const) {
    test.skipIf(noBiome)(`${style}/${width} 레포는 들여쓰기를 유지하고, 레포 밖 파일은 그 설정을 받지 않는다`, () => {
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
      const loose = join(root, "loose.ts");
      writeFileSync(file, "export const o = {\n  a: 1,\n  b: [1, 2],\n};\n");
      writeFileSync(loose, "export const o = {\n  a: 1,\n};\n");
      const cwd = runRuntimeFn(file, OUTSIDE);
      expect(cwd).toBe(repo);
      const run = Bun.spawnSync([BIOME, "format", "--write", file], { cwd });
      expect(run.exitCode).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(`export const o = {\n${indent}a: 1,\n${indent}b: [1, 2],\n};\n`);
      const outside = Bun.spawnSync([BIOME, "format", "--write", loose], { cwd: runRuntimeFn(loose, repo) });
      expect(outside.exitCode).toBe(0);
      expect(outside.stdout.toString() + outside.stderr.toString()).not.toContain("root of the project");
    });
  }

  test("설치된 빌드마다 패치·문법 확인 (이 기기 설치본 전수)", () => {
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

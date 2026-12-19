#!/usr/bin/env bun
// omo lsp post-edit 포매터의 cwd 수정안을 설치된 omo.js 사본에 적용한다. 본체는 건드리지 않는다.
// omo.js A1() 은 biome 을 cwd = 세션 cwd 로 spawn 하고, biome 은 파일이 아니라 cwd 에서 설정을 찾는다.
// 그래서 파일이 cwd 루트 밖이면 기본값(탭)으로 포맷된다. 들여쓰기 플래그 대신 cwd 를 파일의 레포 루트로 옮기고,
// .git 이 없는 레포 밖 파일은 설정 없는 임시 루트로 따로 격리한다.
import * as fsMod from "node:fs";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import * as osMod from "node:os";
import * as pathMod from "node:path";
import { join } from "node:path";

// 빌드마다 minifier 가 붙이는 이름이 다르므로(5.1.106·5.1.107 은 BX, 5.1.110 은 XX) 이름을 박지 않고 모양으로 찾는다.
export const SPAWN_SHAPE =
  '(?<call>\\w+)\\((?<h>\\w+)\\.command,\\k<h>\\.args,\\{cwd:(?<cwd>[^,]+),stdio:"ignore",shell:(?<h2>\\w+)\\.shell,windowsHide:!0}?\\)';
export const SPAWN_RE = new RegExp(SPAWN_SHAPE, "g");
export const ROOTED_MARK = "omo-bare";
export const BARE_ROOT = join(osMod.tmpdir(), "omo-bare");
const HEADER_AFTER_FUNCTION = /function\s*([A-Za-z_$][\w$]*)\(([^)]*)\)\{|([A-Za-z_$][\w$]*)\(([^()]*)\)\{/;

// spawn 호출 앞쪽에서 마지막 함수 헤더(`function w1(e,t,n){` 또는 미니파이된 `A1(e,t,n){`)를 찾아 인자 이름을 읽는다.
// 첫 인자가 파일, 세 번째가 cwd 다.
export function locateArgs(source, index) {
  const body = source.slice(0, index);
  const fnAt = body.lastIndexOf("function");
  let head = null;
  if (fnAt >= 0) head = source.slice(fnAt, fnAt + 400).match(HEADER_AFTER_FUNCTION);
  if (head?.[1]) return { helper: head[1], file: head[2].split(",")[0].trim(), recipe: "", cwd: paramAt(head[2], 2) };
  const braceAt = body.lastIndexOf("){");
  if (braceAt < 2) return null;
  const tail = body.slice(Math.max(0, braceAt - 200), braceAt + 2);
  const nested = /(?:^|[^.\w$])([A-Za-z_$][\w$]*)\(([^()]*)\)\{$/.exec(tail);
  if (!nested) return null;
  return { helper: nested[1], file: paramAt(nested[2], 0), recipe: "", cwd: paramAt(nested[2], 2) };
}

function paramAt(params, position) {
  const list = params.split(",").map((value) => value.trim());
  return list[position] ?? "";
}

export const RUNTIME_BODY = `const Q0 = require("node:path").resolve, dirname = require("node:path").dirname, join = require("node:path").join, existsSync = require("node:fs").existsSync;
const o = Q0(t), i = Q0(n || process.cwd());
const rootOf = (x) => { let cur = x; while (cur) { if (existsSync(join(cur, ".git"))) return cur; const up = dirname(cur); if (up === cur) return undefined; cur = up; } };
const c = rootOf(i);
if (c && (o === c || o.startsWith(c + "/"))) return n;
const fileRoot = rootOf(o);
if (fileRoot) return fileRoot;
if (!existsSync(o)) return n;
const bare = join(require("node:os").tmpdir(), "omo-bare");
require("node:fs").mkdirSync(join(bare, "sub"), { recursive: true });
return bare;`;
export const RUNTIME_FN = `function(t, n) { try { "use strict"; ${RUNTIME_BODY} } catch (a) { return n } }`;

// 호출 이름·헬퍼는 매치에서, 파일·cwd 식별자는 locateArgs 에서 그대로 가져온다.
export function buildPatched(site) {
  return `${site.call}(${site.helper}.command,${site.helper}.args,{cwd:${RUNTIME_FN}(${site.file},${site.cwd}),stdio:"ignore",shell:${site.helper}.shell,windowsHide:!0})`;
}

function fakeRequire(id) {
  if (id === "node:path") return pathMod;
  if (id === "node:fs") return fsMod;
  if (id === "node:os") return osMod;
  throw new Error(`unexpected require: ${id}`);
}

export function runRuntimeFn(file, cwd) {
  // The body is this module's own `RUNTIME_FN` text and nothing else, with a fake `require` as its only way in.
  const fn = new Function("require", `return (${RUNTIME_FN})`)(fakeRequire); // oxlint-disable-line typescript/no-implied-eval
  return fn(file, cwd);
}

// changed: false 는 "이미 패치된 사본"이라는 뜻뿐이다. 패치 지점을 못 찾거나 식별자 검증에 실패하면 throw 한다.
export function patchSource(source) {
  if (typeof source !== "string") throw new TypeError("source must be a string");
  if (source.includes(ROOTED_MARK)) return { source, changed: false, site: null };
  const spawns = [...source.matchAll(SPAWN_RE)];
  if (spawns.length === 0) throw new Error("spawn site not found in omo.js");
  if (spawns.length > 1) throw new Error("spawn site is ambiguous");
  const spawn = spawns[0];
  const groups = spawn.groups ?? {};
  const at = spawn.index ?? 0;
  const header = locateArgs(source, Math.max(at + 1, source.length + 1));
  if (!header) throw new Error("spawn site has no enclosing function");
  const site = {
    call: spawn[0].split("(")[0],
    helper: groups.h,
    file: header.file,
    cwd: groups.cwd,
    function: header.helper,
  };
  const patched = buildPatched(site);
  return { source: source.slice(0, at) + patched + source.slice(at + spawn[0].length), changed: true, site };
}

// changed: true = 새로 패치함, changed: false = source 안에 이미 패치가 있어 그대로 복사함. 그 밖은 throw 한다.
export function patchCopy(omoJs, outDir) {
  const source = readFileSync(omoJs, "utf8");
  const { source: patched, changed, site } = patchSource(source);
  const path = join(outDir ?? mkdtempSync(join(osMod.tmpdir(), "omo-format-patch-")), "omo.js");
  writeFileSync(path, patched);
  return { path, changed, site };
}

export const patchPath = (outDir) => join(outDir, "omo.js");

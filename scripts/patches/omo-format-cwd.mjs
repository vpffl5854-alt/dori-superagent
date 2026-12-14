#!/usr/bin/env bun
// omo lsp post-edit 포매터의 cwd 수정안을 설치된 omo.js 사본에 적용한다. 본체는 건드리지 않는다.
// omo.js A1() 은 biome 을 cwd = 세션 cwd 로 spawn 하고, biome 은 파일이 아니라 cwd 에서 설정을 찾는다.
// 그래서 파일이 cwd 루트 밖이면 기본값(탭)으로 포맷된다. 들여쓰기 플래그 대신 cwd 를 파일의 레포 루트로 옮기고,
// .git 이 없는 레포 밖 파일은 설정 없는 임시 루트로 따로 격리한다.
import * as fsMod from "node:fs";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import * as osMod from "node:os";
import * as pathMod from "node:path";
import { join, resolve } from "node:path";

export const SPAWN = 'XX(d.command,d.args,{cwd:n,stdio:"ignore",shell:d.shell,windowsHide:!0})';
export const ROOTED_MARK = '"omo-bare"';
export const BARE_ROOT = join(osMod.tmpdir(), "omo-bare");

export const RUNTIME_BODY = `const Q0 = require("node:path").resolve, dirname = require("node:path").dirname, join = require("node:path").join, existsSync = require("node:fs").existsSync;
const o = Q0(t), i = Q0(n || process.cwd());
const isRepo = (x) => existsSync(join(x, ".git")) || x.endsWith("/.git");
const rootOf = (x) => { let cur = x; while (cur) { if (isRepo(cur)) return cur; const up = dirname(cur); if (up === cur) return undefined; cur = up; } };
const c = rootOf(i);
if (c && (o === c || o.startsWith(c + "/"))) return n;
const fileRoot = rootOf(o);
if (fileRoot) return fileRoot;
if (!existsSync(o)) return n;
const bare = join(require("node:os").tmpdir(), "omo-bare");
require("node:fs").mkdirSync(join(bare, "sub"), { recursive: true });
return bare;`;
export const RUNTIME_FN = `function(t, n) { try { "use strict"; ${RUNTIME_BODY} } catch (a) { return n } }`;

export const PATCHED = `XX(d.command,d.args,{cwd:${RUNTIME_FN}(e,n),stdio:"ignore",shell:d.shell,windowsHide:!0})`;

function fakeRequire(id) {
  if (id === "node:path") return pathMod;
  if (id === "node:fs") return fsMod;
  if (id === "node:os") return osMod;
  throw new Error(`unexpected require: ${id}`);
}

export function runRuntimeFn(file, cwd) {
  const fn = new Function("require", `return (${RUNTIME_FN})`)(fakeRequire);
  return fn(file, cwd);
}

export function patchSource(source) {
  if (typeof source !== "string") throw new TypeError("source must be a string");
  if (source.includes(ROOTED_MARK)) return { source, changed: false };
  if (!source.includes(SPAWN)) throw new Error(`spawn site not found in omo.js: ${SPAWN}`);
  return { source: source.replace(SPAWN, PATCHED), changed: true };
}

export function patchCopy(omoJs, outDir) {
  const source = readFileSync(omoJs, "utf8");
  const { source: patched, changed } = patchSource(source);
  const path = join(outDir ?? mkdtempSync(join(osMod.tmpdir(), "omo-format-patch-")), "omo.js");
  if (changed) writeFileSync(path, patched);
  else if (resolve(path) !== resolve(omoJs)) copyFileSync(omoJs, path);
  return { path, changed };
}

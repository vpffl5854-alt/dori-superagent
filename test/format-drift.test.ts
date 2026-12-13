import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertFormatQueue, formatTargets } from "../src/format-drift";

const repo = resolve(import.meta.dir, "..");
const biome = join(repo, "node_modules", ".bin", "biome");
const tabbed = "const x = {a:1};\nconst y = {\n\tb: 2,\n}\n";
const config = readFileSync(join(import.meta.dir, "fixtures/format-drift/biome.json"), "utf8");
const run = (argv: string[], cwd: string) =>
  Bun.spawnSync(argv, { cwd, env: { ...process.env, BIOME_CONFIG_PATH: "" } });
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const scratch = (configText: string, file: string) => {
  const dir = mkdtempSync(join(tmpdir(), "format-drift-"));
  roots.push(dir);
  if (configText) writeFileSync(join(dir, "biome.json"), configText);
  if (file) writeFileSync(join(dir, file), tabbed);
  return dir;
};

test("biome rewrites a tabbed file to spaces when the repo config is found", () => {
  const dir = scratch(config, "x.ts");
  expect(run([biome, "format", "--write", "x.ts"], dir).exitCode).toBe(0);
  const text = readFileSync(join(dir, "x.ts"), "utf8");
  expect(text).not.toContain("\t");
  expect(text).toContain("\n  b: 2,\n");
});

test("biome without a config rewrites the same file with the tab it was given", () => {
  const dir = scratch('{"vcs":{"enabled":false}}', "x.ts");
  expect(run([biome, "format", "--write", "x.ts"], dir).exitCode).toBe(0);
  expect(readFileSync(join(dir, "x.ts"), "utf8")).toContain("\n\tb: 2,\n");
});

test("biome check passes the fixed file and fails the tabbed one", () => {
  const dir = scratch(config, "");
  const check = (name: string, body: string) => {
    writeFileSync(join(dir, name), body);
    return run([biome, "check", name], dir).exitCode;
  };
  expect(check("fixed.ts", "export const y = {\n  b: 2,\n};\n")).toBe(0);
  expect(check("tabbed.ts", "export const y = {\n\tb: 2,\n};\n")).not.toBe(0);
});

test("formatTargets reads the paths a queued format would write", () => {
  expect(formatTargets(["/x/biome", "format", "--write", "src/a.ts"], "/w")).toEqual(["/w/src/a.ts"]);
  expect(formatTargets(["/x/biome", "format", "--write", "--indent-style=space", "a.ts", "b.ts"], "/w")).toEqual([
    "/w/a.ts",
    "/w/b.ts",
  ]);
  expect(formatTargets(["/x/biome", "format", "--write", "--indent-width", "2", "a.ts"], "/w")).toEqual(["/w/a.ts"]);
  expect(formatTargets(["/x/biome", "format", "--write", "--stdin-file-path", "a.ts"], "/w")).toEqual([]);
  expect(formatTargets(["/x/biome", "check", "a.ts"], "/w")).toEqual([]);
});

test("assertFormatQueue passes a binary on PATH and fails only a queued absolute operative that is not", () => {
  const dir = mkdtempSync(join(tmpdir(), "format-drift-"));
  roots.push(dir);
  const held = (binary: string) => (binary === biome ? biome : null);
  const queued = join(dir, "a", "b", "biome");
  expect(assertFormatQueue([biome, "format", "--write", "x.ts"], held)).toEqual([]);
  expect(assertFormatQueue([queued, "format", "--write", "x.ts"], held)).toEqual([queued]);
  const shell = join(dir, "bin", "sh");
  expect(assertFormatQueue([shell, "-c", "biome format --write x", "x"], () => "/bin/sh")).toEqual([
    shell,
    "-c",
    "biome format --write x",
    "x",
  ]);
  expect(assertFormatQueue([], () => null)).toEqual([]);
});

/**
 * The rule lives in two places: `macson.ts` refuses a 맥손 whose contract file differs from this repository's copy,
 * and `macson-link.test.ts` pins it on the owner's real checkout. The contract moved under `src/`, and the two
 * formatters disagree about one union (one line vs one member per line after `=`), so both compare what the code says
 * rather than how prettier laid it out.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultConfig } from "../src/config.ts";
import { openMacson, sameContract } from "../src/macson.ts";

const CONTRACT = readFileSync(join(import.meta.dir, "..", "src", "macson-contract.ts"), "utf8");
const UNION = /export type MacBrowserOp =[\s\S]*?;/;
const joinedUnion = (): string => {
  const first = UNION.exec(CONTRACT)?.[0] ?? "";
  const names = [...first.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
  return `export type MacBrowserOp = "${names.join('" | "')}";`;
};

test("the same file is the same contract", () => {
  expect(sameContract(CONTRACT, CONTRACT)).toBe(true);
});

test("a union laid out as one line is the same contract as one member per line", () => {
  const laid = CONTRACT.replace(UNION, joinedUnion());
  expect(laid).not.toBe(CONTRACT);
  expect([...laid.matchAll(/"([^"]+)"/g)].length).toBeGreaterThan(5);
  expect(sameContract(laid, CONTRACT)).toBe(true);
});

test("a dropped call, a changed name or a changed type is a different contract", () => {
  expect(sameContract(CONTRACT.replace('"focusLogin"', '"focusLogin2"'), CONTRACT)).toBe(false);
  expect(sameContract(CONTRACT.replace("goalOf", "goalFor"), CONTRACT)).toBe(false);
  expect(sameContract(CONTRACT.replace("name: string", "name: number"), CONTRACT)).toBe(false);
  expect(sameContract(CONTRACT.replace('"focusLogin"', ""), CONTRACT)).toBe(false);
});

const homes: string[] = [];
afterEach(() => {
  process.env["DORI_MACSON_DIR"] = OFF;
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OFF = process.env["DORI_MACSON_DIR"];
const whyOf = (dir: string): Promise<string> => {
  process.env["DORI_MACSON_DIR"] = dir;
  return openMacson({ ...defaultConfig(dir), stateDir: dir }).then((m) => ("why" in m ? m.why : ""));
};

const withHost = async (host: (contract: string) => string): Promise<string> => {
  const dir = mkdtempSync(join(tmpdir(), "macson-contract-"));
  homes.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "mac-host.ts"), host(CONTRACT));
  // An entry file that exports nothing: the loader's later checks answer first, so only the contract decides here.
  writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
  return whyOf(dir);
};

test("openMacson accepts a 맥손 whose contract differs only in layout", async () => {
  const why = await withHost((c) => c.replace(UNION, joinedUnion()));
  expect(why).not.toBe("");
  expect(why).not.toContain("약속 파일");
});

test("openMacson still refuses a 맥손 whose contract says something else", async () => {
  expect(await withHost((c) => c.replace("goalOf", "goalFor"))).toContain("약속 파일");
});

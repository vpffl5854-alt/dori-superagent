import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { scanRepo, scanText } from "./check-personal-data.ts";

// The samples are assembled from pieces so this file never carries the shapes it hunts for: the checker scans every
// tracked file, itself included, and a fixture that looked like a real leak would fail the repository's own check.
const HOME_HIT = "/Us" + "ers/stranger/notes.md";
const WIN_HIT = "C:\\Us" + "ers\\stranger\\notes.md";
const HANDLE_HIT = "stranger" + "_91827";
const TOKEN_HIT = "sk-" + "a1b2c3d4e5f6g7h8i9j0k1l2";

test("two credentials on back-to-back lines are both findings", () => {
  // The token patterns are tested line by line without the g flag: a global regex would keep lastIndex mid-line and
  // miss the second one (2026-12-10 review).
  const two = `first ${TOKEN_HIT}\nsecond ${TOKEN_HIT}`;
  expect(scanText("x.md", two).length).toBe(2);
});

test("a home directory that names an account is a finding, on either separator", () => {
  expect(scanText("x.md", `see ${HOME_HIT}`)).toEqual([{ file: "x.md", line: 1, rule: "home" }]);
  expect(scanText("x.md", `see ${WIN_HIT}`)).toEqual([{ file: "x.md", line: 1, rule: "home" }]);
});

test("documented placeholder homes are not findings", () => {
  for (const path of [
    "/Users/you/project",
    "/Users/me",
    "/Users/example/x",
    "/Users/example user/x",
    "/home/dori/projects",
    "/home/runner/work",
    "/Users/<name>/x",
    `$${"HOME"}/.dori-superagent`,
    "~/code/my-project",
  ])
    expect(scanText("x.md", path)).toEqual([]);
});

test("a chat handle with a numeric discriminator is a finding, and the exact list adds handles without one", () => {
  expect(scanText("x.ts", `author: "${HANDLE_HIT}"`)).toEqual([{ file: "x.ts", line: 1, rule: "handle" }]);
  expect(scanText("x.ts", 'name: "owner_12"')).toEqual([]);
  expect(scanText("x.ts", 'name: "some_one"')).toEqual([]);
  expect(scanText("x.ts", 'name: "plainowner"', ["plainowner"])).toEqual([{ file: "x.ts", line: 1, rule: "handle" }]);
});

test("credential shapes are findings and their fixture lookalikes are not", () => {
  expect(scanText("x.sh", TOKEN_HIT)).toEqual([{ file: "x.sh", line: 1, rule: "token" }]);
  expect(scanText("x.sh", "export DORI_SLACK_TOKEN=xoxb-FIXTURE_SECRET")).toEqual([]);
  expect(scanText("x.sh", "xoxb-not-a-real-token")).toEqual([]);
  // Real keys from both families the doc comment advertises: anthropic's `sk-ant-` never matched the old \b form, so a
  // committed key of that shape went unseen (2026-12-10 review).
  expect(scanText("x.sh", "ANTHROPIC=" + "sk-ant-" + "a1b2c3d4e5f6g7h8i9j0k1l2")).toEqual([
    { file: "x.sh", line: 1, rule: "token" },
  ]);
  expect(scanText("x.sh", "xoxb-" + "1234567890123-" + "abcdefghijklmnopqrstuvwx")).toEqual([
    { file: "x.sh", line: 1, rule: "token" },
  ]);
});

test("the line number is the line the hit is on, and a clean file has none", () => {
  expect(scanText("x.md", `one\ntwo\n${HOME_HIT}\n`)).toEqual([{ file: "x.md", line: 3, rule: "home" }]);
  expect(scanText("x.md", "# nothing personal here\ncd ~/.dori-superagent\n")).toEqual([]);
});

test("binary files and files over the size cap are left alone", () => {
  const root = join(import.meta.dir, "..");
  const files = ["scripts/check-personal-data.test.ts"];
  expect(scanRepo(root, files).files).toBe(1);
  expect(scanRepo(root, ["docs/architecture.png"]).files).toBe(0);
  // The cap is a real branch, not just a comment: a 1 MiB + 1 file is skipped by size, NUL bytes by the binary test.
  const big = join(mkdtempSync(join(tmpdir(), "dori-pii-big-")), "big.txt");
  writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, "a"));
  try {
    const scanned = scanRepo(dirname(big), [basename(big)]);
    expect([scanned.files, scanned.findings]).toEqual([0, []]);
  } finally {
    rmSync(dirname(big), { recursive: true, force: true });
  }
});

test("this repository is clean under the widened rules", () => {
  // Shape-only, independent of the environment: no exact handles from DORI_PERSONAL_HANDLES, so this result is the same
  // on a developer's Mac and on CI (2026-12-10 review: the env-supplied branch was never exercised).
  const { files, findings } = scanRepo(join(import.meta.dir, ".."), undefined, []);
  expect(files).toBeGreaterThan(100);
  expect(findings).toEqual([]);
});

test("an exact handle from the environment turns a clean file red", () => {
  const root = mkdtempSync(join(tmpdir(), "dori-pii-handle-"));
  const file = join(root, "notes.md");
  writeFileSync(file, "author: plainowner\n");
  try {
    expect(scanRepo(root, ["notes.md"], ["plainowner"]).findings).toEqual([
      { file: "notes.md", line: 1, rule: "handle" },
    ]);
    expect(scanRepo(root, ["notes.md"], []).findings).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { devinWorkdir } from "../src/harness.ts";

// \`{{devinWorkdir}}\` is the one prompt variable the repository cannot spell itself: a home directory names its owner
// (2026-12-10 review: the variable had no test).
const home = (config?: unknown): string => {
  const root = mkdtempSync(join(tmpdir(), "dori-devin-workdir-"));
  mkdirSync(join(root, "state"), { recursive: true });
  if (config !== undefined) writeFileSync(join(root, "config.json"), JSON.stringify(config));
  return root;
};

describe("devinWorkdir", () => {
  test("reads devin.workdir, else this host's Devin folder, and expands a leading ~/", () => {
    expect(devinWorkdir(home())).toBe(join(homedir(), "Desktop/아빠/devin"));
    expect(devinWorkdir(home({ devin: { workdir: "/srv/devin" } }))).toBe("/srv/devin");
    expect(devinWorkdir(home({ devin: { workdir: "~/work/devin" } }))).toBe(join(homedir(), "work/devin"));
  });

  test("a blank or non-string value falls back rather than rendering an empty path", () => {
    expect(devinWorkdir(home({ devin: { workdir: "   " } }))).toBe(join(homedir(), "Desktop/아빠/devin"));
    expect(devinWorkdir(home({ devin: { workdir: 7 } }))).toBe(join(homedir(), "Desktop/아빠/devin"));
    expect(devinWorkdir(home({ devin: "not an object" }))).toBe(join(homedir(), "Desktop/아빠/devin"));
  });

  test("an unreadable config is not a crash: the default stands", () => {
    const root = home();
    writeFileSync(join(root, "config.json"), "{not json");
    expect(devinWorkdir(root)).toBe(join(homedir(), "Desktop/아빠/devin"));
  });
});

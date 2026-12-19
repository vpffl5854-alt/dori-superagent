import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { lintBatch } from "../lint-ratchet.ts";

const root = join(import.meta.dir, "../..");

export type Finding = { readonly code: string; readonly message: string };

// Lints every fixture through the shipped ratchet configuration (so losing its jsPlugins entry fails too) in ONE
// bun lint run, and returns each fixture's findings in input order. Fixtures are written to the OS temp root, outside
// the repository, so no repo-side scan can meet them.
export const lintFixtures = (sources: readonly string[]): Finding[][] => {
  const dir = mkdtempSync(join(tmpdir(), "dori-testing-rules-"));
  try {
    const files = sources.map((source, index) => {
      const file = join(dir, `case-${index}.test.ts`);
      writeFileSync(file, source);
      return file;
    });
    const { diagnostics, skipped } = lintBatch(root, files);
    if (skipped) throw new Error(`bun lint skipped ${skipped} fixture(s)`);
    const byFile = files.map((): Finding[] => []);
    for (const { code, message, filename } of diagnostics) {
      const found = byFile[Number(/^case-(\d+)\.test\.ts$/.exec(basename(filename))?.[1])];
      if (found === undefined) throw new Error(`unexpected diagnostic file ${filename}`);
      found.push({ code: code ?? "parse-error", message: message ?? "" });
    }
    return byFile;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

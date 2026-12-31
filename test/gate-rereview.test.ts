import { describe, expect, test } from "bun:test";
import { mergeGate, review } from "../src/gate.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { head, gh } from "./gate-test-helpers.ts";
import { setup } from "./harness-setup.ts";

describe("review + merge gate: re-review invalidates and replaces receipts", () => {
  test("a failed re-review at the same head invalidates the earlier CLEAR receipt and refuses merge", async () => {
    const { w, d } = setup();
    gh(w, [{ name: "test", bucket: "pass" }]);
    w.reviewer = () => ({ code: 0, stdout: "no findings\nVERDICT: CLEAR" });
    await review(d, "o/r#70");
    expect(await mergeGate(d, "o/r#70", { dryRun: true })).toBe(`MERGE_OK o/r#70 head=${head} (dry run)`);

    w.reviewer = () => ({ code: 0, stdout: "reviewer output without a verdict" });
    await expect(review(d, "o/r#70")).rejects.toThrow("no VERDICT");
    expect(d.store.receipt("o/r#70", head)).toBeUndefined();
    await expect(mergeGate(d, "o/r#70")).rejects.toThrow("no review receipt");
    const diagnostics = readdirSync(join(d.store.root, "receipts")).filter((n) => n.endsWith(".noverdict.txt"));
    expect(diagnostics).toHaveLength(1);
    expect(readFileSync(join(d.store.root, "receipts", diagnostics[0]!), "utf8")).toBe(
      [
        "dori review failure: exit 0; stdout and stderr follow, every line marked",
        "--- stdout (1 lines, 33 chars) ---",
        "stdout| reviewer output without a verdict",
        "--- stderr (0 lines, 0 chars) ---",
        "stderr| <empty>",
      ].join("\n"),
    );

    w.reviewer = () => ({ code: 3, stdout: "no findings\nVERDICT: CLEAR", stderr: "model overloaded" });
    await expect(review(d, "o/r#70")).rejects.toThrow("reviewer exited 3");
    const exitFiles = readdirSync(join(d.store.root, "receipts")).filter((n) => n.endsWith(".noverdict.txt"));
    const exitText = readFileSync(
      join(d.store.root, "receipts", exitFiles.filter((n) => n !== diagnostics[0]).at(-1)!),
      "utf8",
    );
    expect(exitText).toContain("dori review failure: exit 3;");
    expect(exitText.split("\n")).toContain("stderr| model overloaded");
    expect(exitText.split("\n")).toContain("stdout| no findings");
    expect(d.store.receipt("o/r#70", head)).toBeUndefined();
    await expect(mergeGate(d, "o/r#70")).rejects.toThrow("no review receipt");

    w.reviewer = () => ({ code: 0, stdout: "no findings\nVERDICT: CLEAR" });
    expect((await review(d, "o/r#70")).verdict).toBe("CLEAR");
    expect(await mergeGate(d, "o/r#70")).toBe(`MERGED o/r#70 head=${head}`);
  });

  test("a BLOCK re-review at the same head replaces the CLEAR receipt and refuses merge", async () => {
    const { w, d } = setup();
    gh(w, [{ name: "test", bucket: "pass" }]);
    w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
    await review(d, "o/r#71");

    w.reviewer = () => ({ code: 0, stdout: "HIGH src/a.ts:3\nVERDICT: BLOCK" });
    expect((await review(d, "o/r#71")).verdict).toBe("BLOCK");
    expect(d.store.receipt("o/r#71", head)?.verdict).toBe("BLOCK");
    await expect(mergeGate(d, "o/r#71", { dryRun: true })).rejects.toThrow("is BLOCK");
  });
});

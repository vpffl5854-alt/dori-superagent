import { describe, expect, test } from "bun:test";
import { mergeGate, review } from "../src/gate.ts";
import { head, gh, type Settings } from "./gate-test-helpers.ts";
import { setup } from "./harness-setup.ts";

describe("review + merge gate: merge method choice", () => {
  test("merge uses a method the repository allows: merge commit first, then squash, then rebase", async () => {
    const cases: [Settings, string][] = [
      [{ mergeCommitAllowed: true, squashMergeAllowed: false, rebaseMergeAllowed: false }, "--merge"],
      [{ mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true }, "--merge"],
      [{ mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: true }, "--squash"],
      [{ mergeCommitAllowed: false, squashMergeAllowed: false, rebaseMergeAllowed: true }, "--rebase"],
    ];
    for (const [settings, flag] of cases) {
      const { w, d } = setup();
      gh(w, [{ name: "test", bucket: "pass" }], {}, settings);
      w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
      await review(d, "o/r#7");
      expect(await mergeGate(d, "o/r#7")).toBe(`MERGED o/r#7 head=${head}`);
      const merge = w.calls.find((c) => c.cmd === "gh" && c.argv[1] === "merge");
      expect(merge?.argv).toEqual(["pr", "merge", "7", "--repo", "o/r", flag, "--match-head-commit", head]);
    }
    for (const none of [{}, { mergeCommitAllowed: false, squashMergeAllowed: false, rebaseMergeAllowed: false }]) {
      const { w, d } = setup();
      gh(w, [{ name: "test", bucket: "pass" }], {}, none);
      w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
      await review(d, "o/r#7");
      await expect(mergeGate(d, "o/r#7")).rejects.toThrow("no allowed merge method");
      expect(w.calls.some((c) => c.cmd === "gh" && c.argv[1] === "merge")).toBe(false);
    }
  });
});

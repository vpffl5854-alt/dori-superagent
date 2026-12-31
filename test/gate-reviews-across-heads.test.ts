import { describe, expect, test } from "bun:test";
import { mergeGate, review } from "../src/gate.ts";
import { head, gh } from "./gate-test-helpers.ts";
import { setup } from "./harness-setup.ts";

describe("review + merge gate: receipts and reviews across heads", () => {
  test("a failed review at one head leaves another head's receipt untouched", async () => {
    const { w, d } = setup();
    const older = "b".repeat(40);
    let current = older;
    w.gh = (argv) => {
      if (argv[1] === "view") return { code: 0, stdout: JSON.stringify({ headRefOid: current }) };
      if (argv[1] === "checks") return { code: 0, stdout: JSON.stringify([{ name: "test", bucket: "pass" }]) };
      if (argv[0] === "api") return { code: 0, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }) };
      return { code: 0, stdout: "" };
    };
    w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
    await review(d, "o/r#72");

    current = head;
    w.reviewer = () => ({ code: 0, stdout: "no verdict here" });
    await expect(review(d, "o/r#72")).rejects.toThrow("no VERDICT");
    expect(d.store.receipt("o/r#72", older)?.verdict).toBe("CLEAR");
    expect(d.store.receipt("o/r#72", head)).toBeUndefined();
    await expect(mergeGate(d, "o/r#72", { dryRun: true })).rejects.toThrow("no review receipt");

    current = older;
    expect(await mergeGate(d, "o/r#72", { dryRun: true })).toBe(`MERGE_OK o/r#72 head=${older} (dry run)`);
  });

  test("a reviewer that cannot start cannot leave the older CLEAR receipt behind", async () => {
    const { w, d } = setup();
    gh(w, []);
    w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
    await review(d, "o/r#73");

    const deps = {
      ...d,
      exec: async (cmd: string) => {
        if (cmd === "gh") return { code: 0, stdout: JSON.stringify({ headRefOid: head }), stderr: "" };
        throw new Error("spawn omo ENOENT");
      },
    };
    await expect(review(deps, "o/r#73")).rejects.toThrow("spawn omo ENOENT");
    expect(d.store.receipt("o/r#73", head)).toBeUndefined();
    await expect(mergeGate(deps, "o/r#73", { dryRun: true })).rejects.toThrow("no review receipt");
    w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
    expect((await review(d, "o/r#73")).verdict).toBe("CLEAR");
  });

  test("two overlapping reviews at one head: the second refuses, merge rejects the first, and a later review is eligible", async () => {
    const { w, d } = setup();
    gh(w, []);
    w.reviewer = () => ({ code: 0, stdout: "VERDICT: CLEAR" });
    await review(d, "o/r#74");

    let release!: () => void;
    const finish = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const began = new Promise<void>((r) => (started = r));
    const deps = {
      ...d,
      exec: async (cmd: string, argv: readonly string[]) => {
        if (cmd === "gh")
          return {
            code: 0,
            stdout:
              argv[0] === "api"
                ? JSON.stringify({ total_count: 0, workflow_runs: [] })
                : argv[1] === "checks"
                  ? JSON.stringify([{ name: "test", bucket: "pass" }])
                  : JSON.stringify({ headRefOid: head }),
            stderr: "",
          };
        started();
        await finish;
        return { code: 0, stdout: "VERDICT: CLEAR", stderr: "" };
      },
    };
    const inflight = review(deps, "o/r#74");
    await began;
    expect(d.store.receipt("o/r#74", head)).toBeUndefined();
    await expect(mergeGate(deps, "o/r#74", { dryRun: true })).rejects.toThrow("review_in_progress");
    await expect(review(deps, "o/r#74")).rejects.toThrow("already in progress");

    release();
    expect((await inflight).verdict).toBe("CLEAR");
    expect(await mergeGate(deps, "o/r#74", { dryRun: true })).toBe(`MERGE_OK o/r#74 head=${head} (dry run)`);

    expect((await review(deps, "o/r#74")).verdict).toBe("CLEAR");
    expect(await mergeGate(deps, "o/r#74", { dryRun: true })).toBe(`MERGE_OK o/r#74 head=${head} (dry run)`);
  });

  test("a long review keeps the findings at its head as well as the verdict at its tail", async () => {
    const { w, d } = setup();
    gh(w, []);
    const findings = "MEDIUM src/a.ts:1 the first finding, which matters most\n";
    w.reviewer = () => ({
      code: 0,
      stdout: `${findings}${"filler line\n".repeat(1_500)}VERDICT: BLOCK`,
    });
    expect((await review(d, "o/r#75")).verdict).toBe("BLOCK");
    const summary = d.store.receipt("o/r#75", head)!.summary;
    expect(summary).toContain("the first finding, which matters most");
    expect(summary).toContain("VERDICT: BLOCK");
    expect(summary).toContain("chars elided");
  });
});

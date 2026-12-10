import { expect, test } from "bun:test";
import type { Engine, Reply } from "../src/mac-engine.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { forgetGone, type Sheets, waitSheet } from "../src/mac-password-wait.ts";

const sheets = (acted: boolean): Sheets => ({ acted, stale: new Set<string>(), noted: new Set<string>() });

test("a sheet seen before this run acted is remembered as not its own, and told once", async () => {
  const s = sheets(false);
  const history: { act: string; result: string }[] = [];
  let waited = 0;
  const first = await waitSheet(s, "5", "맥 암호 창", history, async () => {
    waited++;
    return false;
  });
  const again = await waitSheet(s, "5", "맥 암호 창", history, async () => {
    waited++;
    return false;
  });
  expect(waited).toBe(0);
  expect(first).toEqual({ wait: false, closed: true });
  expect(again).toEqual({ wait: false, closed: true });
  expect(history).toEqual([{ act: "맥 암호 창", result: "이전 요청에서 뜬 창이라 이번 일은 기다리지 않았어요" }]);
});

test("a sheet this run met is waited on; a wait that gives up stops the run", async () => {
  const ok = sheets(true);
  const history: { act: string; result: string }[] = [];
  expect(await waitSheet(ok, "7", "메시지 암호 창", history, async () => true)).toEqual({ wait: true, closed: true });
  expect(history).toEqual([{ act: "메시지 암호 창", result: "지브가 넣었어요" }]);
  let waits = 0;
  const giveUp = async () => {
    waits++;
    return false;
  };
  expect(await waitSheet(ok, "8", "메시지 암호 창", history, giveUp)).toEqual({ wait: true, closed: false });
  // Judged once: a sheet that did not close is never waited on (and Escaped at) again in this run.
  expect(await waitSheet(ok, "8", "메시지 암호 창", history, giveUp)).toEqual({ wait: false, closed: true });
  expect(waits).toBe(1);
});

test("a gone sheet is forgotten, so a reused window id is judged anew", () => {
  const s = sheets(false);
  void waitSheet(s, "5", "맥 암호 창", [], undefined);
  forgetGone(s, ["5"], new Set(["5"]));
  expect([...s.stale]).toEqual(["5"]);
  forgetGone(s, [], new Set(["9"]));
  expect([...s.stale]).toEqual([]);
  expect([...s.noted]).toEqual([]);
});

test("a password sheet that was up before this run acted is not waited on; one this run met is", async () => {
  const calls: string[] = [];
  const e: Engine = {
    call: async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
      calls.push(method);
      if (method === "windows")
        return { result: [{ id: "5", app: "SecurityAgent", title: "맥 암호", focused: false }] };
      if (method === "ax.snapshot") return { result: { text: params["target"] === "5" ? "맥 암호 창" : "" } };
      return { result: {} };
    },
    close: async () => undefined,
  };
  const asked: string[] = [];
  const d: GoalDeps = {
    stopped: () => false,
    sleep: async () => undefined,
    waitMs: 1,
    maxWaits: 1,
    photos: false,
    openApp: async () => undefined,
    hold: async () => undefined,
    waitPassword: async (app) => {
      asked.push(app);
      return true;
    },
    think: async () => ({ text: '{"feasible":true,"milestones":["x"],"missing":[]}' }),
  };
  const r = await runGoal(e, "계산기 숫자 크게 보기", d);
  // The head cannot finish here, but the sheet was never waited on or pressed: it was not this run's.
  expect(asked).toEqual([]);
  expect(r.history.some((h) => h.result.includes("이전 요청에서 뜬 창"))).toBe(true);
  expect(calls.some((m) => m === "ax.perform" || m === "keyChord")).toBe(false);
});

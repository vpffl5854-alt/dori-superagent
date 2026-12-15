import { expect, test } from "bun:test";

import { MAX_TURNS } from "../src/mac-brain.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { type GoalState, MAX_BACKS, type Machine, move, start } from "../src/mac-state.ts";

const go = (m: Machine, to: GoalState, turn = false): Machine => {
  const r = move(m, to, "시험", { turn });
  if ("refused" in r) throw new Error(r.refused);
  return r.m;
};

test("only the moves in the table are taken; a refused move leaves the state as it was", () => {
  const m = go(start(), "INTENT_RESOLVED");
  expect(move(m, "COMPLETED", "건너뛰기")).toEqual({ refused: "INTENT_RESOLVED 에서 COMPLETED 로는 못 가요" });
  const done = go(go(m, "STEP_EXECUTION", true), "COMPLETED");
  expect(move(done, "STEP_EXECUTION", "다시")).toHaveProperty("refused");
  expect(done.trail.map((s) => s.to)).toEqual(["INTENT_RESOLVED", "STEP_EXECUTION", "COMPLETED"]);
});

test("the turn limit stays 25, and a password resume is the same turn going on", () => {
  let m = go(start(), "INTENT_RESOLVED");
  for (let i = 0; i < MAX_TURNS; i++) m = go(m, "STEP_EXECUTION", true);
  m = go(go(m, "HUMAN_APPROVAL_GATE"), "STEP_EXECUTION");
  expect(m.turns).toBe(MAX_TURNS);
  expect(move(m, "STEP_EXECUTION", "26번째", { turn: true })).toHaveProperty("refused");
});

test(`going back from doing to the intent is allowed ${MAX_BACKS} times`, () => {
  let m = go(go(start(), "INTENT_RESOLVED"), "STEP_EXECUTION", true);
  for (let i = 0; i < MAX_BACKS; i++) m = go(go(m, "INTENT_RESOLVED"), "STEP_EXECUTION", true);
  expect(move(m, "INTENT_RESOLVED", "세 번째")).toHaveProperty("refused");
});

const engine = (): Engine => ({
  call: async (method: string): Promise<Reply> =>
    method === "windows"
      ? { result: [{ id: "9", app: "계산기", title: "계산기", focused: false }] }
      : method === "ax.snapshot"
        ? { result: { text: '- button "6" [ref=e2]\n- button "보내기" [ref=e3]' } }
        : { result: {} },
  close: async () => undefined,
});
const deps = (answers: string[]): GoalDeps => ({
  stopped: () => false,
  sleep: async () => undefined,
  waitMs: 1,
  maxWaits: 1,
  photos: false,
  openApp: async () => undefined,
  hold: async () => undefined,
  think: async () => {
    const a = answers.shift();
    return a ? { text: a } : { error: "no answer" };
  },
});
const PLAN = '{"feasible":true,"milestones":["6이 보인다"]}';

test("a run walks the machine: intent, one turn per action, then done; a held press ends at the owner's gate", async () => {
  const ok = await runGoal(
    engine(),
    "계산기에 6",
    deps([PLAN, '{"do":"press","app":"계산기","step":"6"}', '{"do":"done","answer":"눌렀어요"}']),
  );
  expect(ok.trail?.map((s) => s.to)).toEqual(["INTENT_RESOLVED", "STEP_EXECUTION", "STEP_EXECUTION", "COMPLETED"]);
  const held = await runGoal(engine(), "보내", deps([PLAN, '{"do":"press","app":"계산기","step":"보내기"}']));
  expect(held.held).toBe(true);
  expect(held.trail?.at(-1)?.to).toBe("HUMAN_APPROVAL_GATE");
});

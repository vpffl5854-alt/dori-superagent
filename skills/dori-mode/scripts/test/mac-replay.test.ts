import { expect, test } from "bun:test";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { goalReport } from "../src/mac-do.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import type { MacTask } from "../src/mac.ts";

const recipe: MacTask = { app: "메시지", steps: ["보내기"] };
const asking =
  '{"feasible":true,"milestones":["메시지가 보내져 있다"],"missing":[{"field":"recipient","ask":"누구에게 보낼까요?"}]}';

const deps = (answers: string[]): GoalDeps & { asked: number } => {
  const asked = { n: 0 };
  return {
    get asked() {
      return asked.n;
    },
    stopped: () => false,
    sleep: async () => undefined,
    waitMs: 1,
    maxWaits: 1,
    photos: false,
    openApp: async () => undefined,
    hold: async () => undefined,
    think: async () => {
      asked.n++;
      const a = answers.shift();
      return a ? { text: a } : { error: "no answer" };
    },
  };
};

const message = (touched: string[]): Engine => ({
  call: async (method: string): Promise<Reply> => {
    if (method !== "windows") touched.push(method);
    return method === "windows" ? { result: [{ id: "1", app: "메시지", title: "메시지", focused: false }] } : {};
  },
  close: async () => undefined,
});

test("a learned recipe runs with no model, before the gate: a missing value never stops it", async () => {
  const touched: string[] = [];
  const d = deps([asking]);
  const replay = async () => ({
    ok: true,
    shown: ["안녕"],
    history: [{ act: "복습: 보내기", result: "레시피 그대로" }],
  });
  const done = await runGoal(message(touched), "메시지로 안녕 보내", { ...d, replay }, recipe);
  expect([d.asked, touched, done.ok, done.held, done.tiers]).toEqual([0, [], true, false, []]);
  const [first, second] = goalReport("메시지로 안녕 보내", { ...done, replayed: true }).split("\n");
  expect(first).toBe("맥 작업 끝: 메시지로 안녕 보내");
  expect(second).toBe("배운 순서대로 했어요 (모델 없이). 보이는 값: 안녕");
});

test("a replay that fails falls through to the gate; a goal it lacks a value for stops there untouched", async () => {
  const d = deps([asking, '{"do":"press","app":"메시지","step":"보내기"}']);
  const replay = async () => ({ ok: false, shown: [], history: [] });
  const r = await runGoal(message([]), "메시지로 안녕 보내", { ...d, replay }, recipe);
  expect(d.asked).toBe(1);
  expect(r.ok).toBe(false);
  expect(r.text).toContain("누구에게 보낼까요?");
  expect(r.history.some((h) => h.act.includes("복습"))).toBe(false);
});

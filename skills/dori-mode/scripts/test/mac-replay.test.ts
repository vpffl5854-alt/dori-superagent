import { expect, test } from "bun:test";
import { learnedFor, learnedKey } from "../src/mac-learn.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { goalReport } from "../src/mac-do.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import type { MacTask } from "../src/mac.ts";

const recipe: MacTask = { app: "메시지", steps: ["보내기"] };
const asksWho = JSON.stringify({
  feasible: true,
  milestones: ["메시지가 보내져 있다"],
  missing: [{ field: "recipient", ask: "누구에게 보낼까요?" }],
});

const deps = (answers: string[]): GoalDeps & { asked: number } => {
  const n = { asked: 0 };
  return {
    get asked() {
      return n.asked;
    },
    stopped: () => false,
    sleep: async () => undefined,
    waitMs: 1,
    maxWaits: 1,
    photos: false,
    openApp: async () => undefined,
    hold: async () => undefined,
    think: async () => {
      n.asked++;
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

const replay = async () => ({
  ok: true,
  shown: ["안녕"],
  history: [{ act: "복습: 보내기", result: "레시피 그대로" }],
});

test("a goal that lacks nothing is replayed with no model call at all", async () => {
  const touched: string[] = [];
  const d = deps([]);
  const done = await runGoal(message(touched), "메시지로 안녕 보내", { ...d, replay }, recipe);
  expect([d.asked, touched, done.ok, done.held, done.tiers]).toEqual([0, [], true, false, []]);
  const [first, second] = goalReport("메시지로 안녕 보내", { ...done, replayed: true }).split("\n");
  expect(first).toBe("맥 작업 끝: 메시지로 안녕 보내");
  expect(second).toBe("배운 순서대로 했어요 (모델 없이). 보이는 값: 안녕");
});

test("a recipe asked for a value is not replayed by the words that lacked it, but is by the answer naming it", () => {
  const asked = { ...recipe, missing: ["recipient"] };
  const learned = { [learnedKey("메시지로 김철수에게 안녕 보내", ["recipient"])]: asked };
  expect(learnedFor(learned, "메시지로 안녕 보내")).toBeUndefined();
  expect(learnedFor(learned, "메시지로 김철수에게 안녕 보내")).toBe(asked);
  expect(learnedFor(learned, "메시지로 김철수에게 안녕 보내 후보")).toBeUndefined();
  expect(learnedFor({ [learnedKey("메시지로 안녕 보내")]: recipe }, "메시지로 안녕 보내")).toBe(recipe);
});

test("a goal that lacks a value is not replayed: the gate runs, asks, and records what it lacked", async () => {
  const d = deps([asksWho]);
  const notReplayed = async () => {
    throw new Error("the words lacked a value, so no recipe key matches");
  };
  const r = await runGoal(message([]), "메시지로 안녕 보내", { ...d, replay: notReplayed });
  expect(d.asked).toBe(1);
  expect(r.ok).toBe(false);
  expect(r.text).toContain("누구에게 보낼까요?");
  expect(r.missing).toEqual([{ field: "recipient", ask: "누구에게 보낼까요?" }]);
});

test("the answer naming the value is another key, and that answer is replayed with no model", async () => {
  // The first ask leaves the owner with the missing fields; mac-do.ts saves the answer under their key (runGoal cannot
  // finish while it asks), so this reads the recipe back by that key and does not by the words that lacked the value.
  const first = await runGoal(message([]), "메시지로 안녕 보내", { ...deps([asksWho]), replay });
  expect(first.missing?.map((m) => m.field)).toEqual(["recipient"]);
  const d = deps([]);
  const answered = await runGoal(message([]), "메시지로 김철수에게 안녕 보내", { ...d, replay }, recipe);
  expect(d.asked).toBe(0);
  expect(answered.ok).toBe(true);
});

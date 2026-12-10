import { expect, test } from "bun:test";
import { keyForSave, learnedFor } from "../src/mac-learn.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { goalReport } from "../src/mac-do.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import type { MacTask } from "../src/mac.ts";

const recipe: MacTask = { app: "메시지", steps: ["6"] };
const ASKING = { words: "안녕 메시지로 보내", answer: "recipient 안녕 메시지로 보내", field: "recipient" };
const asksWho = JSON.stringify({
  feasible: true,
  milestones: ["메시지가 보내져 있다"],
  missing: [{ field: ASKING.field, ask: "누구에게 보낼까요?" }],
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

test("a learned recipe with an approve-held step is not replayed: the owner is asked instead", async () => {
  const risky: MacTask = { app: "메시지", steps: ["보내기"] };
  const played: string[] = [];
  const d = deps([]);
  const r = await runGoal(
    message([]),
    "메시지로 안녕 보내",
    {
      ...d,
      replay: async (t: MacTask) => {
        played.push(t.app);
        return { ok: true, shown: [], history: [] };
      },
    },
    risky,
  );
  expect(played).toEqual([]);
  expect(d.asked).toBe(0);
  expect(r.held).toBe(true);
  expect(r.text).toContain("승인이 필요한 단계");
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

test("a goal that lacks a value is not replayed: the gate runs, asks, and records what it lacked", async () => {
  const d = deps([asksWho]);
  const never = async () => {
    throw new Error("the words lacked a value, so there was no recipe to play");
  };
  const r = await runGoal(message([]), ASKING.words, { ...d, replay: never });
  expect(d.asked).toBe(1);
  expect(r.ok).toBe(false);
  expect(r.text).toContain("누구에게 보낼까요?");
  expect(r.missing).toEqual([{ field: "recipient", ask: "누구에게 보낼까요?" }]);
});

test("the words that lacked a value never find the answer's recipe; the group key is the only way in", () => {
  const answer = ASKING.answer;
  const ask = {
    recipe: { ...recipe, asked: ASKING.words, missing: ["recipient"] },
    asked: ASKING.words,
    missing: ["recipient"],
  };
  const groupKey = keyForSave(answer, ask);
  const learned = { [groupKey]: ask.recipe };
  expect(groupKey).not.toBe(answer.replace(/[\s.,!?~]+/g, "").toLowerCase());
  expect(learnedFor(learned, ASKING.words)).toBeUndefined();
  expect(learnedFor(learned, answer)?.recipe).toEqual(ask.recipe);
  expect(learnedFor(learned, "recipient2 안녕 메시지로 보내")).toBeUndefined();
  expect(learnedFor({ [keyForSave("메시지로 안녕 보내", undefined)]: recipe }, "메시지로 안녕 보내")?.recipe).toEqual(
    recipe,
  );
});

test("the answer naming the value is replayed with no model", async () => {
  const answer = ASKING.answer;
  const ask = {
    recipe: { ...recipe, asked: ASKING.words, missing: ["recipient"] },
    asked: ASKING.words,
    missing: ["recipient"],
  };
  const learned = { [keyForSave(answer, ask)]: ask.recipe };
  const hit = learnedFor(learned, answer);
  expect(hit?.missing).toEqual(["recipient"]);
  const d = deps([]);
  const second = await runGoal(message([]), answer, hit ? { ...d, replay } : d, hit?.recipe);
  expect(d.asked).toBe(0);
  expect(second.ok).toBe(true);
});

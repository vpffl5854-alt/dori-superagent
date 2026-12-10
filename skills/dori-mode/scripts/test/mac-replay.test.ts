import { expect, test } from "bun:test";
import { goalKey, learnedFor } from "../src/mac-learn.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { goalReport } from "../src/mac-do.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import type { MacTask } from "../src/mac.ts";

const recipe: MacTask = { app: "메시지", steps: ["6"] };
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

// The per-step judgement lives in mac-replay-steps.ts; runGoal hands the recipe to d.replay, so the act mapping and
// the danger rules are read directly here (test/mac-save-recipe.test.ts drives the save-then-lookup path).
test("replayed steps go through doAct: a send chord or a held press asks the owner", async () => {
  const { actFor } = await import("../src/mac-replay-steps.ts");
  const { dangerousSteps } = await import("../src/mac.ts");
  expect(actFor("메시지", "key:cmd+return")).toEqual({ do: "key", app: "메시지", keys: ["cmd", "return"] });
  for (const step of ["key:cmd+return", "key:return", "보내기", "key:cmd+delete"]) {
    expect([step, dangerousSteps([step]).length]).toEqual([step, 1]);
  }
  expect(dangerousSteps(["6", "menu:보기>기본", "key:cmd+1"])).toEqual([]);
});

test("a recipe replay presses nothing when a permission prompt is the app's window", async () => {
  const { replaySteps } = await import("../src/mac-replay-steps.ts");
  const pressed: string[] = [];
  const e: Engine = {
    call: async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
      if (method === "ax.perform" || method === "keyChord") pressed.push(String(params["ref"] ?? params["keys"]));
      return {
        result:
          method === "windows" ? [{ id: "2", app: "UserNotificationCenter", title: "", focused: true }] : { text: "" },
      };
    },
    close: async () => undefined,
  };
  const r = await replaySteps(
    e,
    { app: "UserNotificationCenter", steps: ["허용"] },
    {
      stopped: () => false,
      sleep: async () => undefined,
      waitMs: 1,
      maxWaits: 1,
      photos: false,
      hold: async () => undefined,
      openApp: async () => undefined,
    },
  );
  expect(pressed).toEqual([]);
  expect(r.heldFor).toBe("UserNotificationCenter 권한 창");
});

test("a replay that stops for the owner's press reports 승인 대기 and never falls through to the head", async () => {
  const d = deps([asksWho]);
  const r = await runGoal(
    message([]),
    "메시지로 안녕 보내",
    {
      ...d,
      replay: async () => ({
        ok: false,
        shown: [],
        history: [{ act: "press 보내기", result: "보류" }],
        heldFor: "보내기",
      }),
    },
    recipe,
  );
  expect([d.asked, r.ok, r.held]).toEqual([0, false, true]);
  expect(goalReport("메시지로 안녕 보내", { ...r, replayed: true }).split("\n")[0]).toBe(
    "맥 작업 승인 대기: 메시지로 안녕 보내",
  );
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
  const r = await runGoal(message([]), "안녕 메시지로 보내", { ...d, replay: never });
  expect(d.asked).toBe(1);
  expect(r.ok).toBe(false);
  expect(r.text).toContain("누구에게 보낼까요?");
  expect(r.intent?.missing).toEqual([{ field: "recipient", ask: "누구에게 보낼까요?" }]);
});

test("only the exact same sentence replays: another value or extra words go to the gate", () => {
  const learned = { [goalKey("김철수에게 안녕 메시지로 보내")]: recipe };
  expect(learnedFor(learned, "김철수에게 안녕 메시지로 보내")).toEqual(recipe);
  expect(learnedFor(learned, "김철수에게 안녕 메시지로 보내!")).toEqual(recipe);
  expect(learnedFor(learned, "안녕 메시지로 보내")).toBeUndefined();
  expect(learnedFor(learned, "이영희에게 안녕 메시지로 보내")).toBeUndefined();
  expect(learnedFor(learned, "김철수에게 안녕 메시지로 보내 안녕")).toBeUndefined();
});

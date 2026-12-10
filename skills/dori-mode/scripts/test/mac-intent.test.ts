import { expect, test } from "bun:test";
import { askText, NO_INTENT, parsePlan, planPrompt } from "../src/mac-intent.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { goalReport } from "../src/mac-do.ts";
import { fixableFailure } from "../src/mac-learn.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import type { MacTask } from "../src/mac.ts";

test("the gate's answer becomes a typed intent: kind, milestones, the goal's values and what it lacks", () => {
  const p = parsePlan(
    '말: {"feasible":true,"kind":"web","milestones":["기사가 열려 있다"],"params":{"site":"news.hada.io","n":3,"x":{"a":1}},"missing":[{"field":"recipient","ask":"누구에게 보낼까요?"},{"field":"bad"}]}',
  );
  expect(p).toEqual({
    feasible: true,
    kind: "web",
    risky: false,
    milestones: ["기사가 열려 있다"],
    params: { site: "news.hada.io", n: "3" },
    missing: [{ field: "recipient", ask: "누구에게 보낼까요?" }],
  });
});

test("an answer in the old shape (no kind, params or missing) is an app intent that lacks nothing", () => {
  expect(parsePlan('{"feasible":true,"milestones":["계산기 화면에 42가 보인다"]}')).toEqual({
    feasible: true,
    kind: "app",
    risky: false,
    milestones: ["계산기 화면에 42가 보인다"],
    params: {},
    missing: [],
  });
  expect(parsePlan('{"feasible":true,"kind":"rocket","milestones":["x"]}')?.feasible).toBe(true);
  expect(parsePlan('{"feasible":true,"kind":"rocket","milestones":["x"]}')).toMatchObject({ kind: "app" });
  expect(parsePlan('{"feasible":false,"reason":"없어요"}')).toEqual({ feasible: false, reason: "없어요" });
  expect(parsePlan('{"feasible":true,"milestones":[]}')).toBeUndefined();
  expect(parsePlan("[1,2]")).toBeUndefined();
});

test("the app or site and the danger are part of the intent", () => {
  expect(
    parsePlan('{"feasible":true,"kind":"web","target":" coupang.com ","risky":true,"milestones":["주문했다"]}'),
  ).toMatchObject({ kind: "web", target: "coupang.com", risky: true });
  expect(parsePlan('{"feasible":true,"target":"","risky":"yes","milestones":["x"]}')).not.toHaveProperty("target");
  expect(parsePlan('{"feasible":true,"risky":"yes","milestones":["x"]}')).toMatchObject({ risky: false });
});

test("the gate prompt asks for the typed fields and never for a password", () => {
  const q = planPrompt("메모 열어", ["메모"]);
  expect(q).toContain('"kind":"app"');
  expect(q).toContain("missing");
  expect(q).toContain("Never ask for a password");
});

test("the owner's question lists what is needed and says nothing was touched", () => {
  const t = askText([{ field: "recipient", ask: "누구에게 보낼까요?" }]);
  expect(t).toContain("1. 누구에게 보낼까요?");
  expect(t).toContain("아직 아무것도 건드리지 않았어요");
});

const quietEngine = (calls: string[]): Engine => ({
  call: async (method: string): Promise<Reply> => {
    calls.push(method);
    return method === "windows" ? { result: [{ id: "1", app: "메시지", title: "메시지", focused: false }] } : {};
  },
  close: async () => undefined,
});

const deps = (answers: string[], held: MacTask[] = []): GoalDeps & { asked: number } => {
  const d = {
    asked: 0,
    stopped: () => false,
    sleep: async () => undefined,
    waitMs: 1,
    maxWaits: 1,
    photos: false,
    openApp: async () => undefined,
    hold: async (t: MacTask) => void held.push(t),
    think: async () => {
      d.asked++;
      const a = answers.shift();
      return a ? { text: a } : { error: "no answer" };
    },
  };
  return d;
};

test("a goal that lacks a value stops at the gate with the question, before anything is touched", async () => {
  const calls: string[] = [];
  const d = deps([
    '{"feasible":true,"kind":"app","milestones":["메시지가 보내져 있다"],"params":{"text":"안녕"},"missing":[{"field":"recipient","ask":"누구에게 보낼까요?"}]}',
  ]);
  const r = await runGoal(quietEngine(calls), "메시지로 안녕 보내", d);
  expect(r.ok).toBe(false);
  expect(r.held).toBe(false);
  expect(d.asked).toBe(1);
  expect(calls.every((c) => c === "windows")).toBe(true);
  expect(r.intent?.params).toEqual({ text: "안녕" });
  expect(r.text).toContain("누구에게 보낼까요?");
  const report = goalReport("메시지로 안녕 보내", { ...r, replayed: false });
  expect(report.split("\n")[0]).toBe("맥 작업 되묻기: 메시지로 안녕 보내");
  const entry = { at: "", id: "m1", goal: "메시지로 안녕 보내", ok: false, held: false, text: r.text, turns: [] };
  expect(fixableFailure(entry)).toBe(false);
});

test("a gate answer that is no plan still lets the head go on, as before", async () => {
  const d = deps(["모르겠어요", '{"do":"done","answer":"메시지를 봤어요"}']);
  const r = await runGoal(quietEngine([]), "메시지 봐", d);
  expect(r.ok).toBe(true);
  expect(r.intent).toEqual(NO_INTENT);
});

/** A calculator with a 6 and a 보내기 button: presses change what it shows. */
const calcEngine = (): Engine => {
  let shown = "0";
  return {
    call: async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
      if (method === "windows") return { result: [{ id: "9", app: "계산기", title: "계산기", focused: false }] };
      if (method === "ax.snapshot")
        return {
          result: { text: `- statictext "f" [ref=e1]: "${shown}"\n- button "6" [ref=e2]\n- button "보내기" [ref=e3]` },
        };
      if (method === "ax.perform" && params["ref"] === "e2") shown = "6";
      if (method === "menus.items") return { result: [] };
      return { result: {} };
    },
    close: async () => undefined,
  };
};

test("a goal that lacks nothing runs as before: the plan is followed and its presses become a recipe", async () => {
  const d = deps([
    '{"feasible":true,"kind":"app","target":"계산기","risky":false,"milestones":["계산기 화면에 6이 보인다"],"params":{"digit":"6"},"missing":[]}',
    '{"do":"press","app":"계산기","step":"6"}',
    '{"do":"done","answer":"6을 눌렀어요"}',
  ]);
  const r = await runGoal(calcEngine(), "계산기에 6", d);
  expect(r.ok).toBe(true);
  expect(r.intent).toMatchObject({ target: "계산기", risky: false, missing: [] });
  expect(r.plan).toEqual(["계산기 화면에 6이 보인다"]);
  expect(r.recipe).toEqual({ app: "계산기", steps: ["6"] });
});

test("a risky goal still reaches its dangerous step only through 도리방's 진행 / 버리기, as before", async () => {
  const held: MacTask[] = [];
  // The model did not mark it, but the goal names a send: the flag goes up anyway.
  const d = deps(
    ['{"feasible":true,"milestones":["보내져 있다"]}', '{"do":"press","app":"계산기","step":"보내기"}'],
    held,
  );
  const r = await runGoal(calcEngine(), "계산기 결과 보내기", d);
  expect(r.intent?.risky).toBe(true);
  expect(r.ok).toBe(false);
  expect(r.held).toBe(true);
  expect(held).toEqual([{ app: "계산기", steps: ["보내기"] }]);
  expect(goalReport("계산기 결과 보내기", { ...r, replayed: false }).split("\n")[0]).toBe(
    "맥 작업 승인 대기: 계산기 결과 보내기",
  );
});

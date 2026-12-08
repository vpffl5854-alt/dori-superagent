import { expect, test } from "bun:test";
import { askText, NO_INTENT, parsePlan, planPrompt } from "../src/mac-intent.ts";
import { type GoalDeps, runGoal } from "../src/mac-goal.ts";
import { goalReport } from "../src/mac-do.ts";
import { fixableFailure } from "../src/mac-learn.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";

test("the gate's answer becomes a typed intent: kind, milestones, the goal's values and what it lacks", () => {
  const p = parsePlan(
    '말: {"feasible":true,"kind":"web","milestones":["기사가 열려 있다"],"params":{"site":"news.hada.io","n":3,"x":{"a":1}},"missing":[{"field":"recipient","ask":"누구에게 보낼까요?"},{"field":"bad"}]}',
  );
  expect(p).toEqual({
    feasible: true,
    kind: "web",
    milestones: ["기사가 열려 있다"],
    params: { site: "news.hada.io", n: "3" },
    missing: [{ field: "recipient", ask: "누구에게 보낼까요?" }],
  });
});

test("an answer in the old shape (no kind, params or missing) is an app intent that lacks nothing", () => {
  expect(parsePlan('{"feasible":true,"milestones":["계산기 화면에 42가 보인다"]}')).toEqual({
    feasible: true,
    kind: "app",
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

const deps = (answers: string[]): GoalDeps & { asked: number } => {
  const d = {
    asked: 0,
    stopped: () => false,
    sleep: async () => undefined,
    waitMs: 1,
    maxWaits: 1,
    photos: false,
    openApp: async () => undefined,
    hold: async () => undefined,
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

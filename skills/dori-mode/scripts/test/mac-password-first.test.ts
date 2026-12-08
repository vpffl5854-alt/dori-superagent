import { expect, test } from "bun:test";

import type { Engine, Reply } from "../src/mac-engine.ts";
import { type GoalDeps, type GoalResult, runGoal } from "../src/mac-goal.ts";

const PLAN = '{"feasible":true,"milestones":["계산기 화면에 6이 보인다"]}';
const LOOK = '{"do":"look","app":"계산기"}';
const PRESS = '{"do":"press","app":"계산기","step":"6"}';
const DONE = '{"do":"done","answer":"봤어요"}';

const engine = (pressed: string[], stale: boolean): Engine => {
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
    if (method === "windows")
      return {
        result: [
          ...(stale ? [{ id: "7", app: "SecurityAgent", title: "", focused: true }] : []),
          { id: "9", app: "계산기", title: "계산기", focused: false },
        ],
      };
    if (method === "ax.snapshot") return { result: { text: '- statictext "f" [ref=e1]: "0"\n- button "6" [ref=e2]' } };
    if (method === "ax.perform") pressed.push(String(params["ref"]));
    if (method === "menus.items") return { result: [] };
    return { result: {} };
  };
  return { call, close: async () => undefined };
};

type Seen = { pressed: string[]; asked: string[]; r: GoalResult };

const run = async (answers: string[], ask: "yes" | "no" | "stop", stale = false): Promise<Seen> => {
  const pressed: string[] = [];
  const asked: string[] = [];
  const deps: GoalDeps = {
    stopped: () => ask === "stop" && asked.length > 0,
    sleep: async () => undefined,
    waitMs: 1,
    maxWaits: 1,
    photos: false,
    openApp: async () => undefined,
    hold: async () => undefined,
    waitPassword: async () => true,
    think: async () => {
      const a = answers.shift();
      return a ? { text: a } : { error: "no answer" };
    },
    askPassword: async (_engine, app, inWindow) => {
      asked.push(inWindow ? `${app}:${inWindow}` : app);
      return ask === "yes";
    },
  };
  return { pressed, asked, r: await runGoal(engine(pressed, stale), "계산기에 6", deps) };
};

test("a task that will press asks for the Mac password first and presses nothing unless the owner answers", async () => {
  const no = await run([PLAN, LOOK, PRESS, DONE], "no");
  expect(no.asked).toEqual(["계산기:9"]);
  expect(no.pressed).toEqual([]);
  expect(no.r.ok).toBe(false);
  expect(no.r.text).toContain("맥 암호");

  const yes = await run([PLAN, LOOK, PRESS, DONE], "yes");
  expect(yes.asked).toEqual(["계산기:9"]);
  expect(yes.pressed).toEqual(["e2"]);
  expect(yes.r.ok).toBe(true);
  expect(yes.r.history).toContainEqual({ act: "맥 암호", result: "시작 전에 넣어 달라고 했어요" });
});

test("the ask comes once per run, not before every press", async () => {
  const r = await run([PLAN, PRESS, PRESS, DONE], "yes");
  expect(r.asked).toHaveLength(1);
  expect(r.pressed).toEqual(["e2", "e2"]);
});

test("a look-only task never asks for the password, even with a sheet left up by an earlier request", async () => {
  const r = await run([PLAN, LOOK, DONE], "no", true);
  expect(r.asked).toEqual([]);
  expect(r.r.ok).toBe(true);
  expect(r.r.history.some((h) => h.result.includes("이전 요청"))).toBe(true);
});

test("도리방 멈춰 still ends the task while the password ask waits", async () => {
  const r = await run([PLAN, PRESS, DONE], "stop");
  expect(r.asked).toHaveLength(1);
  expect(r.pressed).toEqual([]);
  expect(r.r.ok).toBe(false);
  expect(r.r.text).toContain("맥 암호");
  expect(r.r.history.some((h) => h.act === "맥 암호")).toBe(false);
});

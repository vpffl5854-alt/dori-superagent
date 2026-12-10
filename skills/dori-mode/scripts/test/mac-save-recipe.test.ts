import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoriConfig } from "../src/config.ts";
import { saveRecipe } from "../src/mac-do.ts";
import { learnedFor } from "../src/mac-learn.ts";
import type { GoalResult } from "../src/mac-goal.ts";

const ASK = "안녕 메시지로 보내";
const ANSWER = "recipient 안녕 메시지로 보내";
const recipe = { app: "메시지", steps: ["보내기"] };
const config = { stateDir: join(mkdtempSync(join(tmpdir(), "mac-save-")), "state") } as unknown as DoriConfig;
const learned = () =>
  JSON.parse(readFileSync(join(config.stateDir, "mac", "learned.json"), "utf8")) as Record<
    string,
    { asked?: string; missing?: string[] }
  >;

test("doGoal's save path: the answering run is keyed to the ask, so the words that lacked the value never replay", () => {
  const g: GoalResult = { ok: true, text: "보냈어요", history: [], tiers: [], held: false, recipe };
  saveRecipe(config, ANSWER, g, { recipe, asked: ASK, missing: ["recipient"] });
  const saved = learned();
  expect(Object.keys(saved)).toEqual(["안녕메시지로보내 # recipient"]);
  expect(learnedFor(saved as never, ASK)).toBeUndefined();
  expect(learnedFor(saved as never, ANSWER)?.missing).toEqual(["recipient"]);
  expect(learnedFor(saved as never, "recipient2 안녕 메시지로 보내")).toBeUndefined();
});

test("doGoal's save path: a goal that lacked nothing is saved, and replays, under its own words", () => {
  const g: GoalResult = { ok: true, text: "6을 눌렀어요", history: [], tiers: [], held: false, recipe };
  saveRecipe(config, "계산기에 6", g, undefined);
  const saved = learned();
  expect(saved["계산기에6"]?.missing).toBeUndefined();
  expect(learnedFor(saved as never, "계산기에 6")?.recipe).toEqual(recipe);
});

test("a failed run is not saved", () => {
  const before = Object.keys(learned()).length;
  saveRecipe(
    config,
    "메모 지워줘",
    { ok: false, text: "안 됨", history: [], tiers: [], held: false, recipe },
    undefined,
  );
  expect(Object.keys(learned()).length).toBe(before);
});

import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoriConfig } from "../src/config.ts";
import { saveRecipe } from "../src/mac-do.ts";
import { learnedFor } from "../src/mac-learn.ts";

const ASK = "안녕 메시지로 보내";
const ANSWER = "김철수에게 안녕 메시지로 보내";
const recipe = { app: "메시지", steps: ["6"] };
const config = { stateDir: join(mkdtempSync(join(tmpdir(), "mac-save-")), "state") } as unknown as DoriConfig;
const learned = () =>
  JSON.parse(readFileSync(join(config.stateDir, "mac", "learned.json"), "utf8")) as Record<string, { asked?: string }>;

test("doGoal's save path: an answering run is keyed to its own words, so the words that asked never replay", () => {
  saveRecipe(config, ANSWER, { ok: true, text: "", history: [], tiers: [], held: false, recipe }, ASK);
  const saved = learned();
  expect(Object.keys(saved)).toEqual(["김철수에게안녕메시지로보내"]);
  expect(learnedFor(saved as never, ASK)).toBeUndefined();
  expect(learnedFor(saved as never, "이영희에게 안녕 메시지로 보내")).toBeUndefined();
  expect(learnedFor(saved as never, ANSWER)?.recipe).toEqual(recipe);
});

test("doGoal's save path: a goal that lacked nothing is saved, and replays, under its own words", () => {
  saveRecipe(config, "계산기에 6", { ok: true, text: "", history: [], tiers: [], held: false, recipe }, undefined);
  const saved = learned();
  expect(saved["계산기에6"]?.asked).toBeUndefined();
  expect(learnedFor(saved as never, "계산기에 6")?.recipe).toEqual(recipe);
});

test("a failed run is not saved", () => {
  const before = Object.keys(learned()).length;
  saveRecipe(config, "메모 지워줘", { ok: false, text: "", history: [], tiers: [], held: false, recipe }, undefined);
  expect(Object.keys(learned()).length).toBe(before);
});

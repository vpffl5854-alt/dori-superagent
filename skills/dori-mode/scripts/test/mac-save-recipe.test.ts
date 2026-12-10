import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoriConfig } from "../src/config.ts";
import { saveRecipe } from "../src/mac-do.ts";
import { learnedFor } from "../src/mac-learn.ts";

const recipe = { app: "메시지", steps: ["6"] };
const config = { stateDir: join(mkdtempSync(join(tmpdir(), "mac-save-")), "state") } as unknown as DoriConfig;
const learned = () =>
  JSON.parse(readFileSync(join(config.stateDir, "mac", "learned.json"), "utf8")) as Record<string, unknown>;

test("doGoal's save path keys a success on its own words, and only that sentence replays", () => {
  saveRecipe(config, "김철수에게 안녕 메시지로 보내", {
    ok: true,
    text: "",
    history: [],
    tiers: [],
    held: false,
    recipe,
  });
  const saved = learned();
  expect(Object.keys(saved)).toEqual(["김철수에게안녕메시지로보내"]);
  expect(learnedFor(saved as never, "김철수에게 안녕 메시지로 보내")).toEqual(recipe);
  expect(learnedFor(saved as never, "안녕 메시지로 보내")).toBeUndefined();
  expect(learnedFor(saved as never, "이영희에게 안녕 메시지로 보내")).toBeUndefined();
});

test("a failed run is not saved", () => {
  const before = Object.keys(learned()).length;
  saveRecipe(config, "메모 지워줘", { ok: false, text: "", history: [], tiers: [], held: false, recipe });
  expect(Object.keys(learned()).length).toBe(before);
});

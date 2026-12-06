/** The two shell-facing pieces of `dori eval/deploy` that a fake cannot stand in for: the reply hook and the restart rule. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { replyInto } from "../src/cli-eval.ts";
import { classifyRestart } from "../src/deploy-restart.ts";
import { run } from "../src/run.ts";
import { withState } from "./channel-fakes.ts";

test("the 맥손 reply hook writes the last argument it is handed (the answer), photo or not", () =>
  withState(async (dir) => {
    const out = join(dir, "answer.txt");
    expect((await run([...replyInto(out), "맥 작업 끝: GeekNews"])).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("맥 작업 끝: GeekNews");
    expect((await run([...replyInto(out), "--photo", "/tmp/x.png", "사진과 답"])).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("사진과 답");
  }));

test("a restarted label counts; one this Mac lacks or the owner disabled is left out; anything else is stuck", () => {
  const disabled = '{\n\t"com.dori.er" => disabled\n\t"com.dori.duty" => enabled\n}';
  expect(classifyRestart("com.dori.duty", 0, 0, disabled)).toBe("restarted");
  expect(classifyRestart("com.dori.gone", 113, 113, disabled)).toBe("left-out");
  expect(classifyRestart("com.dori.er", 5, 0, disabled)).toBe("left-out");
  expect(classifyRestart("com.dori.duty", 5, 0, disabled)).toBe("stuck");
});

/** The two shell-facing pieces of `dori eval/deploy` that a fake cannot stand in for: the reply hook and the restart rule. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseArgs } from "node:util";

import { backgroundArgv, deployOptions, flagOn } from "../src/cli-eval.ts";
import { replyInto } from "../src/eval-macson.ts";
import { applyUpstream } from "../src/cli-upstream.ts";
import type { Ran, Runner } from "../src/run.ts";
import { classifyRestart, refusalForTest } from "../src/deploy-restart.ts";
import { run } from "../src/run.ts";
import { withState } from "./channel-fakes.ts";

test("the 맥손 reply hook writes the last argument it is handed (the answer), photo or not", () =>
  withState(async (dir) => {
    const out = join(dir, "answer.txt");
    expect((await run([...replyInto(out), "맥 작업 끝: GeekNews"])).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("맥 작업 끝: GeekNews");
    expect((await run([...replyInto(out), "--photo", "/tmp/x.png", "사진과 답"])).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("사진과 답");
    // The report is one argument with line breaks in it; every line lands, step list included.
    const report = "맥 작업 끝: 목표\nGeekNews\n한 일:\n1. 사파리 탭: open https://news.hada.io/ → ok\n모델: x";
    expect((await run([...replyInto(out), "--photo", "/tmp/x.png", report])).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(report);
  }));

test("a restarted label counts; one this Mac lacks or the owner disabled is left out; anything else is stuck", () => {
  const disabled = '{\n\t"com.dori.er" => disabled\n\t"com.dori.duty" => enabled\n}';
  expect(classifyRestart("com.dori.duty", 0, 0, disabled)).toBe("restarted");
  expect(classifyRestart("com.dori.gone", 113, 113, disabled)).toBe("left-out");
  expect(classifyRestart("com.dori.er", 5, 0, disabled)).toBe("left-out");
  expect(classifyRestart("com.dori.duty", 5, 0, disabled)).toBe("stuck");
});

// The live deploy never went to the background: parseArgs in strict:false mode hands "--background true" over as the
// string "true", which `=== true` missed, so the run sat in the caller's foreground and the lane lost its result.
test('--background counts whether the flag parsed as true or as the string "true"', () => {
  expect(flagOn(true)).toBe(true);
  expect(flagOn("true")).toBe(true);
  expect(flagOn(undefined)).toBe(false);
  expect(flagOn("false")).toBe(false);
  expect(flagOn(["true", false])).toBe(false);
});

// The PR's own claim: --force re-checks a tip that is already checked out. That only holds if the parsed flag reaches
// deploy()'s options. Measured 2026-12-10 on this Bun (1.4.5): strict:false parseArgs already hands a boolean true, so
// `flagOn` is the belt for the older string form (`--background` hit it on 2026-12-07), and this pins the wiring either way.
test("--force and --no-eval reach deployOptions from what parseArgs actually parses", () => {
  const options = { force: { type: "boolean" as const }, "no-eval": { type: "boolean" as const } };
  const parse = (argv: string[]) => parseArgs({ args: argv, options, allowPositionals: true, strict: false }).values;
  const cfg = { stateDir: "/s", liveRepo: "/r" } as Parameters<typeof deployOptions>[1];
  const fx = { remote: "https://x/r.git", branch: "main" };
  expect(flagOn(parse(["--force"])["force"])).toBe(true);
  expect(deployOptions(parse(["--force"]), cfg, fx).force).toBe(true);
  expect(deployOptions(parse(["--force", "true"]), cfg, fx).force).toBe(true);
  expect(deployOptions(parse(["--no-eval"]), cfg, fx).evaluate).toBe(false);
  const none = deployOptions(parse([]), cfg, fx);
  expect([none.force, none.evaluate]).toEqual([false, true]);
});

// The guard that keeps a test from closing the owner's live 맥손 tab (2026-12-10: a probe with the real HOME did).
test("driving the app is refused under the test runner unless HOME is a temp dir", () => {
  const temp = "/var/folders/x/tmp";
  expect(refusalForTest({ NODE_ENV: "test", HOME: "/Users/someone" }, temp)).toContain("refusing to drive");
  expect(refusalForTest({ NODE_ENV: "test", HOME: temp + "/dori-1" }, temp)).toBeUndefined();
  expect(refusalForTest({ NODE_ENV: "production", HOME: "/Users/someone" }, temp)).toBeUndefined();
});

test("the background deploy reruns the same command without --background, keeping its other flags", () => {
  expect(backgroundArgv(["/bun", "/x/cli.ts", "deploy", "--background", "--force"])).toEqual([
    "/x/cli.ts",
    "deploy",
    "--force",
  ]);
});

test("upstream apply pushes the sync branch onto the deploy branch, then starts the deploy; a refused push stops", async () => {
  const calls: string[][] = [];
  const runner =
    (push: number): Runner =>
    async (argv) => {
      calls.push([...argv]);
      const r: Ran = { code: argv.includes("push") ? push : 0, out: "", err: "rejected" };
      return r;
    };
  expect(await applyUpstream("upstream-ab", "mine", "main", runner(0))).toContain("UPSTREAM_APPLIED");
  expect(calls[0]?.slice(-2)).toEqual(["mine", "upstream-ab:main"]);
  expect(calls[1]?.slice(-2)).toEqual(["deploy", "--background"]);
  calls.length = 0;
  expect(await applyUpstream("upstream-ab", "mine", "main", runner(1))).toContain("UPSTREAM_APPLY_FAILED");
  expect(calls).toHaveLength(1);
});

test("the 맥손 tab pattern matches every documented way it is launched, and nothing else", async () => {
  const { MAC_SERVE } = await import("../src/deploy-restart.ts");
  const re = new RegExp(MAC_SERVE);
  for (const cmd of [
    "/Users/x/.bun/bin/bun /x/src/cli.ts mac serve",
    "bun /x/bin/dori.js mac serve",
    "/Users/x/.bun/bin/bun run /x/src/cli.ts mac serve",
  ])
    expect(re.test(cmd)).toBe(true);
  expect(re.test("/Users/x/.bun/bin/bun /x/src/cli.ts mac serve --help")).toBe(false);
  expect(re.test("bun /x/src/cli.ts mac selftest")).toBe(false);
  expect(re.test("/Users/x/.local/bin/hc send t75 cd '/Users/x/.dori-superagent' && dori-skill mac serve")).toBe(false);
});

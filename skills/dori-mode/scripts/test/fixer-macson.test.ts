/** A 맥손 task's failure is fixed in 맥손's own repository: its checkout, its remote, its PR (#112 review). */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { decideFix } from "../src/cli-fixer-decide.ts";
import { type DoriConfig, defaultConfig } from "../src/config.ts";
import { selfBrief } from "../src/fixer.ts";
import { fixPlace } from "../src/fixer-places.ts";
import type { Ran, Runner } from "../src/run.ts";
import { withState } from "./channel-fakes.ts";

const dori = { live: "/live", remote: "mine", branch: "discord-lane-answer", repo: "vpffl5854-alt/dori-superagent" };

test("fixPlace: a 맥손 fault goes to 맥손's checkout, origin/main and its repository; any other stays here", () => {
  const config = {} as DoriConfig;
  expect(fixPlace(config, dori, "macson", "/Users/x/macson")).toEqual({
    dir: "/Users/x/macson",
    remote: "origin",
    branch: "main",
    repo: "vpffl5854-alt/macson",
  });
  expect(fixPlace({ macson: { repo: "o/m" } } as unknown as DoriConfig, dori, "macson", "/m").repo).toBe("o/m");
  expect(fixPlace(config, dori, undefined, "/m")).toEqual({
    dir: "/live",
    remote: "mine",
    branch: "discord-lane-answer",
    repo: "vpffl5854-alt/dori-superagent",
  });
});

test("the self brief pushes to the place's remote and opens the PR on its branch", () => {
  const b = selfBrief(
    { sig: "mac: x", source: "맥손 history.jsonl", count: 1, evidence: ["goal: 계산기"], place: "macson" },
    {
      key: "fix-self-1",
      worktree: "/w",
      branch: "fix/fix-self-1",
      base: "origin/main",
      repo: "vpffl5854-alt/macson",
      live: "/Users/x/macson",
      resultPath: "/r.json",
      remote: "origin",
    },
  );
  expect(b).toContain("push the branch to remote origin");
  expect(b).toContain("gh pr create --repo vpffl5854-alt/macson --base main --head fix/fix-self-1");
});

test("합치기 on a 맥손 fix asks gh about 맥손's repository, not Dori's", () =>
  withState(async (dir) => {
    const config = {
      ...defaultConfig(dir),
      stateDir: join(dir, "state"),
      incidents: { harness: ["dori"] },
    } as DoriConfig;
    mkdirSync(join(dir, "state", "fixer"), { recursive: true });
    writeFileSync(
      join(dir, "state", "fixer", "fix-1.json"),
      JSON.stringify({ kind: "self", summary: "고침", pr: "https://github.com/vpffl5854-alt/macson/pull/3" }),
    );
    const calls: string[][] = [];
    const run: Runner = async (argv): Promise<Ran> => {
      calls.push([...argv]);
      return { code: 0, out: "", err: "" };
    };
    expect((await decideFix(config, "fix-1", true, run)).deploy).toBe(true);
    const gh = calls.filter((a) => a[0] === "gh");
    expect(gh.length).toBeGreaterThan(0);
    for (const a of gh) expect(a[a.indexOf("--repo") + 1]).toBe("vpffl5854-alt/macson");
  }));

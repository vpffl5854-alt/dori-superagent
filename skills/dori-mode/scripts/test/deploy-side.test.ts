/** The deploy takes 맥손's repository with the live checkout: proven by the same check, given back together. */
import { expect, test } from "bun:test";

import { type DeploySide, gitSide, type SidePlan } from "../src/deploy-side.ts";
import type { EvalResult } from "../src/live-eval.ts";
import type { Ran } from "../src/run.ts";
import { go, NEW, OLD, rig } from "./deploy-gate-rig.ts";

const MOLD = "c".repeat(40);
const MNEW = "d".repeat(40);
const head: EvalResult[] = [{ name: "맥손 머리", status: "pass", detail: "", ms: 1 }];
const failed: EvalResult[] = [{ name: "맥손 머리", status: "fail", detail: "x", ms: 1 }];

const side = (o: { plan?: SidePlan; take?: string; back?: string; files?: string[]; head?: string } = {}) => {
  const did: string[] = [];
  const files = o.files ?? ["macson/src/mac-do.ts"];
  const s: DeploySide = {
    name: "맥손",
    plan: async () => o.plan ?? { from: MOLD, to: MNEW, files },
    files: async () => files,
    head: async () => o.head ?? MNEW,
    take: async (to) => {
      did.push(`take ${to.slice(0, 1)}`);
      return o.take;
    },
    back: async (from) => {
      did.push(`back ${from.slice(0, 1)}`);
      return o.back;
    },
  };
  return { s, did };
};

test("only 맥손 moved: taken without a live merge, and kept once 맥손 머리 passes", async () => {
  const m = side();
  const r = rig({ tip: OLD, results: head, side: m.s });
  expect((await go(r)).outcome).toBe("deployed");
  expect(m.did).toEqual(["take d"]);
  expect(r.git.some((a) => a[0] === "merge")).toBe(false);
  expect(r.told[0]).toContain("맥손 ccccccc → ddddddd");
  expect(r.state.get("deploy-pending-side")).toBe("");
});

test("a 맥손 change must pass 맥손 머리: another scenario passing is not proof", async () => {
  const m = side();
  const r = rig({ tip: OLD, side: m.s, results: [{ name: "도리톡", status: "pass", detail: "", ms: 1 }] });
  expect((await go(r)).outcome).toBe("rolled-back");
  expect(m.did).toEqual(["take d", "back c"]);
});

test("a failed check gives both back; the pair is blocked, not the live tip alone", async () => {
  const m = side();
  const r = rig({ results: failed, side: m.s });
  expect((await go(r)).outcome).toBe("rolled-back");
  expect(m.did).toEqual(["take d", "back c"]);
  expect(r.head()).toBe(OLD);
  expect(r.state.get("deploy-blocked")).toBe(`${NEW}+${MNEW}`);
  expect((await go(rig({ results: failed, side: side().s, blocked: `${NEW}+${MNEW}` }))).outcome).toBe("blocked");
  expect((await go(rig({ results: head, blocked: `${NEW}+${MNEW}` }))).outcome).toBe("deployed");
});

test("맥손's repository edited, off main or ahead: the deploy stops before touching either", async () => {
  const m = side({ plan: { why: "손댄 파일이 있음: src/mac.ts" } });
  const r = rig({ side: m.s });
  expect((await go(r)).outcome).toBe("unsafe");
  expect(r.told[0]).toContain("맥손 저장소 — 손댄 파일이 있음");
  expect(r.git.some((a) => a[0] === "merge")).toBe(false);
  expect(m.did).toEqual([]);
});

test("맥손 that will not fast-forward after the live merge: the live one goes back, nothing restarts", async () => {
  const m = side({ take: "not possible to fast-forward" });
  const r = rig({ side: m.s });
  expect((await go(r)).outcome).toBe("not-ff");
  expect(r.head()).toBe(OLD);
  expect(r.restarts()).toBe(0);
  expect(r.state.get("deploy-pending")).toBe("");
  expect(r.state.get("deploy-pending-side")).toBe(`${MOLD} ${MNEW}`);
  expect(r.told[0]).toContain("맥손 저장소: not possible");
});

test("맥손 that cannot go back: the live one stays too, and both are checked again next time", async () => {
  const m = side({ back: "지금 eeeeeee" });
  const r = rig({ results: failed, side: m.s });
  expect((await go(r)).outcome).toBe("rollback-failed");
  expect(r.head()).toBe(NEW);
  expect(r.told[0]).toContain("맥손 저장소: 지금 eeeeeee");
  expect(r.state.get("deploy-pending-side")).toBe(`${MOLD} ${MNEW}`);
  expect(r.state.get("deploy-pending")).toBe(`${OLD} ${NEW}`);
});

test("a run that died with 맥손's move untested checks it now, and gives it back if it fails", async () => {
  const m = side();
  const r = rig({ tip: OLD, results: failed, side: m.s });
  r.state.set("deploy-pending-side", `${MOLD} ${MNEW}`);
  expect((await go(r)).outcome).toBe("rolled-back");
  expect(m.did).toEqual(["back c"]);
});

test("맥손's Safari extension, which the deploy does not rebuild, waits for the owner's --force", async () => {
  const m = side({ files: ["macson/safari-ext/ext/content.js"] });
  expect((await go(rig({ tip: OLD, side: m.s }))).outcome).toBe("needs-check");
  expect(m.did).toEqual([]);
});

const fakeGit = (
  o: {
    dirty?: string;
    ahead?: boolean;
    head?: string;
    diffFails?: boolean;
    install?: string;
    fetchFails?: boolean;
  } = {},
) => {
  const ran: string[][] = [];
  const ok = (out = ""): Ran => ({ code: 0, out, err: "" });
  const git = async (args: readonly string[]): Promise<Ran> => {
    ran.push([...args]);
    if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return ok("main");
    if (args[0] === "status") return ok(o.dirty ?? "");
    if (args[0] === "fetch" && o.fetchFails) return { code: 128, out: "", err: "Authentication failed" };
    if (args[0] === "rev-parse") return ok(args[1] === "HEAD" ? (o.head ?? MOLD) : MNEW);
    if (args[0] === "diff" && args[1] === "--quiet") return { code: 1, out: "", err: "" };
    if (args[0] === "diff")
      return o.diffFails ? { code: 128, out: "", err: "bad object" } : ok("src/mac-do.ts\nREADME.md");
    if (args[0] === "merge-base") return o.ahead ? { code: 1, out: "", err: "" } : ok();
    return ok();
  };
  const install = async () => {
    ran.push(["install"]);
    return o.install;
  };
  return { ran, side: gitSide({ name: "맥손", git, remote: "origin", branch: "main", prefix: "macson/", install }) };
};

test("gitSide: the files come under macson/; an edited or ahead checkout is refused; back only from where it went", async () => {
  expect(await fakeGit().side.plan()).toEqual({
    from: MOLD,
    to: MNEW,
    files: ["macson/src/mac-do.ts", "macson/README.md"],
  });
  expect(await fakeGit({ dirty: " M src/mac.ts" }).side.plan()).toEqual({ why: expect.stringContaining("손댄 파일") });
  expect(await fakeGit({ ahead: true }).side.plan()).toEqual({
    why: expect.stringContaining("origin/main 에 없는 커밋"),
  });
  const moved = fakeGit({ head: "e".repeat(40) });
  expect(await moved.side.back(MOLD, MNEW)).toBe("지금 eeeeeee");
  expect(moved.ran.some((a) => a[0] === "reset")).toBe(false);
  const there = fakeGit({ head: MNEW });
  expect(await there.side.back(MOLD, MNEW)).toBeUndefined();
  expect(there.ran.at(-2)).toEqual(["reset", "--hard", MOLD]);
});

test("the area patterns know 맥손's repository and 슈퍼도리's hand-off to it", async () => {
  const { requiredScenarios } = await import("../src/deploy-areas.ts");
  for (const f of ["macson/src/mac-do.ts", "macson/README.md", "skills/dori-mode/scripts/src/macson.ts"])
    expect(requiredScenarios([f]).has("맥손 머리")).toBe(true);
  for (const f of ["skills/dori-mode/scripts/src/eval-macson.ts", "skills/dori-mode/scripts/src/macson-contract.ts"])
    expect(requiredScenarios([f]).has("맥손 머리")).toBe(true);
  expect(requiredScenarios(["macson/safari-ext/ext/content.js"]).has("사파리 확장")).toBe(true);
});

test("review LOWs: a same-tree live tip with 맥손 blocked is blocked; a 맥손 never moved counts as already back", async () => {
  const r = rig({ sameTree: true, side: side().s, blocked: `${OLD}+${MNEW}` });
  expect((await go(r)).outcome).toBe("blocked");
  const m = side();
  const failedOnce = rig({ sameTree: true, results: failed, side: m.s });
  expect((await go(failedOnce)).outcome).toBe("rolled-back");
  expect(failedOnce.state.get("deploy-blocked")).toBe(`${OLD}+${MNEW}`);
  const never = fakeGit({ head: MOLD });
  expect(await never.side.back(MOLD, MNEW)).toBeUndefined();
  expect(never.ran.some((a) => a[0] === "reset")).toBe(false);
});

test("gitSide installs 맥손's packages after it moves either way; a diff it cannot read keeps 맥손 머리 required", async () => {
  const g = fakeGit({ head: MNEW });
  expect(await g.side.take(MNEW)).toBeUndefined();
  expect(g.ran.at(-1)).toEqual(["install"]);
  expect(await g.side.back(MOLD, MNEW)).toBeUndefined();
  expect(g.ran.slice(-2)).toEqual([["reset", "--hard", MOLD], ["install"]]);
  expect(await fakeGit({ install: "lock" }).side.take(MNEW)).toBe("패키지 설치 실패: lock");
  const { requiredScenarios } = await import("../src/deploy-areas.ts");
  const files = await fakeGit({ diffFails: true }).side.files(MOLD, MNEW);
  expect(requiredScenarios(files).has("맥손 머리")).toBe(true);
});

test("a 맥손 mark that never moved is dropped, and the deploy goes on as usual; a take that fails installing goes back", async () => {
  const m = side({ head: MOLD, plan: { from: MOLD, to: MOLD, files: [] } });
  const r = rig({ side: m.s });
  r.state.set("deploy-pending-side", `${MOLD} ${MNEW}`);
  expect((await go(r)).outcome).toBe("deployed");
  expect(m.did).toEqual([]);
  expect(r.told[0]).not.toContain("맥손 ccccccc");
  const g = fakeGit({ install: "lock" });
  expect(await g.side.take(MNEW)).toBe("패키지 설치 실패: lock");
  expect(g.ran.slice(-3)).toEqual([["install"], ["reset", "--hard", MOLD], ["install"]]);
});

test("맥손's remote out of reach holds up nothing: nothing new from it this time", async () => {
  expect(await fakeGit({ fetchFails: true }).side.plan()).toEqual({ from: MOLD, to: MOLD, files: [] });
});

test("#112 LOWs: a live-only block holds while 맥손 moves too; a 맥손 checkout git cannot read is refused, not thrown", async () => {
  const m = side();
  const r = rig({ side: m.s, blocked: NEW });
  expect((await go(r)).outcome).toBe("blocked");
  expect(r.told[0]).toContain("맥손만 고쳐서는 안 풀려요");
  expect(m.did).toEqual([]);
  const broken = side();
  const s: DeploySide = {
    ...broken.s,
    head: async () => {
      throw new Error("git rev-parse HEAD: not a git repository");
    },
  };
  const b = rig({ side: s });
  b.state.set("deploy-pending-side", `${MOLD} ${MNEW}`);
  b.state.set("deploy-pending", `${OLD} ${OLD}`);
  const out = await go(b);
  expect(out.outcome).toBe("unsafe");
  expect(b.told[0]).toContain("맥손 저장소 — 확인 실패: git rev-parse HEAD");
  expect(b.told[0]).toContain("시험이 안 끝난 코드예요");
  expect(broken.did).toEqual([]);
});

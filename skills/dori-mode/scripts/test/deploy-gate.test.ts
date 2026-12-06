/** The deploy gate against a fake git: new code stays only when the live check passes, else the old commit comes back. */
import { expect, test } from "bun:test";

import { type DeployDeps, deploy } from "../src/deploy-gate.ts";
import type { EvalResult } from "../src/live-eval.ts";
import type { Ran } from "../src/run.ts";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const ok = (out = ""): Ran => ({ code: 0, out, err: "" });

const rig = (
  o: { tip?: string; ff?: Ran; results?: EvalResult[]; stuck?: string[]; movedTo?: string; blocked?: string } = {},
) => {
  let head = OLD;
  const git: string[][] = [];
  const told: string[] = [];
  const state = new Map<string, string>(o.blocked ? [["deploy-blocked", o.blocked]] : []);
  let restarts = 0;
  const deps: DeployDeps = {
    git: async (args) => {
      git.push([...args]);
      if (args[0] === "rev-parse") return ok(args[1] === "HEAD" ? head : (o.tip ?? NEW));
      if (args[0] === "merge") {
        if (o.ff && o.ff.code !== 0) return o.ff;
        head = o.tip ?? NEW;
        if (o.movedTo) head = o.movedTo;
        return ok();
      }
      if (args[0] === "reset") head = args[2] ?? head;
      return ok();
    },
    restart: async () => {
      restarts++;
      return o.stuck ?? [];
    },
    settle: async () => undefined,
    evaluate: async () => o.results ?? [{ name: "도리톡", status: "pass", detail: "ok", ms: 1000 }],
    tell: async (t) => void told.push(t),
    state: { read: (n) => state.get(n), write: (n, v) => void state.set(n, v) },
  };
  return { deps, git, told, state, head: () => head, restarts: () => restarts };
};

const go = (r: ReturnType<typeof rig>, force = false) => deploy(r.deps, { remote: "mine", branch: "main", force });

test("nothing new on the branch: no restart, no check, nothing said", async () => {
  const r = rig({ tip: OLD });
  expect((await go(r)).outcome).toBe("nothing");
  expect(r.restarts()).toBe(0);
  expect(r.told).toEqual([]);
});

test("new code that passes the check stays, and the owner hears it with every scenario line", async () => {
  const r = rig();
  expect((await go(r)).outcome).toBe("deployed");
  expect(r.head()).toBe(NEW);
  expect(r.restarts()).toBe(1);
  expect(r.told[0]).toContain("시험 통과");
  expect(r.told[0]).toContain("통과 도리톡");
});

test("a failing scenario puts the old commit back, restarts on it, and blocks that tip", async () => {
  const r = rig({ results: [{ name: "디코도리", status: "fail", detail: "답 없음", ms: 600_000 }] });
  expect((await go(r)).outcome).toBe("rolled-back");
  expect(r.head()).toBe(OLD);
  expect(r.git).toContainEqual(["reset", "--hard", OLD]);
  expect(r.restarts()).toBe(2);
  expect(r.state.get("deploy-blocked")).toBe(NEW);
  expect(r.told[0]).toContain("되돌렸어요");
  expect(r.told[0]).toContain("실패 디코도리");
});

test("a skipped scenario does not roll back; a service that will not restart does", async () => {
  expect((await go(rig({ results: [{ name: "디코도리", status: "skip", detail: "권한", ms: 0 }] }))).outcome).toBe(
    "deployed",
  );
  expect((await go(rig({ stuck: ["com.dori.duty"] }))).outcome).toBe("rolled-back");
});

test("a tip that failed before is not taken again until the branch moves, unless forced", async () => {
  const r = rig({ blocked: NEW });
  expect((await go(r)).outcome).toBe("blocked");
  expect(r.head()).toBe(OLD);
  expect((await go(rig({ blocked: NEW }), true)).outcome).toBe("deployed");
});

test("a checkout someone moved during the check is left alone and the owner is told", async () => {
  const r = rig({ movedTo: "c".repeat(40), results: [{ name: "도리톡", status: "fail", detail: "x", ms: 1 }] });
  expect((await go(r)).outcome).toBe("rollback-failed");
  expect(r.git.some((a) => a[0] === "reset")).toBe(false);
  expect(r.told[0]).toContain("되돌리지 못했어요");
});

test("a branch that cannot fast-forward is reported and nothing restarts", async () => {
  const r = rig({ ff: { code: 128, out: "", err: "Not possible to fast-forward" } });
  expect((await go(r)).outcome).toBe("not-ff");
  expect(r.restarts()).toBe(0);
  expect(r.told[0]).toContain("못 받았어요");
});

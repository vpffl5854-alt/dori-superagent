import { describe, expect, test } from "bun:test";
import { backlogApprove, backlogDecide, backlogDrop } from "../src/backlog.ts";
import { ready, report, startLane } from "../src/lanes.ts";
import { summary } from "../src/loop.ts";
import { setup } from "./loop-setup.ts";
import type { Lane } from "../src/store-types.ts";

const ASK = "lane dropped; reopen it, fix the brief, or drop the item?";
const FIND = "레인이 dropped 라 멈췄다 (running 아님)";

async function asked(s: ReturnType<typeof setup>) {
  s.add("item-a");
  await s.tick({ maxStarts: 1 });
  const lane = s.d.store.lane("item-a")!;
  s.w.forgetPane(lane.paneId);
  s.d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
  await s.tick({ maxLanes: 3, maxStarts: 2 });
}

describe("a dropped lane", () => {
  test("asks about its running item, which waits instead of restarting", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    const run = await tick({ maxLanes: 3, maxStarts: 2 });

    expect(run.started).toEqual([]);
    expect(run.synced).toEqual([]);
    expect(run.findings).toContain(`item-a 는 ${FIND}`);
    expect(run.asked[0]).toStartWith(`[DECIDE item-a] ${ASK}`);
    expect(d.store.item("item-a")).toMatchObject({ status: "open", attempts: 0, decision: ASK });
    expect(d.store.lane("item-a")!.status as string).toBe("dropped");

    backlogApprove(d, "item-a", "approved in 도리방");
    expect(d.store.item("item-a")!.status).toBe("approved");
    expect(d.store.item("item-a")!.decision).toBeUndefined();
  });

  test("answering it with a decide opens the item, and the next run starts it in a fresh lane", async () => {
    const s = setup();
    await asked(s);
    expect(s.d.store.item("item-a")).toMatchObject({ status: "open", decision: ASK });

    backlogDecide(s.d, "item-a", "re-brief it");

    expect(s.d.store.item("item-a")).toMatchObject({ status: "open", attempts: 0, startFailures: 0 });
    expect(s.d.store.item("item-a")!.decision).toBeUndefined();
    expect(s.d.store.item("item-a")!.askedAt).toBeUndefined();
    expect(s.d.store.item("item-a")!.remindedAt).toBeUndefined();
    const run = await s.tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual(["item-a (p5)"]);
    expect(s.d.store.lane("item-a")!.status).toBe("working");
  });

  test("answering it with a drop closes the item and no run starts it", async () => {
    const s = setup();
    await asked(s);

    backlogDrop(s.d, "item-a");

    expect(s.d.store.item("item-a")).toMatchObject({ status: "dropped" });
    expect(s.d.store.item("item-a")!.decision).toBeUndefined();
    expect((await s.tick({ maxLanes: 3, maxStarts: 2 })).started).toEqual([]);
  });

  test("an approve after the question starts the item", async () => {
    const s = setup();
    await asked(s);

    backlogApprove(s.d, "item-a", "approved in 도리방");

    expect(s.d.store.item("item-a")).toMatchObject({ status: "approved" });
    expect(s.d.store.item("item-a")!.decision).toBeUndefined();
    const run = await s.tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual(["item-a (p5)"]);
  });

  test("a dropped lane asks about an approved running item too, and the answer starts it", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    const yes = d.store.item("item-a")!;
    yes.log.push({ at: d.now(), kind: "approve", text: "approved in 도리방" });
    d.store.saveItem({ ...yes, status: "running" });
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual([]);
    expect(d.store.item("item-a")).toMatchObject({ status: "open", decision: ASK });

    backlogApprove(d, "item-a", "approved in 도리방");
    expect((await tick({ maxLanes: 3, maxStarts: 2, force: true })).started).toEqual(["item-a (p5)"]);
    expect(d.store.lane("item-a")!.status).toBe("working");
  });

  test("is not asked again once it has an answer waiting", async () => {
    const s = setup();
    await asked(s);
    const run = await s.tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual([]);
    expect(run.asked).toEqual([]);
    expect(s.d.store.item("item-a")!.decision).toBe(ASK);
  });

  test("a closed source issue drops the item and takes its pending question away", async () => {
    const closed = JSON.stringify({ state: "CLOSED" });
    const s = setup({
      exec: (inner) => async (cmd, argv) => (cmd === "gh" ? { code: 0, stdout: closed, stderr: "" } : inner(cmd, argv)),
    });
    s.add("item-a", { decision: "which scope?", source: "acme/app#4" });
    s.d.store.saveItem({ ...s.d.store.item("item-a")!, askedAt: s.d.now(), remindedAt: s.d.now() });

    const run = await s.tick({ maxLanes: 0 });

    expect(s.d.store.item("item-a")!.status).toBe("dropped");
    expect(s.d.store.item("item-a")!.decision).toBeUndefined();
    expect(s.d.store.item("item-a")!.askedAt).toBeUndefined();
    expect(s.d.store.item("item-a")!.remindedAt).toBeUndefined();
    expect(run.asked).toEqual([]);
  });

  test("still takes a report and a READY", async () => {
    const { d, brief } = setup();
    const lane = await startLane(d, "late", brief, { group: "w1" });
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    await report(d, "late", "finishing anyway", "working");
    expect(d.store.lane("late")).toMatchObject({ status: "working" });

    d.store.saveLane({ ...d.store.lane("late")!, status: "dropped" } as unknown as Lane);
    await ready(d, "late", "done", ["https://example.com/pr/1"]);
    expect(d.store.lane("late")!.status).toBe("ready");
  });

  test("a reopened item starts in a fresh lane over it, closing the old session", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual(["item-a (p5)"]);
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(true);
  });
});

describe("a blocked lane", () => {
  test("keeps its item running and names it on every run", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    d.store.saveLane({ ...d.store.lane("item-a")!, status: "blocked" } as unknown as Lane);
    const run = await tick({ maxStarts: 0 });
    expect(run.findings).toContain("item-a 는 running 인데 레인이 blocked 다 (사람 결정 대기)");
    expect(d.store.item("item-a")).toMatchObject({ status: "running", attempts: 0 });
    expect(summary(run)).toContain("(kept running: item-a)");
    expect(w.panes.size).toBeGreaterThan(0);
  });
});

describe("the hourly loop's lock", () => {
  test("a stopped tick takes no lock, so the next tick still runs", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    d.store.setStop(d.now(), "paused");
    expect((await tick({ maxLanes: 3 })).skipped).toContain("stopped");
    d.store.clearStop();
    const run = await tick({ maxLanes: 3, force: true });
    expect(run.started).toEqual(["item-a (p5)"]);
  });
});

describe("a finished, stuck or unreadable lane", () => {
  test("a session the probe cannot read (unknown) is left alone, and the overwrite goes ahead", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "done", brief, { group: "w1" });
    w.addPane(lane.paneId, "unknown");
    w.forgetPane(lane.paneId);
    w.addPane(lane.paneId, "unknown");
    d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);

    const fresh = await startLane(d, "done", brief, { group: "w1" });
    expect(fresh.status).toBe("working");
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });
  test("is not written over: startLane refuses it and says a person is waiting", async () => {
    const { d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);
    await expect(startLane(d, "paused", brief, { group: "w1" })).rejects.toThrow(/is blocked waiting on a person/);
    expect(d.store.lane("paused")!.status as string).toBe("blocked");
  });

  test("a finished lane's session is closed before the record is written over", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "done", brief, { group: "w1" });
    d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);
    const fresh = await startLane(d, "done", brief, { group: "w1" });
    expect(fresh.status).toBe("working");
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(true);
  });

  test("a live session is refused with its own words", async () => {
    const { w, d, brief } = setup();
    const lead = await startLane(d, "lead-pane", brief, { group: "w1" });
    d.store.setRole("lead", lead.sessionRef);
    const lane = await startLane(d, "busy", brief, { group: "w1" });
    w.addPane(lane.paneId, "working");
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    await expect(startLane(d, "busy", brief, { group: "w1" })).rejects.toThrow(/its session .* is still working/);
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(false);
  });

  describe("an old run record", () => {
    test("has no named list, and the summary still reads", () => {
      const run = {
        at: 0,
        synced: [],
        findings: [],
        started: [],
        held: [],
        asked: [],
        status: {
          lanes: 0,
          maxLanes: 3,
          adhoc: [],
          items: { open: 0, approved: 0, decide: 0, running: 0 },
          host: { load1: 1, cores: 8, memFreePct: 50 },
        },
      };
      expect(summary(run as unknown as Parameters<typeof summary>[0])).toContain("lanes 0/3");
    });
  });
});

import { describe, expect, test } from "bun:test";
import { backlogApprove, backlogDecide, backlogDrop } from "../src/backlog.ts";
import { ready, report, startLane } from "../src/lanes.ts";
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

  test("is not asked again once it has an answer waiting", async () => {
    const s = setup();
    await asked(s);
    expect((await s.tick({ maxLanes: 3, maxStarts: 2 })).asked).toEqual([]);
    expect(s.d.store.item("item-a")!.decision).toBe(ASK);
  });

  test("a dropped lane asks about an approved running item too, and the answer starts it", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    const askedRun = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(askedRun.started).toEqual([]);
    expect(d.store.item("item-a")).toMatchObject({ status: "open", decision: ASK });

    backlogApprove(d, "item-a", "approved in 도리방");
    const started = await tick({ maxLanes: 3, maxStarts: 2, force: true });
    expect(started.started).toEqual(["item-a (p5)"]);
    expect(d.store.lane("item-a")!.status).toBe("working");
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

  test("a reopened item starts in a fresh lane over it, and the loop closes nothing", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual(["item-a (p5)"]);
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });

  test("the loop starts an approved item over a dropped lane whose pane is idle, closing that pane", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.addPane(lane.paneId, "idle");
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });

    const run = await tick({ maxLanes: 3, maxStarts: 2 });

    expect(run.started).toEqual(["item-a (p5)"]);
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(true);
  });

  test("the loop leaves a dropped lane whose agent is working alone, and says so", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.addPane(lane.paneId, "working");
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual([]);
    expect(run.findings.join(" ")).toContain("its session w1:p");
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });

  test("the loop starts an item over a done lane whose pane has finished", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.addPane(lane.paneId, "idle");
    d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual(["item-a (p5)"]);
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(true);
  });

  test("a dropped lane that answers with a report is the same lane again, not a new one", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    await tick({ maxLanes: 3, maxStarts: 2 });
    expect(d.store.item("item-a")!.decision).toBe(ASK);

    await report(d, "item-a", "back again", "working");
    d.store.saveLane({ ...d.store.lane("item-a")!, status: "working" } as unknown as Lane);
    const run = await tick({ maxLanes: 3, maxStarts: 2, force: true });

    expect(d.store.item("item-a")!.status).toBe("running");
    expect(run.started).toEqual([]);
    expect(d.store.lane("item-a")!.paneId).toBe(lane.paneId);
    expect(run.synced).toContain("item-a running again (lane working)");
    expect(d.store.item("item-a")!.decision).toBeUndefined();
    expect(d.store.item("item-a")!.askedAt).toBeUndefined();
    expect(d.store.item("item-a")!.remindedAt).toBeUndefined();
  });

  test("a dropped lane that answers with a READY is the same lane again, not a new one", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    await tick({ maxLanes: 3, maxStarts: 2 });

    await ready(d, "item-a", "done", ["https://example.com/pr/1"]);
    d.store.saveLane({ ...d.store.lane("item-a")!, status: "ready" } as unknown as Lane);
    const run = await tick({ maxLanes: 3, maxStarts: 2, force: true });

    expect(d.store.item("item-a")!.status).toBe("running");
    expect(run.started).toEqual([]);
    expect(d.store.lane("item-a")!.paneId).toBe(lane.paneId);
    expect(run.synced).toContain("item-a running again (lane ready)");
  });
});

describe("the owner's word", () => {
  test("a system log of a dropped lane is not read as the owner's drop", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const item = d.store.item("item-a")!;
    item.log.push({ at: d.now(), kind: "approve", text: "approved in 도리방" });
    d.store.saveItem(item);
    d.store.saveLane({ ...d.store.lane("item-a")!, status: "dropped" } as unknown as Lane);

    await tick({ maxLanes: 3, maxStarts: 2 });
    expect(d.store.item("item-a")!.decision).toBe(ASK);

    d.store.saveLane({ ...d.store.lane("item-a")!, status: "lost" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "running" });
    await tick({ maxLanes: 0, force: true });

    expect(d.store.item("item-a")!.status).toBe("approved");
    expect(d.store.item("item-a")!.log.at(-1)!.text).toContain("(승인 유지)");
  });
});

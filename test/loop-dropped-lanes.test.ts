import { describe, expect, test } from "bun:test";

import { startLane } from "../src/lanes.ts";
import { report, ready } from "../src/lanes.ts";
import { summary } from "../src/loop.ts";
import { setup } from "./loop-setup.ts";
import type { Lane } from "../src/store-types.ts";

const ASK = "lane dropped; reopen it, fix the brief, or drop the item?";

describe("a dropped lane", () => {
  test("asks about a running item whose lane was dropped and does not restart it, even when approved", async () => {
    const { w, d, add, tick, lead } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const item = d.store.item("item-a")!;
    item.log.push({ at: d.now(), kind: "approve", text: "approved in 도리방" });
    d.store.saveItem(item);
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    lead.received.length = 0;

    const run = await tick({ maxLanes: 3, maxStarts: 2 });

    expect(run.started).toEqual([]);
    expect(run.synced).toEqual([]);
    expect(run.findings).toContain(`item-a 는 running 인데 레인이 dropped 다: ${ASK}`);
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toStartWith(`[DECIDE item-a] ${ASK}`);
    expect(lead.received.find((m) => m.startsWith("[LOOP"))).toContain("(not from backlog: item-a)");
    expect(d.store.item("item-a")).toMatchObject({ status: "running", attempts: 0, decision: ASK });
    expect(d.store.lane("item-a")!.status as string).toBe("dropped");

    const again = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(again.started).toEqual([]);
    expect(again.status!.items.decide).toBe(1);
    expect(d.store.item("item-a")!.attempts).toBe(0);
  });

  test("is asked about on every run, and the question goes to the lead only once", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    add("item-b");
    await tick({ maxStarts: 2 });
    for (const key of ["item-a", "item-b"]) {
      const lane = d.store.lane(key)!;
      w.forgetPane(lane.paneId);
      d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    }

    for (const run of [await tick({ maxLanes: 0 }), await tick({ maxLanes: 0 })]) {
      expect(run.findings.filter((f) => f.includes("레인이 dropped 다"))).toHaveLength(2);
      expect(["item-a", "item-b"].map((k) => d.store.item(k)!.decision)).toEqual([ASK, ASK]);
      expect(["item-a", "item-b"].map((k) => d.store.item(k)!.attempts)).toEqual([0, 0]);
    }
    expect(d.store.item("item-a")!.askedAt).toBeDefined();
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
    expect(d.store.item("item-a")!.status).toBe("running");
    expect(d.store.lane("item-a")!.status).toBe("working");
    expect(d.store.lane("item-a")!.paneId).not.toBe(lane.paneId);
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(true);
  });

  test("still takes a report and a READY", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "late", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    await report(d, "late", "finishing anyway", "working");
    expect(d.store.lane("late")).toMatchObject({ status: "working" });
    expect(d.store.lane("late")!.log.at(-1)!.text).toBe("finishing anyway");

    d.store.saveLane({ ...d.store.lane("late")!, status: "dropped" } as unknown as Lane);
    await ready(d, "late", "done", ["https://example.com/pr/1"]);
    expect(d.store.lane("late")!.status).toBe("ready");
  });
});

describe("a blocked lane", () => {
  test("keeps its item running and names it on every run", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    const run = await tick({ maxStarts: 0 });

    expect(run.findings).toContain("item-a 는 running 인데 레인이 blocked 다 (사람 결정 대기)");
    expect(d.store.item("item-a")).toMatchObject({ status: "running", attempts: 0 });
    expect(d.store.item("item-a")!.decision).toBeUndefined();
    expect(run.synced.filter((s) => s.startsWith("item-a"))).toEqual([]);
    expect(d.store.lane("item-a")!.status as string).toBe("blocked");

    const again = await tick({ maxStarts: 0 });
    expect(again.findings).toContain("item-a 는 running 인데 레인이 blocked 다 (사람 결정 대기)");
    expect(again.status!.adhoc).toEqual([]);
    expect(summary(again)).toContain("(not from backlog: item-a)");
  });

  test("is not written over: startLane refuses it and says a person is waiting", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    const refused = startLane(d, "paused", brief, { group: "w1" });
    await expect(refused).rejects.toThrow(`lane paused is blocked waiting on a person in ${lane.sessionRef.id}`);
    await expect(refused).rejects.not.toThrow("is already open");
    expect(d.store.lane("paused")!.status as string).toBe("blocked");
  });
});

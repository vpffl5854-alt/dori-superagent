import { describe, expect, test } from "bun:test";

import { backlogApprove } from "../src/backlog.ts";
import { startLane } from "../src/lanes.ts";
import { isOpenLane } from "../src/lanes.ts";
import { report, ready } from "../src/lanes.ts";
import { summary } from "../src/loop.ts";
import { setup } from "./loop-setup.ts";
import type { Lane } from "../src/store-types.ts";

describe("lanes that never work", () => {
  test("a dropped or blocked lane holds no slot, so an approved item starts: lanes 1/3 before, 2/3 after", async () => {
    const { w, d, lead, brief, add, tick } = setup();
    const dead = (key: string) => ({ ...d.store.lane(key)!, status: key }) as Lane;
    const deadAt = (status: string) => d.store.lanes().find((l) => l.status === status)!;
    await startLane(d, "working", brief, { group: "w1" });
    for (const key of ["dropped", "blocked"]) {
      const lane = await startLane(d, key, brief, { group: "w1" });
      w.forgetPane(lane.paneId);
      d.store.saveLane(dead(key));
    }

    expect(
      d.store
        .lanes()
        .filter((l) => isOpenLane(l.status))
        .map((l) => l.key),
    ).toEqual(["working"]);

    add("next");
    backlogApprove(d, "next", "approved in 도리방");
    lead.received.length = 0;

    const run = await tick({ maxLanes: 3 });
    // `pull` starts the item before `status` is counted, so by then the dead lanes plus `next` are two open lanes.
    expect(run.started).toEqual(["next (p5)"]);
    expect(d.store.item("next")!.status).toBe("running");
    expect(d.store.lane("next")!.status === "working").toBe(true);
    expect(run.status!.lanes).toBe(2);
    expect(run.status!.adhoc).toEqual(["working"]);
    expect(lead.received.find((m) => m.startsWith("[LOOP"))).toContain("lanes 2/3");
    expect(deadAt("dropped").status as string).toBe("dropped");
    expect(deadAt("blocked").status as string).toBe("blocked");
  });

  // Writing over a dropped lane closes its old session first; a blocked lane waits on a person and is never written over.
  test("an approved item whose own lane was dropped starts in a fresh lane over it", async () => {
    const { w, d, brief, add, tick } = setup();
    add("next");
    backlogApprove(d, "next", "approved in 도리방");
    const lane = await startLane(d, "next", brief, { group: "w1" });
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    const run = await tick({ maxLanes: 3 });

    expect(run.started).toEqual(["next (p5)"]);
    expect(d.store.item("next")!.status).toBe("running");
    expect(d.store.lane("next")!.status).toBe("working");
    expect(d.store.lane("next")!.paneId).not.toBe(lane.paneId);
    // The session the record was written over is closed, not left as an orphan nobody watches.
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(true);
  });

  test("an approved item whose own lane is blocked is not a start candidate: no failure, no question", async () => {
    const { w, d, brief, add, tick } = setup();
    add("next");
    backlogApprove(d, "next", "approved in 도리방");
    const lane = await startLane(d, "next", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    const run = await tick({ maxLanes: 3 });

    expect(run.started).toEqual([]);
    expect(run.findings.filter((f) => f.startsWith("start next"))).toEqual([]);
    expect(d.store.item("next")!.startFailures ?? 0).toBe(0);
    expect(d.store.item("next")!.status).toBe("approved");
    expect(d.store.lane("next")!.status as string).toBe("blocked");
  });

  // A dropped lane is someone's decision to stop, so the item asks instead of restarting: an approved item reopened on
  // every tick would never ask and never stop.
  test("sync asks about a running item whose lane was dropped and does not restart it, even when approved", async () => {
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

    const ask = "lane dropped; reopen it, fix the brief, or drop the item?";
    expect(run.started).toEqual([]);
    expect(run.synced).toEqual([]);
    expect(run.findings).toContain(`item-a 는 running 인데 레인이 dropped 다: ${ask}`);
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toStartWith(`[DECIDE item-a] ${ask}`);
    expect(lead.received.find((m) => m.startsWith("[LOOP"))).toContain("(not from backlog: item-a)");
    expect(d.store.item("item-a")).toMatchObject({ status: "running", attempts: 0, decision: ask });
    expect(d.store.lane("item-a")!.status as string).toBe("dropped");

    // The open question holds the item: the next run neither starts it nor counts it as an approved decision.
    const again = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(again.started).toEqual([]);
    expect(again.status!.items.decide).toBe(1);
    expect(d.store.item("item-a")!.attempts).toBe(0);
  });

  // Lost is an accident, not a decision: the item comes back on its own (the regression guard for the ask above).
  test("sync still reopens a running item whose lane was lost", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "lost" } as unknown as Lane);

    const run = await tick({ maxLanes: 0 });

    expect(run.synced).toContain("item-a reopened (lane lost, attempt 1)");
    expect(d.store.item("item-a")!.status).toBe("open");
    expect(d.store.item("item-a")!.decision).toBeUndefined();
  });

  // The retry must actually reach a new lane: a reopened item whose lane is still dropped has to be a start candidate,
  // or it leaves the running count and never comes back.
  // A dropped lane's item as a start candidate: once the owner reopens it over the old dropped record, it starts in a
  // fresh lane and the old session is closed rather than left as an orphan.
  test("an item reopened from a dropped lane starts again in a fresh lane", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    const item = d.store.item("item-a")!;
    d.store.saveItem({ ...item, status: "open" });

    const run = await tick({ maxLanes: 3, maxStarts: 2 });

    expect(run.started).toEqual(["item-a (p5)"]);
    expect(d.store.item("item-a")!.status).toBe("running");
    expect(d.store.lane("item-a")!.status).toBe("working");
    expect(d.store.lane("item-a")!.paneId).not.toBe(lane.paneId);
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(true);
  });

  test("a dropped lane's reopened item keeps a yes: it comes back approved", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    // The yes is the last word before the lane dies; approving a running item is refused, so it goes in the log as the
    // loop would read it.
    const item = d.store.item("item-a")!;
    item.log.push({ at: d.now(), kind: "approve", text: "approved in 도리방" });
    d.store.saveItem(item);
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "lost" } as unknown as Lane);

    const run = await tick({ maxLanes: 0 });

    expect(run.synced).toContain("item-a reopened (lane lost, attempt 1)");
    expect(d.store.item("item-a")!.status).toBe("approved");
    expect(d.store.item("item-a")!.log.at(-1)!.text).toContain("(승인 유지)");
  });

  test("a blocked lane is still not a start candidate, so its item is never written over", async () => {
    const { w, d, brief, add, tick } = setup();
    add("next");
    backlogApprove(d, "next", "approved in 도리방");
    const lane = await startLane(d, "next", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    const run = await tick({ maxLanes: 3 });

    expect(run.started).toEqual([]);
    expect(d.store.lane("next")!.status as string).toBe("blocked");
  });

  // The dropped lane holds no slot and its item asks instead of retrying; with no owner answer it stays named on every
  // run rather than hiding in the running count.
  test("sync asks about every running item whose lane was dropped, run after run", async () => {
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
      expect(["item-a", "item-b"].map((k) => d.store.item(k)!.decision)).toEqual([
        "lane dropped; reopen it, fix the brief, or drop the item?",
        "lane dropped; reopen it, fix the brief, or drop the item?",
      ]);
      expect(["item-a", "item-b"].map((k) => d.store.item(k)!.attempts)).toEqual([0, 0]);
    }
    // The question is asked to the lead once, not repeated every run.
    expect(d.store.item("item-a")!.askedAt).toBeDefined();
  });

  // A blocked lane waits on a person's decision, so its item stays running and is surfaced instead of retried.
  test("sync leaves a running item alone when its lane is blocked and names it in the findings", async () => {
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

    // The blocked lane is out of the slot count and the adhoc list, so the item stays named on every run.
    const again = await tick({ maxStarts: 0 });
    expect(again.findings).toContain("item-a 는 running 인데 레인이 blocked 다 (사람 결정 대기)");
    expect(again.status!.adhoc).toEqual([]);
    expect(summary(again)).toContain("(not from backlog: item-a)");
  });

  test("startLane refuses a blocked lane: it waits on a person and is not written over", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    const refused = startLane(d, "paused", brief, { group: "w1" });
    await expect(refused).rejects.toThrow(`lane paused is blocked waiting on a person in ${lane.sessionRef.id}`);
    await expect(refused).rejects.not.toThrow("is already open");
    expect(d.store.lane("paused")!.status as string).toBe("blocked");
  });

  // A dropped lane is retired only as a start candidate: the lane this key names is still the one a late report or
  // READY lands on, so neither is refused while the lead decides whether to reopen it.
  test("a dropped lane still takes a report and a READY", async () => {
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

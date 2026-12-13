import { describe, expect, test } from "bun:test";

import { backlogApprove } from "../src/backlog.ts";
import { startLane } from "../src/lanes.ts";
import { isOpenLane } from "../src/lanes.ts";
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

  // A dropped lane is retired, so its item can open a fresh lane over it; a blocked lane waits on a person and must
  // never be written over.
  test("an approved item whose own lane was dropped starts in a fresh lane over it", async () => {
    const { w, d, brief, add, tick } = setup();
    add("next");
    backlogApprove(d, "next", "approved in 도리방");
    const lane = await startLane(d, "next", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    const run = await tick({ maxLanes: 3 });

    expect(run.started).toEqual(["next (p5)"]);
    expect(d.store.item("next")!.status).toBe("running");
    expect(d.store.lane("next")!.status).toBe("working");
    expect(d.store.lane("next")!.paneId).not.toBe(lane.paneId);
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

  // The retry must actually reach a new lane: a reopened item whose lane is still dropped has to be a start candidate,
  // or it leaves the running count and never comes back.
  test("an item reopened from a dropped lane starts again in a fresh lane", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    const run = await tick({ maxLanes: 3, maxStarts: 2 });

    expect(run.synced).toContain("item-a reopened (lane dropped, attempt 1)");
    expect(run.started).toEqual(["item-a (p5)"]);
    expect(d.store.item("item-a")!.status).toBe("running");
    expect(d.store.item("item-a")!.attempts).toBe(1);
    expect(d.store.lane("item-a")!.status).toBe("working");
    expect(d.store.lane("item-a")!.paneId).not.toBe(lane.paneId);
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
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    const run = await tick({ maxLanes: 0 });

    expect(run.synced).toContain("item-a reopened (lane dropped, attempt 1)");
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

  // The dropped lane holds no slot, so nothing else would move its item; sync reopens it so a dead item cannot sit
  // in the running count unseen.
  test("sync reopens a running item whose lane was dropped", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    add("item-b");
    await tick({ maxStarts: 2 });
    for (const key of ["item-a", "item-b"]) {
      const lane = d.store.lane(key)!;
      w.forgetPane(lane.paneId);
      d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    }

    // Starts are stopped so the reopened items stay in the line with no lane instead of getting fresh live lanes.
    const run = await tick({ maxLanes: 0 });

    expect(run.synced.filter((s) => s.includes("reopened (lane dropped, attempt 1)")).sort()).toEqual([
      "item-a reopened (lane dropped, attempt 1)",
      "item-b reopened (lane dropped, attempt 1)",
    ]);
    expect(["item-a", "item-b"].map((k) => d.store.item(k)!.status)).toEqual(["open", "open"]);
    expect(["item-a", "item-b"].map((k) => d.store.item(k)!.attempts)).toEqual([1, 1]);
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
  });

  test("startLane refuses a blocked lane: it waits on a person and is not written over", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    await expect(startLane(d, "paused", brief, { group: "w1" })).rejects.toThrow("is already open");
    expect(d.store.lane("paused")!.status as string).toBe("blocked");
  });
});

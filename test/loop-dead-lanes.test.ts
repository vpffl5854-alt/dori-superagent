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

  // Writing over a dropped lane closes its old session first; a blocked lane waits on a person and is never written over.
  test("an approved item whose own lane was dropped starts there, closing the old session", async () => {
    const { w, d, brief, add, tick } = setup();
    add("next");
    backlogApprove(d, "next", "approved in 도리방");
    const lane = await startLane(d, "next", brief, { group: "w1" });
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("next")!, status: "running" });

    const run = await tick({ maxLanes: 3 });
    expect(run.started).toEqual([]);
    backlogApprove(d, "next", "approved in 도리방");
    expect((await tick({ maxLanes: 3, force: true })).started).toEqual(["next (p5)"]);

    expect(d.store.item("next")!.status).toBe("running");
    expect(d.store.lane("next")!.status).toBe("working");
    expect(d.store.lane("next")!.paneId).not.toBe(lane.paneId);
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
});

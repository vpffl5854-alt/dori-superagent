import { describe, expect, test } from "bun:test";
import { backlogApprove } from "../src/backlog.ts";
import { startLane } from "../src/lanes.ts";
import { isOpenLane } from "../src/loop.ts";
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
});

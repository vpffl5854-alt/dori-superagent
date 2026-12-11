import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLane } from "../src/lanes.ts";
import { setup } from "./loop-setup.ts";

describe("chat lanes", () => {
  test("a chatLanes lane never counts toward the lane budget", async () => {
    const { d, brief, add, tick } = setup();
    add("next");
    await startLane(d, "chatty", brief, { group: "w1" });
    writeFileSync(join(d.store.root, "config.json"), JSON.stringify({ chatLanes: ["chatty"] }));
    const run = await tick({ maxLanes: 1 });
    expect(run.started).toEqual(["next (p5)"]);
    expect(d.store.lane("chatty")!.status).toBe("working");
  });

  test("a lane missing from chatLanes still counts", async () => {
    const { d, brief, add, tick } = setup();
    add("next");
    await startLane(d, "worker", brief, { group: "w1" });
    writeFileSync(join(d.store.root, "config.json"), JSON.stringify({ chatLanes: ["someone-else"] }));
    const run = await tick({ maxLanes: 1 });
    expect(run.started).toEqual([]);
    expect(run.held[0]).toContain("0 free of 1 lanes");
  });
});

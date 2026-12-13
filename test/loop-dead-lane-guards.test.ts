import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { summary } from "../src/loop.ts";
import { startLane } from "../src/lanes.ts";
import { refText } from "../src/refs.ts";
import { setup } from "./loop-setup.ts";
import type { Lane, LoopRun } from "../src/store-types.ts";

describe("a blocked lane", () => {
  test("keeps its item running and names it on every run", async () => {
    const { d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    d.store.saveLane({ ...d.store.lane("item-a")!, status: "blocked" } as unknown as Lane);
    const run = await tick({ maxStarts: 0 });
    expect(run.findings).toContain("item-a 는 running 인데 레인이 blocked 다 (사람 결정 대기)");
    expect(d.store.item("item-a")).toMatchObject({ status: "running", attempts: 0 });
    expect(summary(run)).toContain("(kept running: item-a)");
  });

  test("is not written over: startLane refuses it and says a person is waiting", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    d.store.saveLane({ ...lane, status: "blocked" } as unknown as Lane);

    await expect(startLane(d, "paused", brief, { group: "w1" })).rejects.toThrow(/is blocked waiting on a person/);
    expect(d.store.lane("paused")!.status as string).toBe("blocked");
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });
});

describe("the hourly loop's lock", () => {
  test("a person's start closes a finished session, and a close that fails only says so", async () => {
    const said: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      said.push(String(chunk));
      return true;
    }) as never;
    try {
      const { w, d, brief } = setup();
      const lane = await startLane(d, "done", brief, { group: "w1" });
      w.addPane(lane.paneId, "idle");
      d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);
      const real = d.runtimes.for(lane.sessionRef);
      d.runtimes.for = () =>
        Object.assign(Object.create(real) as typeof real, { close: () => Promise.reject(new Error("pane busy")) });

      const fresh = await startLane(d, "done", brief, { group: "w1" });

      expect(fresh.status).toBe("working");
      expect(said.join("")).toContain(`dori: could not close ${refText(lane.sessionRef)} before reopening done`);
    } finally {
      process.stderr.write = write;
    }
  });

  test("the last run is read after the lock is held", async () => {
    const { d, tick } = setup();
    const inner = d.store.lastRun.bind(d.store);
    let sawLock: boolean | undefined;
    Object.assign(d.store, {
      lastRun: () => {
        sawLock = existsSync(d.store.lockPath("loop"));
        return inner();
      },
    });

    const run = await tick({ maxLanes: 3 });

    expect(sawLock).toBe(true);
    expect(run.skipped).toBeUndefined();
  });

  test("a stopped tick takes no lock", async () => {
    const { d, tick } = setup();
    d.store.setStop(d.now(), "paused");
    expect((await tick({ maxLanes: 3 })).skipped).toContain("stopped");
    expect(existsSync(d.store.lockPath("loop"))).toBe(false);
  });
});

describe("a finished, stuck or unreadable lane", () => {
  test("a dropped lane whose session cannot be read is not overwritten", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    w.addPane(lane.paneId, "unknown");
    w.forgetPane(lane.paneId);
    w.addPane(lane.paneId, "unknown");
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);

    await expect(startLane(d, "paused", brief, { group: "w1" })).rejects.toThrow(/is unreadable/);
    expect(d.store.lane("paused")!.sessionRef.id).toBe(lane.sessionRef.id);
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });

  test("a dropped lane whose probe throws is not overwritten", async () => {
    const { w, d, brief } = setup();
    const lane = await startLane(d, "paused", brief, { group: "w1" });
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "dropped" } as unknown as Lane);
    const real = d.runtimes.for(lane.sessionRef);
    d.runtimes.for = () =>
      Object.assign(Object.create(real) as typeof real, { probe: () => Promise.reject(new Error("herdr down")) });

    await expect(startLane(d, "paused", brief, { group: "w1" })).rejects.toThrow(/is unreadable/);
    expect(d.store.lane("paused")!.status as string).toBe("dropped");
  });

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

    await expect(startLane(d, "busy", brief, { group: "w1" })).rejects.toThrow(/its session .* is working/);
    expect(w.calls.some((c) => c.argv.join(" ") === `pane close ${lane.paneId}`)).toBe(false);
  });
});

describe("an old run record", () => {
  test("has no named list, and the summary still reads", () => {
    const old = {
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
    } as unknown as LoopRun;
    expect("named" in old).toBe(false);
    expect(summary(old)).toContain("lanes 0/3");
  });
});

describe("the loop's pane rule", () => {
  test("the loop holds an item whose finished lane still has a pane, and says so", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.addPane(lane.paneId, "working");
    d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toEqual([]);
    expect(run.findings.join(" ")).toContain("its session");
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });

  test("the loop starts an item over a done lane whose pane is idle, closing it", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.addPane(lane.paneId, "idle");
    d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toHaveLength(1);
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(true);
  });

  test("the loop starts an item over a done lane whose pane is gone, closing nothing", async () => {
    const { w, d, add, tick } = setup();
    add("item-a");
    await tick({ maxStarts: 1 });
    const lane = d.store.lane("item-a")!;
    w.forgetPane(lane.paneId);
    d.store.saveLane({ ...lane, status: "done" } as unknown as Lane);
    d.store.saveItem({ ...d.store.item("item-a")!, status: "open" });
    const run = await tick({ maxLanes: 3, maxStarts: 2 });
    expect(run.started).toHaveLength(1);
    expect(w.calls.some((c) => c.argv.includes("close"))).toBe(false);
  });
});

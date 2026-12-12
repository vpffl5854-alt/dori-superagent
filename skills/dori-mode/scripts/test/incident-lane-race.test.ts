/**
 * One night, in order: the fixer takes a fault at 02:30 and the scanner looks at 03:00. A fault must not get a lane and
 * an issue both (#22, LOW 2), a fixer that fails to open its lane must not suppress the fault for good, and the two
 * sides must not wait on each other.
 */
import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cfgOf, openLanes } from "../src/fixer-places.ts";
import { TAKEN_GRACE_MS, takenStore } from "../src/fixer-taken.ts";
import { planScan, type Scan } from "../src/incident-scan.ts";
import { incidentCandidates, pickCandidate, selfKey } from "../src/fixer.ts";
import { dueIncidents, type IncidentState, laneHolds, signature, scanText } from "../src/incidents.ts";

const FAULT = "READY_CLOSE fix-self-\\d+ failed in the pane";
const OTHER = "TypeError: cannot read properties of undefined";
const DAY = 86_400_000;
const NIGHT = Date.parse("2026-12-05T03:00:00Z");
const FIX_AT = Date.parse("2026-12-05T02:30:00Z");
const KEY = selfKey(new Date(FIX_AT));

const ROOT = join(import.meta.dir, "..", ".tmp-lane-race");

const home = () => {
  const dir = join(ROOT, `${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, "state", "logs"), { recursive: true });
  return dir;
};

const openLane = (dir: string, key: string, status = "working") => {
  mkdirSync(join(dir, "lanes"), { recursive: true });
  writeFileSync(join(dir, "lanes", `${key}.json`), JSON.stringify({ key, status }));
};

const takenAt = (dir: string, at: number) => takenStore(join(dir, "state", "fixer"), dir, () => at);

const scanOf = (dir: string, text: string, state: IncidentState = { offsets: {}, seen: {} }): Scan => {
  const taken = takenAt(dir, FIX_AT);
  return {
    state,
    logs: ["duty.err.log"],
    logDir: join(dir, "state", "logs"),
    threshold: 3,
    at: "2026-12-05T03:00:02Z",
    now: NIGHT,
    firstLook: 200_000,
    staleMs: 2 * DAY,
    read: () => ({ text, size: 512 }),
    stat: () => ({ mtimeMs: NIGHT, size: 1 }),
    held: (sig) => laneHolds(sig, openLanes(dir), taken.of, taken.keys()),
    handled: (sig) => taken.finished(sig),
  };
};

test("02:30 fixer takes the fault, 03:00 scan leaves it alone: one lane, no issue for it", async () => {
  const dir = home();
  try {
    const two = scanText({ offsets: {}, seen: {} }, "duty.err.log", `${FAULT}\n${FAULT}`, "t1");
    expect(dueIncidents(two, 3)).toEqual([]);
    const seen = scanText(two, "duty.err.log", FAULT, "2026-12-05T02:30:00Z");
    const pick = pickCandidate(incidentCandidates(seen.seen, FIX_AT - DAY), {}, FIX_AT);
    expect(pick?.sig).toBe(FAULT);
    takenAt(dir, FIX_AT).record(KEY, pick!.sig);
    openLane(dir, KEY);

    const plan = await planScan(scanOf(dir, `${OTHER}\n${OTHER}\n${OTHER}`, seen));
    expect(openLanes(dir)).toEqual([KEY]);
    expect(plan.due).not.toContain(FAULT);
    expect(plan.due).toContain(OTHER);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lane opened between two scans is seen by the next one", async () => {
  const dir = home();
  try {
    expect(openLanes(dir)).toEqual([]);
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    openLane(dir, KEY);
    const plan = await planScan(scanOf(dir, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(plan.due).not.toContain(FAULT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a taken record holds through the lane-file gap until its grace runs out", () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    expect(openLanes(dir)).toEqual([]);
    const later = () => takenStore(join(dir, "state", "fixer"), dir, () => FIX_AT + 60_000);
    expect(later().of(KEY)).toBe(FAULT);
    expect(later().keys()).toEqual([KEY]);
    expect(takenStore(join(dir, "state", "fixer"), dir, () => FIX_AT + 60_000, 2 * 60_000).keys()).toEqual([KEY]);
    expect(takenStore(join(dir, "state", "fixer"), dir, () => FIX_AT + TAKEN_GRACE_MS).keys()).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the lane-file gap holds the fault, and a finished lane ends it as worked on rather than reporting it", async () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    const held = await planScan(scanOf(dir, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(held.due).not.toContain(FAULT);
    for (const status of ["done", "lost"]) {
      openLane(dir, KEY, status);
      const plan = await planScan(scanOf(dir, `${FAULT}\n${FAULT}\n${FAULT}`, held.state));
      expect(plan.due).not.toContain(FAULT);
      expect(plan.state.seen[FAULT]?.handledBy).toBe(KEY);
    }
    openLane(dir, KEY, "waiting");
    expect((await planScan(scanOf(dir, `${FAULT}\n${FAULT}\n${FAULT}`))).due).not.toContain(FAULT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixer that failed to open its lane forgets the record, and the next scan reports the fault", async () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    takenAt(dir, FIX_AT).forget(KEY);
    expect(takenAt(dir, NIGHT).keys()).toEqual([]);
    const plan = await planScan(scanOf(dir, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(plan.due).toContain(FAULT);
    expect(plan.due.every((sig) => signature(sig) === sig)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a real logged fault is held between the record and the lane file, and its lane key says nothing about it", async () => {
  const dir = home();
  try {
    const line = "[2026-12-05T02:00:01Z] READY_CLOSE fix-self-20261204 failed in the pane (key fix-self-20261204)";
    const sig = signature(line);
    const two = scanText({ offsets: {}, seen: {} }, "duty.err.log", `${line}\n${line}`, "t0");
    const three = scanText(two, "duty.err.log", line, "2026-12-05T02:30:01Z");
    expect(dueIncidents(three, 3)).toEqual([sig]);
    takenAt(dir, FIX_AT).record(KEY, sig);
    expect(KEY).not.toBe(sig);
    const plan = await planScan(scanOf(dir, `${line}\n`, three));
    expect(plan.due).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("records of finished or expired lanes are swept instead of piling up", () => {
  const dir = home();
  try {
    const done = selfKey(new Date("2026-12-04T02:30:00Z"));
    const lost = selfKey(new Date("2026-12-03T02:30:00Z"));
    const open = selfKey(new Date("2026-12-02T02:30:00Z"));
    takenAt(dir, FIX_AT).record(done, FAULT);
    takenAt(dir, FIX_AT).record(lost, FAULT);
    takenAt(dir, FIX_AT).record(open, OTHER);
    openLane(dir, done, "done");
    openLane(dir, lost, "lost");
    openLane(dir, open, "ready");
    expect(takenStore(join(dir, "state", "fixer"), dir, () => FIX_AT).keys()).toEqual([open]);
    expect(takenStore(join(dir, "state", "fixer"), dir, () => FIX_AT).keys()).toEqual([open]);
    takenAt(dir, FIX_AT).record("fix-self-20261201", OTHER);
    expect(takenStore(join(dir, "state", "fixer"), dir, () => FIX_AT + TAKEN_GRACE_MS).keys()).toEqual([open]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fault held for a lane that then finished is marked worked on and never reported", async () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    openLane(dir, KEY, "working");
    const held = await planScan(scanOf(dir, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(held.due).toEqual([]);
    expect(held.state.seen[FAULT]?.handledBy).toBeUndefined();

    openLane(dir, KEY, "done");
    const afterDone = await planScan(scanOf(dir, "", held.state));
    expect(afterDone.due).toEqual([]);
    expect(afterDone.state.seen[FAULT]?.handledBy).toBe(KEY);

    const nextDay = await planScan({ ...scanOf(dir, "", afterDone.state), at: "2026-12-06T03:00:00Z" });
    expect(nextDay.due).toEqual([]);
    expect(nextDay.state.seen[FAULT]?.handledBy).toBe(KEY);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the offset key is the joined path, so a configured logDir with a trailing slash keeps its offsets", async () => {
  const dir = home();
  try {
    const seen: string[] = [];
    const state = (
      await planScan({
        ...scanOf(dir, `${FAULT}`),
        logDir: `${join(dir, "state", "logs")}/`,
        read: (path) => {
          seen.push(path);
          return { text: "", size: 7 };
        },
      })
    ).state;
    expect(seen).toEqual([join(dir, "state", "logs", "duty.err.log")]);
    expect(state.offsets[join(dir, "state", "logs", "duty.err.log")]).toBe(7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a finished lane no longer holds, and the fixer never reads lanes back", () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    openLane(dir, KEY, "done");
    expect(openLanes(dir)).toEqual([]);
    const taken = takenAt(dir, NIGHT);
    expect(laneHolds(FAULT, openLanes(dir), taken.of, taken.keys())).toBeUndefined();
    const seen = { [FAULT]: { count: 9, lastAt: "2026-12-05T02:50:00Z" } };
    expect(incidentCandidates(seen, FIX_AT - DAY).map((c) => c.sig)).toEqual([FAULT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fixer's lanes and taken records live under the state directory of the home", () => {
  const dir = home();
  try {
    const c = cfgOf({ stateDir: join(dir, "state") } as never);
    expect(c.home).toBe(dir);
    takenStore(c.dir, c.home).record(KEY, FAULT);
    expect(takenStore(c.dir, c.home).of(KEY)).toBe(FAULT);
    expect(takenStore(c.dir, c.home).keys()).toEqual([KEY]);
    openLane(dir, KEY);
    expect(openLanes(c.home)).toEqual([KEY]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

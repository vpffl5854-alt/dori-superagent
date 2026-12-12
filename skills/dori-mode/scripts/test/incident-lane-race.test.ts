/**
 * One night, in order: the fixer takes a fault at 02:30 and the scanner looks at 03:00. A fault must not get a lane and
 * an issue both (#22, LOW 2), a fixer that fails to open its lane must not suppress the fault for good, and a fault a
 * done lane worked on comes back when it happens again.
 */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cfgOf, isOpenLane, laneFiles, openLanes } from "../src/fixer-places.ts";
import { TAKEN_GRACE_MS, takenStore } from "../src/fixer-taken.ts";
import { planScan, type Scan } from "../src/incident-scan.ts";
import { incidentCandidates, pickCandidate, selfKey } from "../src/fixer.ts";
import { dueIncidents, type IncidentState, laneCarries, signature, scanText } from "../src/incidents.ts";

const ROW = "[2026-12-05T02:00:01Z] READY_CLOSE fix-self-20261204 failed in the pane";
const FAULT = signature(ROW);
const OTHER = signature("TypeError: cannot read properties of undefined");
const DAY = 86_400_000;
const NIGHT = Date.parse("2026-12-05T03:00:00Z");
const SCAN_AT = Date.parse("2026-12-05T03:00:02Z");
const FIX_AT = Date.parse("2026-12-05T02:30:00Z");
const NOW = "2026-12-05T02:00:00Z";
const LATE = "2026-12-05T02:40:00Z";
const KEY = selfKey(new Date(FIX_AT));
const LOG = "duty.err.log";
const ROOT = join(import.meta.dir, "..", ".tmp-lane-race");

const home = () => {
  const dir = join(ROOT, process.pid + "-" + Math.random().toString(36).slice(2));
  mkdirSync(join(dir, "state", "logs"), { recursive: true });
  mkdirSync(join(dir, "lanes"), { recursive: true });
  return dir;
};

const lane = (dir: string, key: string, status: string, sig: string) =>
  writeFileSync(join(dir, "lanes", key + ".json"), JSON.stringify({ key, status, sig }));

const takenAt = (dir: string, at: number) => takenStore(join(dir, "state", "fixer"), dir, () => at);

const scan = (dir: string, state: IncidentState, now = SCAN_AT): Scan => {
  const store = takenAt(dir, NIGHT);
  return {
    state,
    logs: [LOG],
    logDir: join(dir, "state", "logs"),
    threshold: 3,
    now,
    firstLook: 200_000,
    staleMs: 2 * DAY,
    read: (path, offset) => {
      const text = existsSync(path) ? readFileSync(path, "utf8") : "";
      return { text: text.slice(offset), size: text.length };
    },
    stat: () => ({ mtimeMs: NIGHT, size: 1 }),
    held: (sig) => laneCarries(sig, laneFiles(dir), store.of),
    finished: (sig) => store.finished(sig),
  };
};

const lines = (dir: string, ...rows: string[]) => writeFileSync(join(dir, "state", "logs", LOG), rows.join("\n"));

/** Three logged faults, the third at `late`: what the scanner has on disk before its 03:00 run (offset 0). */
const three = (late = LATE): IncidentState =>
  scanText(scanText({ offsets: {}, seen: {} }, LOG, `${ROW}\n${ROW}`, NOW), LOG, ROW, late);

test("02:30 fixer takes the fault, 03:00 scan leaves it alone: one lane, no issue for it", async () => {
  const dir = home();
  try {
    const seen = three();
    const pick = pickCandidate(incidentCandidates(seen.seen, FIX_AT - DAY), {}, FIX_AT);
    expect(pick?.sig).toBe(FAULT);
    takenAt(dir, FIX_AT).record(KEY, pick!.sig);
    lane(dir, KEY, "working", pick!.sig);
    lines(dir, OTHER, OTHER, OTHER);
    const plan = await planScan(scan(dir, seen));
    expect(openLanes(dir)).toEqual([KEY]);
    expect(plan.due).toEqual([OTHER]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lane the fixer wrote before starting it holds the fault: a slow install is not reported", async () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    lane(dir, KEY, "working", FAULT);
    lines(dir, ROW, ROW, ROW);
    expect((await planScan(scan(dir, three()))).due).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a taken record with no lane file holds the fault through the gap and expires after grace", () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    expect(existsSync(join(dir, "lanes", KEY + ".json"))).toBe(false);
    expect(takenAt(dir, FIX_AT + TAKEN_GRACE_MS - 60_000).keys()).toEqual([KEY]);
    expect(takenAt(dir, FIX_AT + TAKEN_GRACE_MS).keys()).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fault a done lane worked on is not reported; one that happens after that lane is", async () => {
  const dir = home();
  try {
    takenAt(dir, NIGHT).record(KEY, FAULT);
    lane(dir, KEY, "working", FAULT);
    const held = await planScan(scan(dir, three()));
    expect(held.due).toEqual([]);

    lane(dir, KEY, "done", FAULT);
    const done = await planScan(scan(dir, held.state));
    expect(done.due).toEqual([]);
    expect(done.state.seen[FAULT]?.handledBy).toBe(`${KEY}@2026-12-05T03:00:00.000Z`);

    expect((await planScan(scan(dir, done.state))).due).toEqual([]);
    const later = scanText(done.state, LOG, `${ROW}\n${ROW}\n${ROW}`, "2026-12-05T03:30:00Z");
    expect((await planScan(scan(dir, later))).due).toEqual([FAULT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fault a lost lane held is reported, every scan: a lost lane fixed nothing", async () => {
  const dir = home();
  try {
    takenAt(dir, FIX_AT).record(KEY, FAULT);
    lane(dir, KEY, "lost", FAULT);
    lines(dir, ROW, ROW, ROW);
    const lost = await planScan(scan(dir, three()));
    expect(lost.due).toEqual([FAULT]);
    expect((await planScan(scan(dir, lost.state))).due).toEqual([FAULT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixer that gave up its record reports the fault again", async () => {
  const dir = home();
  try {
    const store = takenAt(dir, NIGHT);
    store.record(KEY, FAULT);
    store.forget(KEY);
    lines(dir, ROW, ROW, ROW);
    expect((await planScan(scan(dir, three()))).due).toEqual([FAULT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a signature the log really makes is what a lane carries, not its key", async () => {
  const dir = home();
  try {
    const row = "[2026-12-05T02:00:01Z] READY_CLOSE fix-self-20261204 failed in the pane";
    const sig = signature(row);
    expect(KEY).not.toBe(sig);
    lane(dir, KEY, "working", sig);
    lines(dir, row, row, row);
    const seen = scanText(scanText({ offsets: {}, seen: {} }, LOG, `${row}\n${row}`, NOW), LOG, row, LATE);
    expect((await planScan(scan(dir, seen))).due).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a record whose lane never opened is swept from disk; an open lane's stays", () => {
  const dir = home();
  try {
    const gone = selfKey(new Date("2026-12-04T02:30:00Z"));
    const ready = selfKey(new Date("2026-12-02T02:30:00Z"));
    takenAt(dir, NIGHT).record(gone, FAULT);
    takenAt(dir, NIGHT).record(ready, OTHER);
    lane(dir, ready, "ready", OTHER);
    expect(takenAt(dir, NIGHT + TAKEN_GRACE_MS).keys()).toEqual([ready]);
    expect(existsSync(join(dir, "state", "fixer", "taken", `${gone}.json`))).toBe(false);
    expect(existsSync(join(dir, "state", "fixer", "taken", `${ready}.json`))).toBe(true);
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
        ...scan(dir, three()),
        logDir: `${join(dir, "state", "logs")}/`,
        read: (path) => {
          seen.push(path);
          return { text: "", size: 7 };
        },
      })
    ).state;
    expect(seen).toEqual([join(dir, "state", "logs", LOG)]);
    expect(state.offsets[join(dir, "state", "logs", LOG)]).toBe(7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fixer's records and lanes live under the state directory of the home", () => {
  const dir = home();
  try {
    const c = cfgOf({ stateDir: join(dir, "state") } as never);
    expect(c.home).toBe(dir);
    takenStore(c.dir, c.home).record(KEY, FAULT);
    expect(takenStore(c.dir, c.home).keys()).toEqual([KEY]);
    lane(dir, KEY, "waiting", FAULT);
    expect(openLanes(c.home)).toEqual([KEY]);
    expect(isOpenLane("done")).toBe(false);
    expect(laneCarries(FAULT, laneFiles(dir), () => undefined)?.key).toBe(KEY);
    expect(dueIncidents(three(), 3)).toEqual([FAULT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

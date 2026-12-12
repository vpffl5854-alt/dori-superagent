/**
 * One night, in order: the fixer takes a fault at 02:30 and the scanner looks at 03:00. A fault must not get a lane and
 * an issue both (#22, LOW 2), the taken record alone carries that (no lane file is written before `dori start`), and a
 * fault a night lane finished comes back once it happens after the lane ended.
 */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { laneOpen } from "../src/fixer-places.ts";
import { HANDLED_MS, TAKEN_GRACE_MS, takenStore } from "../src/fixer-taken.ts";
import { planScan, type Scan } from "../src/incident-scan.ts";
import { incidentCandidates, pickCandidate, selfKey } from "../src/fixer.ts";
import { dueIncidents, type IncidentState, signature, scanText } from "../src/incidents.ts";

const ROW = "[2026-12-05T02:00:01Z] READY_CLOSE fix-self-20261204 failed in the pane";
const OTHER = "[2026-12-05T02:00:02Z] TypeError: cannot read properties of undefined";
const SIG = signature(ROW);
const DAY = 86_400_000;
const KEY = selfKey(new Date(Date.parse("2026-12-05T02:30:00Z")));
const LOG = "duty.err.log";
const ROOT = join(import.meta.dir, "..", ".tmp-lane-race");

const home = () => {
  const dir = join(ROOT, process.pid + "-" + Math.random().toString(36).slice(2));
  mkdirSync(join(dir, "state", "logs"), { recursive: true });
  mkdirSync(join(dir, "lanes"), { recursive: true });
  return dir;
};

const lane = (dir: string, key: string, status: string, closedAt?: string) =>
  writeFileSync(join(dir, "lanes", key + ".json"), JSON.stringify({ key, status, ...(closedAt ? { closedAt } : {}) }));

const scan = (dir: string, state: IncidentState, now: number): Scan => ({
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
  stat: () => ({ mtimeMs: now, size: 1 }),
  taken: takenStore(join(dir, "state", "fixer"), dir, () => now),
  open: (key) => laneOpen(dir, key),
});

const lines = (dir: string, ...rows: string[]) => writeFileSync(join(dir, "state", "logs", LOG), rows.join("\n"));

/** Three rows of `row` at the scan clock `now`, as the scanner would have counted them at its previous run. */
const seenBefore = (row: string, now: number): IncidentState => {
  const two = scanText({ offsets: {}, seen: {} }, LOG, `${row}\n${row}`, new Date(now - 3_600_000).toISOString());
  return scanText(two, LOG, row, new Date(now - 60_000).toISOString());
};

test("02:30 fixer takes the fault, 03:00 scan leaves it alone: one lane, no issue for it", async () => {
  const dir = home();
  try {
    const seen = scanText(
      scanText({ offsets: {}, seen: {} }, LOG, `${ROW}\n${ROW}`, "2026-12-05T02:00:00Z"),
      LOG,
      ROW,
      "2026-12-05T02:30:00Z",
    );
    const pick = pickCandidate(
      incidentCandidates(seen.seen, Date.parse("2026-12-05T02:30:00Z") - DAY),
      {},
      Date.parse("2026-12-05T02:30:00Z"),
    );
    expect(pick?.sig).toBe(SIG);
    takenStore(join(dir, "state", "fixer"), dir, () => Date.parse("2026-12-05T02:30:00Z")).record(KEY, pick!.sig);
    lane(dir, KEY, "working");
    lines(dir, OTHER, OTHER, OTHER);
    expect((await planScan(scan(dir, seen, Date.parse("2026-12-05T03:00:00Z")))).due).not.toContain(SIG);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fixer writes no lane file, so dori start is never refused; the taken record alone holds", async () => {
  const dir = home();
  try {
    const at = Date.parse("2026-12-05T02:35:00Z");
    takenStore(join(dir, "state", "fixer"), dir, () => at).record(KEY, SIG);
    expect(existsSync(join(dir, "lanes", KEY + ".json"))).toBe(false);
    expect((await planScan(scan(dir, seenBefore(ROW, at), at))).due).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a taken record with no lane file holds through the fixer's slow steps and expires after grace", () => {
  const dir = home();
  try {
    const at = Date.parse("2026-12-05T02:30:00Z");
    takenStore(join(dir, "state", "fixer"), dir, () => at).record(KEY, SIG);
    const keys = (t: number) => takenStore(join(dir, "state", "fixer"), dir, () => t).keys();
    expect(keys(at + TAKEN_GRACE_MS - 60_000)).toEqual([KEY]);
    expect(keys(at + TAKEN_GRACE_MS)).toEqual([]);
    expect(existsSync(join(dir, "state", "fixer", "taken", `${KEY}.json`))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fault a done lane worked on is not reported; one after its closedAt is", async () => {
  const dir = home();
  try {
    const early = Date.parse("2026-12-05T02:35:00Z");
    takenStore(join(dir, "state", "fixer"), dir, () => early).record(KEY, SIG);
    lane(dir, KEY, "working");
    const before = await planScan(scan(dir, seenBefore(ROW, early), early));
    expect(before.due).toEqual([]);

    const closedAt = "2026-12-05T04:00:00Z";
    lane(dir, KEY, "working", closedAt);
    const after = Date.parse("2026-12-05T05:00:00Z");
    const done = await planScan(scan(dir, before.state, after));
    expect(done.due).toEqual([]);
    expect(done.state.seen[SIG]?.handledBy).toBe(`${KEY}@${closedAt}`);

    const quiet = await planScan(scan(dir, done.state, after + 60_000));
    expect(quiet.due).toEqual([]);
    const later = scanText(quiet.state, LOG, `${ROW}\n${ROW}\n${ROW}`, new Date(after + DAY).toISOString());
    expect((await planScan(scan(dir, later, after + DAY))).due).toEqual([SIG]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fault a failed lane left is reported once the hold on the night's result is over", async () => {
  const dir = home();
  try {
    const at = Date.parse("2026-12-05T02:35:00Z");
    takenStore(join(dir, "state", "fixer"), dir, () => at).record(KEY, SIG);
    lane(dir, KEY, "not-done", "2026-12-05T04:00:00Z");
    const ended = Date.parse("2026-12-05T05:00:00Z");
    const plan = await planScan(scan(dir, seenBefore(ROW, at), ended));
    expect(plan.due).toEqual([]);
    const nextDay = await planScan(scan(dir, plan.state, ended + HANDLED_MS));
    expect(nextDay.due).toEqual([SIG]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fixer dropping its record (worktree failed) reports the fault at once", async () => {
  const dir = home();
  try {
    const at = Date.parse("2026-12-05T02:35:00Z");
    const store = takenStore(join(dir, "state", "fixer"), dir, () => at);
    store.record(KEY, SIG);
    store.drop(KEY);
    expect((await planScan(scan(dir, seenBefore(ROW, at), at))).due).toEqual([SIG]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a closed lane is closed by registry meaning: closedAt even while status still reads working", () => {
  const dir = home();
  try {
    lane(dir, KEY, "working");
    expect(laneOpen(dir, KEY)).toBe(true);
    lane(dir, KEY, "working", "2026-12-05T04:00:00Z");
    expect(laneOpen(dir, KEY)).toBe(false);
    lane(dir, KEY, "closed");
    expect(laneOpen(dir, KEY)).toBe(false);
    expect(laneOpen(dir, "nope")).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the offset key is the joined path, so a configured logDir with a trailing slash keeps its offsets", async () => {
  const dir = home();
  try {
    const seen: string[] = [];
    const at = Date.parse("2026-12-05T03:00:00Z");
    const state = (
      await planScan({
        ...scan(dir, { offsets: {}, seen: {} }, at),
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

test("a stale record is dropped and never hides a later night's record for the same fault", () => {
  const dir = home();
  try {
    const day1 = Date.parse("2026-12-04T02:30:00Z");
    const day2 = Date.parse("2026-12-05T02:30:00Z");
    const stale = selfKey(new Date(day1));
    takenStore(join(dir, "state", "fixer"), dir, () => day1).record(stale, SIG);
    takenStore(join(dir, "state", "fixer"), dir, () => day2).record(KEY, SIG);
    const store = takenStore(join(dir, "state", "fixer"), dir, () => day2);
    expect(store.ofKey(SIG)).toBe(KEY);
    expect(store.keys()).toEqual([KEY]);
    expect(existsSync(join(dir, "state", "fixer", "taken", `${stale}.json`))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt taken file is named and skipped; the other records still count", () => {
  const dir = home();
  try {
    const at = Date.parse("2026-12-05T02:35:00Z");
    takenStore(join(dir, "state", "fixer"), dir, () => at).record(KEY, SIG);
    writeFileSync(join(dir, "state", "fixer", "taken", "broken.json"), "{");
    const said = console.log;
    const lines: string[] = [];
    console.log = (line?: unknown) => void lines.push(String(line));
    try {
      expect(takenStore(join(dir, "state", "fixer"), dir, () => at).keys()).toEqual([KEY]);
    } finally {
      console.log = said;
    }
    expect(lines.some((l) => l.startsWith("FIXER_TAKEN_UNREADABLE broken.json"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fault a broken log line makes is what the fixer takes, not the lane key", () => {
  expect(SIG).not.toBe(KEY);
  expect(dueIncidents(seenBefore(ROW, Date.parse("2026-12-05T03:00:00Z")), 3)).toEqual([SIG]);
  expect(incidentCandidates({ [SIG]: { count: 9, lastAt: "2026-12-05T02:50:00Z" } }, DAY).map((c) => c.sig)).toEqual([
    SIG,
  ]);
});

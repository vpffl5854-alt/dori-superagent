/**
 * One night, in order: the fixer takes a fault at 02:30 and the scanner looks at 03:00. A fault must not get a lane and
 * an issue both (#22, LOW 2), and the two sides must not wait on each other.
 */
import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cfgOf, itemSource, openLanes } from "../src/fixer-places.ts";
import { takenStore } from "../src/fixer-taken.ts";
import { type IncidentFile, issueSig, issueStands, planScan, type Scan } from "../src/incident-scan.ts";
import { incidentCandidates, pickCandidate, selfKey } from "../src/fixer.ts";
import { dueIncidents, incidentKey, type IncidentState, laneHolds, scanText } from "../src/incidents.ts";

const FAULT = "READY_CLOSE fix-self-\\d+ failed in the pane";
const OTHER = "TypeError: cannot read properties of undefined";
const DAY = 86_400_000;
const NIGHT = Date.parse("2026-12-05T03:00:00Z");

const home = () => {
  const dir = join(tmpdir(), `dori-lane-race-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, "state", "logs"), { recursive: true });
  return dir;
};

const openLane = (dir: string, key: string, status = "working") => {
  mkdirSync(join(dir, "lanes"), { recursive: true });
  writeFileSync(join(dir, "lanes", `${key}.json`), JSON.stringify({ key, status }));
};

const scanOf = (dir: string, state: IncidentState, text: string, extra: Partial<Scan> = {}): Scan => ({
  state,
  logs: ["duty.err.log"],
  logDir: join(dir, "state", "logs"),
  threshold: 3,
  at: "2026-12-05T03:00:00Z",
  now: NIGHT,
  firstLook: 200_000,
  staleMs: 2 * DAY,
  read: (): { text: string; size: number } => ({ text, size: 512 }),
  stat: (): IncidentFile => ({ mtimeMs: NIGHT, size: 1 }),
  held: (sig) => {
    const taken = takenStore(join(dir, "state", "fixer"), dir);
    return laneHolds(sig, openLanes(dir), taken.of, (k) => itemSource(dir, k), issueSig, taken.keys());
  },
  ...extra,
});

const expectOneLaneNoOverlap = (sig: string, issues: string[], lanes: string[]) => {
  const key = incidentKey(sig);
  const laneHeld = lanes.includes(selfKey(new Date("2026-12-05T02:30:00Z")));
  expect(lanes.length).toBe(1);
  expect(issues.length).toBeLessThanOrEqual(1);
  expect(issues.includes(key) && laneHeld).toBe(false);
};

test("02:30 fixer takes the fault, 03:00 scan leaves it alone: one lane, no issue for it", async () => {
  const dir = home();
  try {
    const two: IncidentState = scanText({ offsets: {}, seen: {} }, "duty.err.log", `${FAULT}\n${FAULT}`, "t1");
    expect(dueIncidents(two, 3)).toEqual([]);
    const seen = scanText(two, "duty.err.log", FAULT, "2026-12-05T02:30:00Z");
    const fixAt = Date.parse("2026-12-05T02:30:00Z");
    const pick = pickCandidate(incidentCandidates(seen.seen, fixAt - DAY), {}, fixAt);
    expect(pick?.sig).toBe(FAULT);
    const key = selfKey(new Date(fixAt));
    takenStore(join(dir, "state", "fixer")).record(key, pick!.sig);
    openLane(dir, key);

    const plan = await planScan(scanOf(dir, seen, `${OTHER}\n${OTHER}\n${OTHER}`));
    const issues = plan.due.map(incidentKey);
    expectOneLaneNoOverlap(FAULT, issues, openLanes(dir));
    expect(issues).not.toContain(incidentKey(FAULT));
    expect(plan.due).toContain(OTHER);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lane opened between two scans is seen by the next one, and still only one lane exists", async () => {
  const dir = home();
  try {
    expect(openLanes(dir)).toEqual([]);
    const key = selfKey(new Date("2026-12-05T02:30:00Z"));
    takenStore(join(dir, "state", "fixer")).record(key, FAULT);
    openLane(dir, key);
    const plan = await planScan(scanOf(dir, { offsets: {}, seen: {} }, `${FAULT}\n${FAULT}\n${FAULT}\n${OTHER}`));
    expect(plan.due.map(incidentKey)).not.toContain(incidentKey(FAULT));
    expectOneLaneNoOverlap(FAULT, plan.due.map(incidentKey), openLanes(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a gone directory is no lane, and the issue-sig of a backlog source names its fault", async () => {
  const dir = home();
  try {
    expect(itemSource(dir, "fix-repo-16")).toBeUndefined();
    expect(issueSig("owner/repo#16")).toBe("issue owner/repo 16");
    expect(issueSig("https://github.com/owner/repo/issues/16")).toBeUndefined();
    expect(issueStands({ code: 1, out: "" })).toBe(true);
    expect(issueStands({ code: 0, out: '{"state":"CLOSED"}' })).toBe(false);
    expect(issueStands({ code: 0, out: '{"state":"OPEN"}' })).toBe(true);
    expect(issueStands({ code: 0, out: "not json" })).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the scanner also sees a hunted issue's lane, through its backlog item's source", () => {
  const dir = home();
  try {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    writeFileSync(join(dir, "backlog", "repo-16.json"), JSON.stringify({ id: "repo-16", source: "owner/repo#16" }));
    openLane(dir, "fix-repo-16", "waiting");
    expect(itemSource(dir, "fix-repo-16")).toBe("owner/repo#16");
    expect(
      laneHolds(
        issueSig("owner/repo#16")!,
        openLanes(dir),
        () => undefined,
        (k) => itemSource(dir, k),
        issueSig,
      ),
    ).toBe("fix-repo-16");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the window between the taken record and the lane file is still held, and a finished lane releases it", async () => {
  const dir = home();
  try {
    const key = selfKey(new Date("2026-12-05T02:30:00Z"));
    takenStore(join(dir, "state", "fixer"), dir).record(key, FAULT);
    expect(openLanes(dir)).toEqual([]);
    const inFlight = await planScan(scanOf(dir, { offsets: {}, seen: {} }, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(inFlight.due.map(incidentKey)).not.toContain(incidentKey(FAULT));

    openLane(dir, key, "done");
    const afterDone = await planScan(scanOf(dir, { offsets: {}, seen: {} }, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(afterDone.due).toContain(FAULT);
    openLane(dir, key, "lost");
    const afterLost = await planScan(scanOf(dir, { offsets: {}, seen: {} }, `${FAULT}\n${FAULT}\n${FAULT}`));
    expect(afterLost.due).toContain(FAULT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixer lane that closed no longer holds its fault, and the fixer never reads lanes back", () => {
  const dir = home();
  try {
    const key = selfKey(new Date("2026-12-05T02:30:00Z"));
    takenStore(join(dir, "state", "fixer"), dir).record(key, FAULT);
    openLane(dir, key, "done");
    expect(openLanes(dir)).toEqual([]);
    const taken = takenStore(join(dir, "state", "fixer"), dir);
    expect(laneHolds(FAULT, openLanes(dir), taken.of, () => undefined, undefined, taken.keys())).toBeUndefined();
    const seen = { [FAULT]: { count: 9, lastAt: "2026-12-05T02:50:00Z" } };
    expect(incidentCandidates(seen, Date.parse("2026-12-04T02:00:00Z")).map((c) => c.sig)).toEqual([FAULT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fixer's lanes and taken signatures live under the state directory of the home", () => {
  const dir = home();
  try {
    const c = cfgOf({ stateDir: join(dir, "state") } as never);
    expect(c.home).toBe(dir);
    const key = selfKey(new Date("2026-12-05T02:30:00Z"));
    takenStore(c.dir).record(key, FAULT);
    expect(takenStore(c.dir).of(key)).toBe(FAULT);
    expect(takenStore(c.dir, c.home).keys()).toEqual([key]);
    openLane(dir, key);
    expect(openLanes(c.home)).toEqual([key]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

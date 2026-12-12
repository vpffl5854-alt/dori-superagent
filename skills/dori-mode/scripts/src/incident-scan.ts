/**
 * One look at Dori's logs: reading them, reducing lines to signatures, and asking which are due, with the clock and the
 * lane list passed in so a test drives a night's order (fixer 02:30, scan 03:00) without sleeping.
 */
import { join } from "node:path";
import { dueIncidents, type Held, type IncidentState, scanText } from "./incidents.ts";

export type Plan = {
  readonly state: IncidentState;
  readonly due: string[];
};

export type Scan = {
  readonly state: IncidentState;
  readonly logs: readonly string[];
  readonly logDir: string;
  readonly noise?: readonly string[];
  readonly threshold: number;
  readonly now: number;
  readonly firstLook: number;
  readonly staleMs: number;
  /** The clock of this scan: log lines it counts are stamped with it, and it is never later than `now`. */
  readonly at?: string;
  /** The text a log gained since `offset` (its whole tail on a first look), and the size to remember next time. */
  readonly read: (path: string, offset: number) => { text: string; size: number };
  readonly stat: (path: string) => { readonly mtimeMs: number; readonly size: number };
  /** The lane still working on the fault (open, or starting and holding it), if any. */
  readonly held: (sig: string) => Held | undefined;
  /**
   * The lane that finished (`done` or `lost`) after taking the fault. A done lane may have been dropped and a lost one
   * never fixed anything, so occurrences only up to its end count as handled; one after it is a fault again.
   */
  readonly finished: (sig: string) => { lane: string; at: string } | undefined;
};

const startOf = (file: { mtimeMs: number; size: number }, s: Scan, known: number | undefined): number =>
  known ?? (s.now - file.mtimeMs > s.staleMs ? file.size : Math.max(0, file.size - s.firstLook));

/** `<lane key>@<ISO>`: the lane that worked on the fault and when it ended. */
export const handledBy = (lane: string, at: string): string => `${lane}@${at}`;

const endedAt = (seen: string): string | undefined => {
  const at = seen.lastIndexOf("@");
  return at < 0 ? undefined : seen.slice(at + 1);
};

export const planScan = async (s: Scan): Promise<Plan> => {
  const at = new Date(s.now).toISOString();
  let state = s.state;
  for (const f of s.logs) {
    const path = join(s.logDir, f);
    const { text, size } = s.read(path, startOf(s.stat(path), s, state.offsets[path]));
    state = {
      ...(text ? scanText(state, f, text, at, s.noise) : state),
      offsets: { ...state.offsets, [path]: size },
    };
  }
  for (const sig of dueIncidents(state, s.threshold)) {
    const seen = state.seen[sig];
    if (!seen || seen.handledBy || s.held(sig)) continue;
    const done = s.finished(sig);
    if (!done) continue;
    state = { ...state, seen: { ...state.seen, [sig]: { ...seen, handledBy: handledBy(done.lane, done.at) } } };
  }
  const due = dueIncidents(state, s.threshold).filter((sig) => {
    const seen = state.seen[sig];
    if (!seen || s.held(sig)) return false;
    const end = seen.handledBy ? endedAt(seen.handledBy) : undefined;
    return end === undefined || Date.parse(seen.lastAt) > Date.parse(end);
  });
  return { state, due };
};

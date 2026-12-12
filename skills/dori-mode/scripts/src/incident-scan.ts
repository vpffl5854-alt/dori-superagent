/**
 * One look at Dori's logs: reading them, reducing lines to signatures, and asking which are due, with the clock and the
 * night's taken records passed in so a test drives a night's order (fixer 02:30, scan 03:00) without sleeping.
 */
import { join } from "node:path";
import { HANDLED_MS, type Taken } from "./fixer-taken.ts";
import { dueIncidents, incidentKey, type IncidentState, scanText } from "./incidents.ts";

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
  /** The clock of this scan: the lines it counts and the end it records are stamped with it. */
  readonly now: number;
  readonly firstLook: number;
  readonly staleMs: number;
  /** The text a log gained since `offset` (its whole tail on a first look), and the size to remember next time. */
  readonly read: (path: string, offset: number) => { text: string; size: number };
  readonly stat: (path: string) => { readonly mtimeMs: number; readonly size: number };
  /** The night's taken records: a fault one of them holds, or an open lane started on it, is not reported. */
  readonly taken: Taken;
  /** Whether lane `key` is still open, by the registry's `statusOf` (a lane with `closedAt` is not). */
  readonly open: (key: string) => boolean;
};

/** `<lane key>@<ISO>`: the lane that took the fault and when its lane ended. */
export const handledBy = (lane: string, at: string): string => `${lane}@${at}`;

const endedAt = (seen: string): string | undefined => {
  const at = seen.lastIndexOf("@");
  return at < 0 ? undefined : seen.slice(at + 1);
};

const openLine = (path: string, s: Scan, known: number | undefined): number => {
  const file = s.stat(path);
  return known ?? (s.now - file.mtimeMs > s.staleMs ? file.size : Math.max(0, file.size - s.firstLook));
};

export const planScan = async (s: Scan): Promise<Plan> => {
  const at = new Date(s.now).toISOString();
  let state = s.state;
  for (const f of s.logs) {
    const path = join(s.logDir, f);
    const { text, size } = s.read(path, openLine(path, s, state.offsets[path]));
    state = { ...(text ? scanText(state, f, text, at, s.noise) : state), offsets: { ...state.offsets, [path]: size } };
  }
  /** The night's record for `sig` still in flight (lane open, or start not yet called): its key, or undefined. */
  const holding = (sig: string): string | undefined =>
    s.taken.keys().find((key) => s.taken.of(key) === sig && (s.open(key) || s.taken.endedAt(key) === undefined));
  /** The lane that finished after taking `sig`, and when it ended: its fault counts as worked on up to that moment. */
  const ended = (sig: string): { key: string; at: string } | undefined => {
    const key = s.taken.ofKey?.(sig);
    const end = key ? s.taken.endedAt(key) : undefined;
    return key && end ? { key, at: end } : undefined;
  };
  for (const sig of dueIncidents(state, s.threshold)) {
    const seen = state.seen[sig];
    if (!seen || seen.handledBy) continue;
    const still = holding(sig);
    if (still) {
      console.log(`INCIDENT_SKIP ${incidentKey(sig)} held by lane ${still}`);
      continue;
    }
    const done = ended(sig);
    if (done)
      state = { ...state, seen: { ...state.seen, [sig]: { ...seen, handledBy: handledBy(done.key, done.at) } } };
  }
  const due = dueIncidents(state, s.threshold).filter((sig) => {
    const seen = state.seen[sig];
    if (!seen || holding(sig)) return false;
    if (!seen.handledBy) return true;
    const end = endedAt(seen.handledBy);
    return end === undefined || s.now - Date.parse(end) >= HANDLED_MS || Date.parse(seen.lastAt) > Date.parse(end);
  });
  return { state, due };
};

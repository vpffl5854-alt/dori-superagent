/**
 * One look at Dori's logs: reading them, reducing lines to signatures, and asking which are due, with the clock and the
 * lane list passed in so a test drives a night's order (fixer 02:30, scan 03:00) without sleeping.
 */
import { dueIncidents, type IncidentState, scanText } from "./incidents.ts";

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
  readonly at: string;
  readonly now: number;
  readonly firstLook: number;
  readonly staleMs: number;
  /** The text a log gained since `offset` (its whole tail on a first look), and the size to remember next time. */
  readonly read: (path: string, offset: number) => { text: string; size: number };
  readonly stat: (path: string) => { readonly mtimeMs: number; readonly size: number };
  readonly held: (sig: string) => string | undefined;
};

const startOf = (file: { mtimeMs: number; size: number }, s: Scan, known: number | undefined): number =>
  known ?? (s.now - file.mtimeMs > s.staleMs ? file.size : Math.max(0, file.size - s.firstLook));

export const planScan = async (s: Scan): Promise<Plan> => {
  let state = s.state;
  for (const f of s.logs) {
    const path = `${s.logDir}/${f}`;
    const { text, size } = s.read(path, startOf(s.stat(path), s, state.offsets[path]));
    state = {
      ...(text ? scanText(state, f, text, s.at, s.noise) : state),
      offsets: { ...state.offsets, [path]: size },
    };
  }
  // dueIncidents already leaves out a reported signature: only open lanes are asked.
  return { state, due: dueIncidents(state, s.threshold).filter((sig) => !s.held(sig)) };
};

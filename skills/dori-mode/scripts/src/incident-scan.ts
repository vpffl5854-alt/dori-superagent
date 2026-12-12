/**
 * One look at Dori's logs: reading them, reducing lines to signatures, and asking which are due, with the clock, the
 * lane list and GitHub passed in so a test drives a night's order (fixer 02:30, scan 03:00) without sleeping.
 */
import { dueIncidents, type IncidentState, scanText } from "./incidents.ts";

/** A reported issue (`owner/repo#n`) and its signature stand for the same fault: one lane covers the other. */
export const issueSig = (source: string): string | undefined => {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(source);
  return m?.[1] && m[2] ? `issue ${m[1]} ${m[2]}` : undefined;
};

/** Whether `gh issue view --json state` still shows the issue open; a lookup that could not be read keeps its fault out. */
export const issueStands = (r: { code: number; out: string }): boolean => {
  if (r.code !== 0) return true;
  try {
    return !String((JSON.parse(r.out) as { state?: string }).state ?? "")
      .toUpperCase()
      .startsWith("CLOSED");
  } catch {
    return true;
  }
};

export type IncidentFile = { readonly offset?: number; readonly mtimeMs: number; readonly size: number };

export type IncidentRead = (path: string, offset: number, at: number) => { text?: string; size: number };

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
  readonly read: IncidentRead;
  readonly stat: (path: string) => IncidentFile;
  readonly held: (sig: string) => string | undefined;
  readonly issueOpen?: (issue: string) => Promise<boolean>;
};

const firstLook = (file: IncidentFile, s: Scan, known: number | undefined): number =>
  known ?? (s.now - file.mtimeMs > s.staleMs ? file.size : Math.max(0, file.size - s.firstLook));

export const planScan = async (s: Scan): Promise<Plan> => {
  let state = s.state;
  for (const f of s.logs) {
    const path = `${s.logDir}/${f}`;
    const { text = "", size } = s.read(path, firstLook(s.stat(path), s, state.offsets[path]), s.now);
    state = {
      ...(text ? scanText(state, f, text, s.at, s.noise) : state),
      offsets: { ...state.offsets, [path]: size },
    };
  }
  const held = new Set<string>();
  const open = new Map<string, boolean>();
  const due = dueIncidents(state, s.threshold);
  for (const sig of due) {
    if (s.held(sig)) {
      held.add(sig);
      continue;
    }
    const issue = state.seen[sig]?.issue;
    if (!issue) continue;
    if (!open.has(issue)) open.set(issue, s.issueOpen ? await s.issueOpen(issue) : true);
    if (open.get(issue)) held.add(sig);
  }
  return { state, due: due.filter((sig) => !held.has(sig)) };
};

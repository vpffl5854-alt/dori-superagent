/**
 * The run's wait on a password sheet, in the step loop of mac-goal.ts. A sheet on screen stops the run until the owner
 * types it (screen sharing from the phone) and it closes. One that was already up before this run acted was left by an
 * earlier request: it is not this task's to wait on, and waiting on it (a minute, then Escape) lost a read-only check
 * overnight (2026-12-03). A sheet is judged once per run, and every wait runs at most once per window.
 */
import type { Turn } from "./mac-brain.ts";

/** `acted`: the run did more than look, so a sheet on screen is its own; only then is it waited on. */
export type Sheets = {
  readonly acted: boolean;
  readonly stale: Set<string>;
  readonly noted: Set<string>;
};

export type Asked = { readonly wait: boolean; readonly closed: boolean };

/** `where` is the sheet's name in the history ("맥 암호 창", "메시지 암호 창"). */
export const waitSheet = async (
  s: Sheets,
  id: string,
  where: string,
  history: Turn[],
  wait: (() => Promise<boolean>) | undefined,
): Promise<Asked> => {
  if (!s.acted) s.stale.add(id);
  const gone = "이전 요청에서 뜬 창이라 이번 일은 기다리지 않았어요";
  if (s.stale.has(id)) {
    if (!s.noted.has(id)) {
      s.noted.add(id);
      history.push({ act: where, result: gone });
    }
    return { wait: false, closed: true };
  }
  // Judged once: a wait that gave up would send Escape to the owner's sheet again each turn, and that Escape lands on
  // whatever has focus on their Mac.
  s.stale.add(id);
  const closed = !!wait && (await wait());
  if (closed) history.push({ act: where, result: "지브가 넣었어요" });
  return { wait: true, closed };
};

/** A stale sheet that has gone is forgotten, so a window id the system reuses later is judged anew. */
export const forgetGone = (s: Sheets, seen: readonly string[], up: ReadonlySet<string>): void => {
  for (const id of [...s.stale])
    if (!seen.includes(id) && !up.has(id)) {
      s.stale.delete(id);
      s.noted.delete(id);
    }
};

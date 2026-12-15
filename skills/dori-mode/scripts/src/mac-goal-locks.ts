/**
 * A password window, or a password sheet inside the app's window, while 맥손 works (지브 2026-12-03): the owner types
 * it and the task goes on once it is gone. One that was already up before this run acted was left by an earlier
 * request: it is not this task's to wait on, and waiting on it (a minute, then Escape) lost a read-only check overnight.
 * Moved out of mac-goal.ts as it was (Harness-Core 2단계), so that file keeps room for the state machine.
 */
import type { Turn } from "./mac-brain.ts";
import type { Win } from "./mac.ts";

export const LOCK_STUCK = "맥 암호 창이 닫히지 않아서 멈췄어요";

export const passwordLocks = (
  waitPassword: ((app: string, inWindow?: string) => Promise<boolean>) | undefined,
  history: Turn[],
) => {
  const stale = new Set<string>();
  const noted = new Set<string>();
  return {
    /** "waited": the owner typed it (read the screen again); "stale": not this run's; "stuck": it never closed. */
    wait: async (app: string, id: string, acted: boolean): Promise<"waited" | "stale" | "stuck"> => {
      if (!acted) stale.add(id);
      if (stale.has(id)) {
        if (!noted.has(id)) {
          noted.add(id);
          history.push({ act: "맥 암호 창", result: "이전 요청에서 뜬 창이라 이번 일은 기다리지 않았어요" });
        }
        return "stale";
      }
      if (!waitPassword || !(await waitPassword(app, id))) return "stuck";
      history.push({ act: "맥 암호 창", result: "지브가 넣었어요" });
      return "waited";
    },
    /** A stale sheet that has gone is forgotten, so a window id the system reuses later is judged anew. */
    forget: (seen: readonly (string | undefined)[], wins: readonly Win[]): void => {
      for (const id of [...stale])
        if (!seen.includes(id) && !wins.some((x) => x.id === id)) {
          stale.delete(id);
          noted.delete(id);
        }
    },
  };
};

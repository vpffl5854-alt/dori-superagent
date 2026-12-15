/**
 * Harness-Core 2단계(docs/harness-core.md): 맥손 한 일의 상태 기계. 순수 함수만 있다 — 어떤 상태에서 어디로 갈 수
 * 있는지(이동표), 턴 한도(25, 지금 값 그대로), 실행에서 의도로 되돌아가는 한도(2). runGoal(mac-goal.ts)은 단계마다
 * move 를 거치고, 지나온 길(trail)은 결과에 남는다. 허용되지 않은 이동은 거절되고 상태는 그대로다.
 */
import { MAX_TURNS } from "./mac-brain.ts";

export type GoalState =
  | "IDLE"
  | "INTENT_RESOLVED"
  | "AUTH_VERIFIED"
  | "STEP_EXECUTION"
  | "HUMAN_APPROVAL_GATE"
  | "COMPLETED"
  | "FAILED";

/** Where each state may go. COMPLETED and FAILED end the run. */
export const MOVES: Readonly<Record<GoalState, readonly GoalState[]>> = {
  IDLE: ["INTENT_RESOLVED", "FAILED"],
  INTENT_RESOLVED: ["STEP_EXECUTION", "FAILED"],
  STEP_EXECUTION: ["STEP_EXECUTION", "AUTH_VERIFIED", "HUMAN_APPROVAL_GATE", "INTENT_RESOLVED", "COMPLETED", "FAILED"],
  AUTH_VERIFIED: ["STEP_EXECUTION", "FAILED"],
  HUMAN_APPROVAL_GATE: ["STEP_EXECUTION", "FAILED"],
  COMPLETED: [],
  FAILED: [],
};
/** Going back from doing to the intent (asking the gate again) is allowed this many times in one run. */
export const MAX_BACKS = 2;

export type Step = { readonly from: GoalState; readonly to: GoalState; readonly why: string };
export type Machine = {
  readonly state: GoalState;
  readonly turns: number;
  readonly backs: number;
  readonly trail: readonly Step[];
};

export const start = (): Machine => ({ state: "IDLE", turns: 0, backs: 0, trail: [] });

/**
 * One move. `turn` marks the start of a new model turn (it counts against MAX_TURNS); coming back to the steps after
 * the owner typed a password is the same turn going on. A held task (진행/버리기) ends in HUMAN_APPROVAL_GATE.
 */
export const move = (
  m: Machine,
  to: GoalState,
  why: string,
  o: { readonly turn?: boolean } = {},
): { readonly m: Machine } | { readonly refused: string } => {
  if (!MOVES[m.state].includes(to)) return { refused: `${m.state} 에서 ${to} 로는 못 가요` };
  const turns = m.turns + (o.turn ? 1 : 0);
  if (turns > MAX_TURNS) return { refused: `${MAX_TURNS}번 해도 끝나지 않았어요` };
  const back = m.state === "STEP_EXECUTION" && to === "INTENT_RESOLVED";
  if (back && m.backs >= MAX_BACKS) return { refused: `의도로 ${MAX_BACKS}번 넘게 되돌아갈 수 없어요` };
  return {
    m: { state: to, turns, backs: m.backs + (back ? 1 : 0), trail: [...m.trail, { from: m.state, to, why }] },
  };
};

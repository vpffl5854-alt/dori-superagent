/** The goal report's lines: what happened, in the order the owner reads it, kept apart so mac-do stays small. */
import type { GoalResult } from "./mac-goal.ts";

export const goalReport = (goal: string, g: GoalResult & { replayed: boolean }): string =>
  [
    `${g.ok ? "맥 작업 끝" : g.held ? "맥 작업 승인 대기" : g.intent?.missing.length ? "맥 작업 되묻기" : "맥 작업 실패"}: ${goal}`,
    g.text,
    ...(g.history.length ? ["한 일:", ...g.history.map((h, i) => `${i + 1}. ${h.act} → ${h.result}`)] : []),
    g.replayed ? "모델: 안 씀 (배운 순서)" : `모델: ${g.tiers.join(" → ") || "-"}`,
    ...(g.ok && g.recipe ? ["다음엔 이 순서를 그대로 해요 (모델 없이)"] : []),
  ].join("\n");

/** Hands the result to the asker's own command too (`reply`, e.g. doritalk-say for a 도리톡 room): `… [--photo F] "<text>"`. */

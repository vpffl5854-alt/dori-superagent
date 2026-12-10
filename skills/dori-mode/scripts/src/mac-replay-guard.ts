import { dangerousSteps } from "./mac.ts";

/** Apps whose windows are permission prompts (mac-consent.ts's PROMPT_APPS): a confirmation for the owner, not a step. */
const PROMPT_APPS = /usernotificationcenter|securityagent|coreservicesuiagent|coreauth/i;

/**
 * Why a learned recipe must not replay itself, or `undefined` when it may. A recipe holding an approve-held step
 * (보내기, 삭제, `cmd+delete`) is never pressed without the owner's 진행 (harness-core.md §3). A permission prompt on
 * screen is the owner's yes or no, and a replay must not work around it either.
 */
export const replayHolds = (steps: readonly string[], apps: readonly string[]): string[] | undefined => {
  const held = dangerousSteps(steps);
  if (held.length) return held;
  const prompt = apps.find((a) => PROMPT_APPS.test(a));
  return prompt ? [`${prompt} 권한 창`] : undefined;
};

/**
 * The owner's other alerts go to 키키 (도리톡): the 도리방 Telegram send is gone, and the 도리 bot's room carries the line
 * instead. It is the briefing's own path (briefing-doritalk.ts postDoritalk: the hub key, the bot of r_dori or the named
 * room, no buttons unless the alert asks the owner a yes/no question), so there is one way into 키키 and one place to fix
 * it. The failure is the caller's to log, as a failed Telegram ring used to be; this returns "sent" or why not and never
 * throws.
 */
import {
  type DoritalkBriefingConfig,
  doritalkCardBody,
  doritalkDeps,
  type DoritalkDeps,
  type DoritalkPress,
  postDoritalk,
} from "./briefing-doritalk.ts";
import type { DoriConfig } from "./config.ts";

/** The briefing's own door and room setting (on unless false): the alerts arrive where the briefing does. */
export const alertTarget = (config: DoriConfig): DoritalkBriefingConfig | undefined =>
  (config as { briefing?: { doritalk?: DoritalkBriefingConfig } }).briefing?.doritalk;

export const postDoritalkAlert = (
  config: DoriConfig,
  text: string,
  deps: DoritalkDeps = doritalkDeps,
): Promise<string> => postDoritalk(alertTarget(config), text, [], deps, undefined, doritalkCardBody);

/** An alert that asks the owner a yes/no question: the same alert path with [승인]/[거절] press buttons. */
export const postDoritalkAsk = (
  config: DoriConfig,
  text: string,
  presses: readonly DoritalkPress[],
  deps: DoritalkDeps = doritalkDeps,
): Promise<string> => postDoritalk(alertTarget(config), text, [], deps, presses, doritalkCardBody);

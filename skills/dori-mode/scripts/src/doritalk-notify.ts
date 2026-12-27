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
  type DoritalkFile,
  type DoritalkPress,
  postDoritalk,
} from "./briefing-doritalk.ts";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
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

/** 키키 takes a file as a data: URL of at most this many characters (about 6 MB of file). */
const FILE_MAX = 8_000_000;
const TYPES: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".md": "text/markdown",
  ".txt": "text/plain",
};

/** An alert with a file, on the same path as any other alert; "sent" or why not, never throws. */
export const postDoritalkFile = async (
  config: DoriConfig,
  text: string,
  path: string,
  deps: DoritalkDeps = doritalkDeps,
): Promise<string> => {
  let sending: DoritalkFile;
  try {
    const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
    sending = { file: `data:${type};base64,${readFileSync(path).toString("base64")}`, name: basename(path) };
  } catch {
    return "파일을 못 읽었어요";
  }
  if (sending.file.length > FILE_MAX) return "키키에 보내기엔 파일이 너무 커요";
  return postDoritalk(alertTarget(config), text, [], deps, undefined, doritalkCardBody, sending);
};

/** Tries a 키키 post again after a pause while it fails, so one refusal or one dropped line does not lose it. */
export const retried = async (
  post: () => Promise<string>,
  tries = 3,
  waitMs = process.env["NODE_ENV"] === "test" ? 0 : 70_000,
): Promise<string> => {
  let result = await post();
  for (let i = 1; i < tries && result !== "sent" && result !== "off"; i++) {
    await Bun.sleep(waitMs);
    result = await post();
  }
  return result;
};

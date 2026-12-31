/** Where a rendered short and its notices go: 키키, else Telegram; its own module so cli-shorts.ts stays under the line cap. */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { DoriConfig } from "./config.ts";
import { fill } from "./config.ts";
import { type DoritalkDeps, doritalkDeps } from "./briefing-doritalk.ts";
import { postDoritalkAlert, postDoritalkFile } from "./doritalk-notify.ts";
import { fetchHttp } from "./messenger/http.ts";
import { sentLogFor } from "./messenger/sent-log.ts";
import { Telegram, type TgTarget } from "./messenger/telegram.ts";
import { realClock, run } from "./run.ts";
import { ShortsError, type ShortsConfig } from "./shorts.ts";

export type Sender = { text(text: string): Promise<string>; video(file: string, caption: string): Promise<string> };

/** Bot API when DORI_TELEGRAM_TOKEN is set, else the argv (agent-telegrambot), whose posts are not in the sent log. */
export const shortsSender = (
  cfg: ShortsConfig,
  config: DoriConfig,
  deps: DoritalkDeps = doritalkDeps,
): Sender | null => {
  const telegram = telegramSender(cfg, config);
  if (!telegram) return null;
  return {
    text: async (text) => ((await postDoritalkAlert(config, text, deps)) === "sent" ? "kiki" : telegram.text(text)),
    video: async (file, caption) =>
      (await postDoritalkFile(config, caption, file, deps)) === "sent" ? "kiki" : telegram.video(file, caption),
  };
};

const telegramSender = (cfg: ShortsConfig, config: DoriConfig): Sender | null => {
  const chat = cfg.sendChat;
  if (!chat) return null;
  const token = process.env["DORI_TELEGRAM_TOKEN"];
  if (token) {
    const tg = new Telegram(fetchHttp, realClock, token, undefined, sentLogFor(config));
    const target: TgTarget = { chatId: chat, ...(cfg.sendThread ? { threadId: cfg.sendThread } : {}) };
    return {
      text: async (text) => String(await tg.send(target, text)),
      video: async (file, caption) =>
        String(await tg.sendVideo(target, new Uint8Array(readFileSync(file)), basename(file), caption)),
    };
  }
  const { sendTextArgv: textArgv, sendVideoArgv: videoArgv } = cfg;
  if (!textArgv?.length || !videoArgv?.length) return null;
  const send = async (argv: readonly string[]) => {
    const r = await run(argv, { timeoutMs: 120_000 });
    if (r.code !== 0) throw new ShortsError(`send failed (exit ${r.code}): ${r.err.slice(0, 200)}`);
    return r.out.slice(0, 80) || "ok";
  };
  return {
    text: (text) => send(fill(textArgv, { chat, text })),
    video: (file, caption) => send(fill(videoArgv, { chat, file, caption })),
  };
};

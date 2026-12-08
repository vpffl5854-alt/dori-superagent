import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import type { Telegram } from "./messenger/telegram.ts";
import type { Engine } from "./mac-engine.ts";
import { isPasswordApp, type Win } from "./mac.ts";
import { macDir, newId, stopPath } from "./mac-jobs.ts";
import { type AskOpener, type Say, waitPassword } from "./mac-password.ts";

export const PASSWORD_ASK_TEXT = "이 작업은 맥 암호가 필요해요. 넣어 주시면 시작할게요.";

export const askDir = (config: DoriConfig, id: string): string => {
  const dir = macDir(config, "asks");
  mkdirSync(dir, { recursive: true });
  return `${dir}/${id}`;
};

/** Where the owner's sealed password lands for an ask (the page's request id is the ask's id). */
export const pwFile = (config: DoriConfig, id: string): string => `${askDir(config, id)}/sealed`;

/** 도리방's 진행 on the ask: the waiting task may start. */
export const goPasswordAsk = (config: DoriConfig, id: string): void => writeFileSync(askDir(config, id), "go");

const page = (cfg: DoriConfig): string =>
  (cfg as { mac?: { passwordPage?: string } }).mac?.passwordPage ?? "https://doritalk.lsh5854.workers.dev/pw";
const askKeyboard = (cfg: DoriConfig, id: string): Record<string, unknown> => ({
  inline_keyboard: [
    [
      { text: "진행", callback_data: `mac:go:${id}` },
      { text: "🔐 맥 암호 넣기", web_app: { url: `${page(cfg)}#ask=${id}` } },
    ],
  ],
});

const sheetUp = async (engine: Engine, inWindow?: string): Promise<boolean> => {
  const wins = ((await engine.call("windows")).result as Win[] | undefined) ?? [];
  return Boolean(inWindow ? wins.some((w) => w.id === inWindow) : wins.some((w) => isPasswordApp(w.app)));
};

/** 도리방's answer to a 🔐 page opened from an ask: the sealed text goes to that ask, and the owner hears it. */
export const answerAsk = async (
  config: DoriConfig,
  tg: Telegram,
  chatId: number,
  id: string,
  sealed: string,
): Promise<boolean> => {
  if (!existsSync(askDir(config, id))) return false;
  writeFileSync(pwFile(config, id), sealed, { mode: 0o600 });
  await tg.send({ chatId }, "암호를 받았어요. 맥손이 이어서 할게요");
  return true;
};

/**
 * Ask in 도리방 before the task touches the Mac; waitPassword then waits as it always did (진행 starts the task with the
 * ask's sheet up and ready, a sheet already up is waited on, and 멈춰 or a wait that runs out answers no).
 */
export const askPasswordFirst = async (
  config: DoriConfig,
  engine: Engine,
  app: string,
  inWindow?: string,
  o: { said?: Say } = {},
): Promise<boolean> => {
  const bot = dorichatBot(config);
  const chat = bot?.cfg.chatId;
  if (!chat) return true;
  const say: Say =
    o.said ??
    (async (text, markup) =>
      void (await bot.tg.call("sendMessage", { chat_id: chat, text, ...(markup ? { reply_markup: markup } : {}) })));
  const dir = macDir(config, "asks");
  for (const old of readdirSync(dir)) rmSync(`${dir}/${old}`, { recursive: true, force: true });
  const id = newId();
  const queued = askDir(config, id);
  const pressed = async (): Promise<boolean> =>
    (existsSync(queued) || existsSync(pwFile(config, id))) &&
    !existsSync(stopPath(config)) &&
    (await sheetUp(engine, inWindow));
  const opener: AskOpener = async ({ ask }) => {
    console.log(`MAC_PASSWORD_ASK ${id} ${app} sent`);
    await say(ask, askKeyboard(config, id));
  };
  try {
    return await waitPassword(config, engine, app, say, inWindow, {
      progress: pressed,
      ask: PASSWORD_ASK_TEXT,
      opener,
      ...(inWindow ? { inWindow } : {}),
    });
  } finally {
    rmSync(queued, { force: true });
    rmSync(pwFile(config, id), { force: true });
  }
};

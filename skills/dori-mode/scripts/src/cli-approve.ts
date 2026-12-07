/**
 * dori approve iphone --kind K --target T [--shot PNG]: the iPhone hand's AGENT_IPHONE_APPROVE_CMD. Exits 0 only when
 * the owner pressed 진행 in 도리방; 버리기, ten minutes, 멈춰, no 도리방 bot and every error exit 1. The kind and target
 * may also come as the two words after `iphone` (the hand appends them to the command it is given).
 */
import { rmSync } from "node:fs";
import { type Command, die } from "./cli-context.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { askIphone, inTemp } from "./iphone-approve.ts";

const USAGE = "dori approve iphone --kind K --target T [--shot PNG]";

const approve: Command = async ({ config, positionals, opt }) => {
  const [what, k, t] = positionals;
  const shot = opt("shot");
  const kind = opt("kind") || k;
  const target = opt("target") || t;
  const bot = dorichatBot(config);
  const chatId = bot?.cfg.chatId;
  if (what !== "iphone" || !kind || !target || !bot || !chatId) {
    if (shot && inTemp(shot)) rmSync(shot, { force: true });
    return die(bot && chatId ? USAGE : "IPHONE_REFUSED no 도리방 bot (dorichat.tokenFile / chatId)");
  }
  let stop = false;
  const onSignal = () => {
    stop = true;
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  const ok = await askIphone(
    config,
    { kind, target, ...(shot ? { shot } : {}) },
    {
      say: async (text, markup) =>
        (
          await bot.tg.call<{ message_id: number }>("sendMessage", {
            chat_id: chatId,
            text,
            ...(markup ? { reply_markup: markup } : {}),
          })
        ).message_id,
      photo: async (bytes, filename, caption) => void (await bot.tg.sendPhoto({ chatId }, bytes, filename, caption)),
      clear: (messageId) => bot.tg.clearMarkup({ chatId }, messageId),
      aborted: () => stop,
    },
  ).catch((e: unknown) => {
    console.log(`IPHONE_APPROVE_ERROR ${String(e).slice(0, 200)}`);
    return false;
  });
  console.log(ok ? "IPHONE_APPROVED" : "IPHONE_REFUSED");
  process.exitCode = ok ? 0 : 1;
};

export const approveCommands: Readonly<Record<string, Command>> = { approve };

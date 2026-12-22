/**
 * dori approve iphone --kind K --target T [--shot PNG]: the iPhone hand's AGENT_IPHONE_APPROVE_CMD. Exits 0 only when
 * the owner pressed 진행 in 도리방; 버리기, ten minutes, 멈춰, no 도리방 bot and every error exit 1. The kind and target
 * may also come as the two words after `iphone` (the hand appends them to the command it is given).
 */
import { rmSync } from "node:fs";
import { type Command, die } from "./cli-context.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { kikiChatOf } from "./doritalk-chat.ts";
import { askIphone, ownShot } from "./iphone-approve.ts";

const USAGE = "dori approve iphone --kind K --target T [--shot PNG]  |  dori approve iphone K T";

const approve: Command = async ({ config, positionals, opt }) => {
  const [what, k, t] = positionals;
  const shot = opt("shot");
  const kind = opt("kind") || k;
  const target = opt("target") || t;
  // 키키가 기본 창구다(설정 mac.chat). 텔레그램은 mac.chat === "telegram" 이거나 키키가 거절했을 때만 받친다.
  const mode = (config as { mac?: { chat?: string } }).mac?.chat ?? "kiki";
  const kiki = mode === "telegram" ? undefined : kikiChatOf(config);
  // askIphone's own failures come back as a rejected promise (caught below); this is the one call outside it.
  const bot = (() => {
    try {
      return dorichatBot(config);
    } catch (e) {
      console.log(`IPHONE_APPROVE_ERROR ${String(e).slice(0, 200)}`);
      return undefined;
    }
  })();
  const chatId = bot?.cfg.chatId;
  const tgReady = Boolean(bot && chatId);
  // Either the flags or the two words after `iphone`, never a mix or extra words (a stray flag's value lands here).
  const words = opt("kind") || opt("target") ? 1 : 3;
  if (what !== "iphone" || !kind || !target || positionals.length > words || (!kiki && !tgReady)) {
    if (shot && ownShot(shot)) rmSync(shot, { force: true });
    return die(
      kiki || tgReady ? `IPHONE_REFUSED ${USAGE}` : "IPHONE_REFUSED no 도리방 bot (dorichat.tokenFile / chatId)",
    );
  }
  // A signal is a no at once: the hold is taken back first (a press after it finds nothing), then the process ends.
  let drop: (() => void) | undefined;
  const onSignal = () => {
    drop?.();
    console.log("IPHONE_APPROVE_SIGNAL IPHONE_REFUSED");
    process.exit(1);
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  // 키키로 보내고 거절(reject)이면 텔레그램(있으면)으로 받친다. 한 번 받치면 그 뒤도 텔레그램이고,
  // 사진이 이미 키키로 나갔으면 텔레그램에도 다시 보낸다(한 승인의 사진·질문이 두 채널로 쪼개지지 않게).
  let useTg = !kiki;
  let lastPhoto: { bytes: Uint8Array<ArrayBuffer>; filename: string; caption: string } | undefined;
  let photoOnKiki = false;
  const tgPhoto = async (p: { bytes: Uint8Array<ArrayBuffer>; filename: string; caption: string }) => {
    await bot!.tg.sendPhoto({ chatId: chatId! }, p.bytes, p.filename, p.caption);
  };
  const via = async <T>(k: () => Promise<T>, t: () => Promise<T>): Promise<T> => {
    if (useTg) return t();
    try {
      return await k();
    } catch (e) {
      if (!tgReady) throw e;
      console.log(`IPHONE_APPROVE_KIKI_FALLBACK ${String(e).slice(0, 160)}`);
      useTg = true;
      if (photoOnKiki && lastPhoto) await tgPhoto(lastPhoto).catch(() => {});
      return t();
    }
  };
  const tgSay = async (text: string, markup?: unknown) =>
    (
      await bot!.tg.call<{ message_id: number }>("sendMessage", {
        chat_id: chatId!,
        text,
        ...(markup ? { reply_markup: markup } : {}),
      })
    ).message_id;
  const ok = await askIphone(
    config,
    { kind, target, ...(shot ? { shot } : {}) },
    {
      say: (text, markup) =>
        via(
          async () => Number(((await kiki!.markup(text, markup)) as { id?: number } | undefined)?.id) || 0,
          () => tgSay(text, markup),
        ),
      photo: (bytes, filename, caption) =>
        via(
          async () => {
            await kiki!.photo(bytes, filename, caption);
            lastPhoto = { bytes, filename, caption };
            photoOnKiki = true;
          },
          async () => {
            await tgPhoto({ bytes, filename, caption });
          },
        ),
      clear: (messageId) =>
        via(
          async () => {},
          () => bot!.tg.clearMarkup({ chatId: chatId! }, messageId),
        ),
      onHold: (f) => {
        drop = f;
      },
    },
  ).catch((e: unknown) => {
    console.log(`IPHONE_APPROVE_ERROR ${String(e).slice(0, 200)}`);
    return false;
  });
  console.log(ok ? "IPHONE_APPROVED" : "IPHONE_REFUSED");
  // A 도리방 call left hanging past its deadline must not keep the process (and the hand) waiting.
  process.exit(ok ? 0 : 1);
};

export const approveCommands: Readonly<Record<string, Command>> = { approve };

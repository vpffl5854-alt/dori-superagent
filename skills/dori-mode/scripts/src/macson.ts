/**
 * 슈퍼도리 ↔ 맥손. 맥손 lives in its own repository (지브 결정 2026-12-15), checked out on the Mac at `~/macson` by
 * default (config `macson.dir`, or `DORI_MACSON_DIR`). Everything here that touches 맥손 goes through `openMacson`:
 * where it is missing (the public CI, someone else's computer) only 맥손's features say so and the rest runs as before.
 * The contract is `macson-contract.ts`, a byte-for-byte copy of 맥손's `src/mac-host.ts`; a 맥손 whose copy differs is
 * not loaded, so the two repositories always change together (the deploy takes both at once).
 * `superagentHost` is 슈퍼도리's filling of MacHost: the very functions 맥손 imported before it moved out.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readSecretValue, writeSecretOnce } from "../../../../src/vault.ts";
import { sendCmd } from "./browser-bridge.ts";
import { type DoriConfig, expandHome } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { kikiChatOf } from "./doritalk-chat.ts";
import type { MacChat, MacConfig, MacHost, Macson } from "./macson-contract.ts";
import { askOmoProvider, withImage } from "./omo-provider.ts";
import { run } from "./run.ts";
import { smsFetchOf, waitSms } from "./sms.ts";

const tgChatOf = (config: DoriConfig): MacChat | undefined => {
  let bot: ReturnType<typeof dorichatBot>;
  try {
    bot = dorichatBot(config);
  } catch (e) {
    console.log(`MACSON_TG_CHAT_ERROR ${String(e).slice(0, 160)}`);
    return undefined;
  }
  const chatId = bot?.cfg.chatId;
  if (!bot || !chatId) return undefined;
  return {
    send: (text) => bot.tg.send({ chatId }, text),
    markup: (text, reply_markup) =>
      bot.tg.call("sendMessage", { chat_id: chatId, text, ...(reply_markup ? { reply_markup } : {}) }),
    photo: (bytes, filename, caption) => bot.tg.sendPhoto({ chatId }, bytes, filename, caption),
  };
};

/** 키키(도리톡)가 기본 창구다(설정 mac.chat). 텔레그램은 mac.chat === "telegram" 일 때만. 키키가 거절하면 그때 텔레그램(있으면)으로 받친다. */
export const chatOf = (config: DoriConfig): MacChat | undefined => {
  const mode = (config as { mac?: { chat?: string } }).mac?.chat ?? "kiki";
  if (mode === "telegram") return tgChatOf(config);
  const kiki = kikiChatOf(config);
  if (!kiki) return tgChatOf(config);
  let tg: MacChat | undefined | null = null;
  const tgOf = () => (tg === null ? (tg = tgChatOf(config)) : tg);
  // 키키가 한 번 실패하면 이 인스턴스는 그 뒤로 텔레그램으로 고정한다(한 프롬프트가 두 곳으로 쪼개지거나 매번 timeout 을 다시 내지 않게).
  let fellBack = false;
  const call = async <T>(k: () => Promise<T>, t: (c: MacChat) => Promise<T>): Promise<T> => {
    if (fellBack) {
      const c = tgOf();
      if (!c) throw new Error("키키에 못 보내고 텔레그램도 없어요");
      return t(c);
    }
    try {
      return await k();
    } catch (e) {
      const c = tgOf();
      if (!c) throw e;
      fellBack = true;
      console.log(`MACSON_CHAT_FALLBACK ${String(e).slice(0, 160)}`);
      return t(c);
    }
  };
  return {
    send: (text) =>
      call(
        () => kiki.send(text),
        (c) => c.send(text),
      ),
    markup: (text, reply_markup) =>
      call(
        () => kiki.markup(text, reply_markup),
        (c) => c.markup(text, reply_markup),
      ),
    photo: (bytes, filename, caption) =>
      call(
        () => kiki.photo(bytes, filename, caption),
        (c) => c.photo(bytes, filename, caption),
      ),
  };
};

/** 슈퍼도리's MacHost: its config, 도리방 bot, `run`, browser bridge, SMS door, OmO providers and vault. */
export const superagentHost = (config: DoriConfig): MacHost => {
  // 말 걸기 창구는 처음 부를 때 한 번만 만든다: 맥손이 host.chat() 를 메시지마다 불러도 키키→텔레그램 고정(sticky)과 봇 캐시가 이어진다.
  let chat: MacChat | undefined | null = null;
  return {
    stateDir: config.stateDir,
    mac: (config as { mac?: MacConfig }).mac ?? {},
    chat: () => (chat === null ? (chat = chatOf(config)) : chat),
    run,
    browser: (cmd) => sendCmd(config, cmd),
    sms: { fetch: () => smsFetchOf(), wait: waitSms },
    ask: (provider, model, prompt, timeoutMs) => askOmoProvider(provider, model, prompt, timeoutMs),
    withImage: (text, bytes) => withImage(text, bytes),
    secrets: { read: (dir, name) => readSecretValue(dir, name), writeOnce: writeSecretOnce },
  };
};

/** Where 맥손's checkout is: `DORI_MACSON_DIR`, then config `macson.dir`, then `~/macson`. */
export const macsonDir = (config: DoriConfig, env: NodeJS.ProcessEnv = process.env): string => {
  const home = env["HOME"] || homedir();
  const set = env["DORI_MACSON_DIR"] || (config as { macson?: { dir?: string } }).macson?.dir;
  return set ? expandHome(set, home) : join(home, "macson");
};

const CONTRACT = join(import.meta.dir, "macson-contract.ts");
/** Only a 맥손 that loaded is kept: one installed after this process started is found on the next call. */
const loaded = new Map<string, Macson>();

/** 맥손 at `dir`, or why it cannot be used, in the words the owner reads. */
const load = async (dir: string): Promise<Macson | string> => {
  const entry = join(dir, "src", "index.ts");
  if (!existsSync(entry)) return `맥손이 안 깔려 있어요(${dir} 에 없음)`;
  const theirs = join(dir, "src", "mac-host.ts");
  if (!existsSync(theirs) || readFileSync(theirs, "utf8") !== readFileSync(CONTRACT, "utf8"))
    return `맥손과 슈퍼도리의 약속 파일이 달라요(${theirs} ↔ macson-contract.ts): 두 저장소를 같은 때 것으로 맞춰 주세요`;
  try {
    const m = (await import(entry)) as { macson?: Macson };
    return m.macson ?? `맥손 ${entry} 에 macson 이 없어요`;
  } catch (e) {
    return `맥손을 못 불러왔어요: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`;
  }
};

export type OpenMacson = { readonly api: Macson; readonly host: MacHost } | { readonly why: string };

/** 맥손 with 슈퍼도리's host filled in, or `why` it is not there. */
export const openMacson = async (config: DoriConfig): Promise<OpenMacson> => {
  const dir = macsonDir(config);
  const api = loaded.get(dir) ?? (await load(dir));
  if (typeof api === "string") return { why: api };
  loaded.set(dir, api);
  return { api, host: superagentHost(config) };
};

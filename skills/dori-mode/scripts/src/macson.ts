/**
 * 슈퍼도리 ↔ 맥손. 맥손 lives in its own repository (지브 결정 2026-12-15), checked out on the Mac at `~/macson` by
 * default (config `macson.dir`, or `DORI_MACSON_DIR`). Everything here that touches 맥손 goes through `openMacson`:
 * where it is missing (the public CI, someone else's computer) only 맥손's features say so and the rest runs as before.
 * The contract is `macson-contract.ts`, a copy of 맥손's `src/mac-host.ts` that must say the same thing (layout does
 * not count: the file lives under `src/` here and elsewhere, and prettier lays one union out differently in each);
 * `superagentHost` is 슈퍼도리's filling of MacHost: the very functions 맥손 imported before it moved out.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readSecretValue, writeSecretOnce } from "../../../../src/vault.ts";
import { sendCmd } from "./browser-bridge.ts";
import { type DoriConfig, expandHome } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import type { MacChat, MacConfig, MacHost, Macson } from "./macson-contract.ts";
import { askOmoProvider, withImage } from "./omo-provider.ts";
import { run } from "./run.ts";
import { smsFetchOf, waitSms } from "./sms.ts";

const chatOf = (config: DoriConfig): MacChat | undefined => {
  const bot = dorichatBot(config);
  const chatId = bot?.cfg.chatId;
  if (!bot || !chatId) return undefined;
  return {
    send: (text) => bot.tg.send({ chatId }, text),
    markup: (text, reply_markup) =>
      bot.tg.call("sendMessage", { chat_id: chatId, text, ...(reply_markup ? { reply_markup } : {}) }),
    photo: (bytes, filename, caption) => bot.tg.sendPhoto({ chatId }, bytes, filename, caption),
  };
};

/** 슈퍼도리's MacHost: its config, 도리방 bot, `run`, browser bridge, SMS door, OmO providers and vault. */
export const superagentHost = (config: DoriConfig): MacHost => ({
  stateDir: config.stateDir,
  mac: (config as { mac?: MacConfig }).mac ?? {},
  chat: () => chatOf(config),
  run,
  browser: (cmd) => sendCmd(config, cmd),
  sms: { fetch: () => smsFetchOf(), wait: waitSms },
  ask: (provider, model, prompt, timeoutMs) => askOmoProvider(provider, model, prompt, timeoutMs),
  withImage: (text, bytes) => withImage(text, bytes),
  secrets: { read: (dir, name) => readSecretValue(dir, name), writeOnce: writeSecretOnce },
});

/** Where 맥손's checkout is: `DORI_MACSON_DIR`, then config `macson.dir`, then `~/macson`. */
export const macsonDir = (config: DoriConfig, env: NodeJS.ProcessEnv = process.env): string => {
  const home = env["HOME"] || homedir();
  const set = env["DORI_MACSON_DIR"] || (config as { macson?: { dir?: string } }).macson?.dir;
  return set ? expandHome(set, home) : join(home, "macson");
};

const CONTRACT = join(import.meta.dir, "macson-contract.ts");
/**
 * Whether 맥손's contract file says what this repository's copy says. Layout is not the contract: the file lives under
 * `src/` here and elsewhere, and the two prettier setups disagree about one union (one line vs one member per line
 * after `=`), so quotes, whitespace, separators and the leading `|` are all ignored before the comparison.
 */
export const sameContract = (theirs: string, ours: string): boolean => {
  const code = (text: string): string =>
    text
      .replace(/"([^"\n]*)"/g, "$1")
      .replace(/[\s,|]/g, "")
      .replace(/exporttype(\w+)=/g, "exporttype$1:");
  return code(theirs) === code(ours);
};
/** Only a 맥손 that loaded is kept: one installed after this process started is found on the next call. */
const loaded = new Map<string, Macson>();

/** 맥손 at `dir`, or why it cannot be used, in the words the owner reads. */
const load = async (dir: string): Promise<Macson | string> => {
  const entry = join(dir, "src", "index.ts");
  if (!existsSync(entry)) return `맥손이 안 깔려 있어요(${dir} 에 없음)`;
  const theirs = join(dir, "src", "mac-host.ts");
  if (!existsSync(theirs) || !sameContract(readFileSync(theirs, "utf8"), readFileSync(CONTRACT, "utf8")))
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

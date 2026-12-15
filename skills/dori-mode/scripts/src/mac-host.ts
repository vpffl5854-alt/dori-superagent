/**
 * MacHost: everything 맥손 (the mac*.ts files) needs from the program it runs in, in one place. 맥손 reaches 도리방,
 * the shell, Safari's bridge, the SMS door, the models and the secrets only through this, so it can later move to its
 * own repository (지브 결정 2026-12-15). `superagentHost` is 슈퍼도리's filling: the very functions 맥손 imported before.
 */
import { readSecretValue, writeSecretOnce } from "../../../../src/vault.ts";
import { sendCmd } from "./browser-bridge.ts";
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import type { MacConfig } from "./mac-jobs.ts";
import { askOmoProvider, withImage } from "./omo-provider.ts";
import { run } from "./run.ts";
import { smsFetchOf, waitSms } from "./sms.ts";

export type MacRan = { readonly code: number; readonly out: string; readonly err: string };
export type MacRunOptions = {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly preserveOutput?: boolean;
  readonly killGroup?: boolean;
  readonly env?: Record<string, string | undefined>;
};
export type MacRunner = (argv: readonly string[], opts?: MacRunOptions) => Promise<MacRan>;

export type MacBrowserOp =
  | "tabs"
  | "open"
  | "go"
  | "snapshot"
  | "text"
  | "click"
  | "type"
  | "scroll"
  | "back"
  | "focus"
  | "focusLogin";
export type MacBrowserCmd = { readonly op: MacBrowserOp; readonly args?: Record<string, unknown> };
export type MacBrowserResult = { readonly ok: boolean; readonly data?: unknown; readonly error?: string };

export type Thought = { readonly text: string } | { readonly error: string };

export type MacSmsHit = {
  readonly t: number;
  readonly from: string;
  readonly text: string;
  readonly code: string | null;
};
export type MacSmsRange = { readonly since: number; readonly from?: string };
export type MacSmsFetch = (range: MacSmsRange) => Promise<MacSmsHit | null>;
/** Asks the door until a text is accepted, the wait is spent or the task is stopped; a refused key throws at once. */
export type MacSmsWait = (
  fetch: MacSmsFetch,
  range: MacSmsRange,
  o?: {
    readonly waitMs?: number;
    readonly tickMs?: number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly stopped?: () => boolean;
    readonly accept?: (hit: MacSmsHit | null) => boolean;
  },
) => Promise<MacSmsHit | null>;

/** 도리방, the owner's chat: only there when its bot and chat are set. */
export type MacChat = {
  /** A plain line (the messenger's own guard on the text applies). */
  readonly send: (text: string) => Promise<unknown>;
  /** A line with Telegram's raw reply_markup (buttons, the 🔐 keyboard), sent as it is. */
  readonly markup: (text: string, reply_markup?: unknown) => Promise<unknown>;
  readonly photo: (bytes: Uint8Array<ArrayBuffer>, filename: string, caption: string) => Promise<unknown>;
};

/** What 맥손's files and settings need: a host config object already has this shape. */
export type MacState = {
  /** The host's state folder: 맥손 keeps its own under `<stateDir>/mac`, and its key and helper next to it. */
  readonly stateDir: string;
  /** 맥손's settings (the host config's `mac`). */
  readonly mac?: MacConfig;
};

export type MacHost = MacState & {
  readonly chat: () => MacChat | undefined;
  readonly run: MacRunner;
  /** One command to Safari's 도리 손 extension. */
  readonly browser: (cmd: MacBrowserCmd) => Promise<MacBrowserResult>;
  /** The newest SMS on the phone (login codes) and the wait for one. */
  readonly sms: { readonly fetch: () => MacSmsFetch; readonly wait: MacSmsWait };
  /** One question to a model on a provider; `withImage` puts a picture next to the words. */
  readonly ask: (
    provider: string,
    model: string,
    prompt: string | readonly unknown[],
    timeoutMs: number,
  ) => Promise<Thought>;
  readonly withImage: (text: string, bytes: Uint8Array) => unknown[];
  /** The Mac password key: read from the host's secret store, written once as a 0600 file. */
  readonly secrets: {
    readonly read: (dir: string, name: string) => string | undefined;
    readonly writeOnce: (path: string, value: string) => boolean;
  };
};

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

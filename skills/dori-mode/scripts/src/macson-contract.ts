/**
 * MacHost: everything 맥손 needs from the program it runs in, in one place, and the little the host and 맥손 share.
 * 맥손 reaches its chat, the shell, Safari's bridge, the SMS door, the models and the secrets only through this, so
 * any host can fill it (지브 결정 2026-12-15). This file is the contract: a host keeps a byte-for-byte copy of it
 * (슈퍼도리: `macson-contract.ts`) and refuses to load 맥손 when the two differ, so it imports nothing but node.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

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

/** The models the head asks (mac-think.ts). */
export type ThinkConfig = {
  /** OmO provider DeepSeek is reached through, and its model id there. */
  readonly provider?: string;
  readonly deepseekModel?: string;
  /** Claude Code binary and model alias for the Sonnet tier. */
  readonly claude?: string;
  readonly sonnetModel?: string;
};

export type MacConfig = {
  /** The engine binary; the newest one OmO installed when unset. */
  readonly engine?: string;
  /** One wait for the owner (ms) and how many a task may spend. */
  readonly waitMs?: number;
  readonly maxWaits?: number;
  /** The models the head asks (mac-think.ts). */
  readonly think?: ThinkConfig;
  /** A request's own message goes out without 진행: a send whose field shows exactly what the task typed; pay, delete,
   * post and upload stay held (지브 결정 2026-11-26). */
  readonly autoSend?: boolean;
  /** An owner's request may press inside System Settings without 진행 (지브 2026-12-02); passwords stay the owner's. */
  readonly settingsFree?: boolean;
  /** How long a task waits for the owner to type the Mac password (ms, 1 min by default; then the sheet is closed with Escape). */
  readonly passwordWaitMs?: number;
  readonly powerPasswordWaitMs?: number; // `mac power`'s 🔐 wait (default 3 min), not the sheet wait above
  readonly passwordPollMs?: number;
  /** The page inside Telegram where the owner types the Mac password (mac-password.ts). */
  readonly passwordPage?: string;
};

/**
 * What host and 맥손 share without 맥손 loaded: the stop switch (도리방 "멈춰" stops 맥손 and the iPhone hand alike),
 * job ids, and the mark on regression-check jobs. The host still answers "멈춰" when 맥손 is not installed.
 */
export const macFolder = (stateDir: string): string => {
  const dir = join(stateDir, "mac");
  mkdirSync(dir, { recursive: true });
  return dir;
};
export const stopFile = (stateDir: string): string => join(macFolder(stateDir), "stop");
export const newJobId = (now = new Date()): string =>
  `m${now.getTime().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
/** 도리방 words for the stop switch: "멈춰" stops every Mac action, "재개" lets them run again. */
export const stopWord = (text: string): "stop" | "resume" | undefined => {
  const t = text.trim().replace(/[!.~\s]+$/u, "");
  return t === "멈춰" ? "stop" : t === "재개" ? "resume" : undefined;
};
/** How the live check's 맥손 goals begin (live-eval-scenarios.ts), so the nightly fixer leaves them out. */
export const EVAL_GOAL_MARK = "[회귀 시험]";

/** A spoken request for the 맥손 queue; `reply` is a command that also gets the answer. */
export type MacsonJob = {
  readonly id: string;
  readonly goal: string;
  readonly send: boolean;
  readonly reply?: readonly string[];
};
/** A failed task the nightly fixer may take: what was asked, what came of it, and the last turns. */
export type MacsonFailure = {
  readonly goal: string;
  readonly text: string;
  readonly turns: readonly { readonly act: string; readonly result: string }[];
};
/** 진행 / 버리기 on a held task, and 풀었어 when the owner solved a captcha on 맥손's page. */
export type MacPress = { readonly action: "go" | "drop" | "solved"; readonly id: string };
/** One `mac …` command line, already parsed by the host. */
export type MacsonArgs = {
  readonly positionals: readonly string[];
  readonly opt: (name: string) => string | undefined;
  readonly values: Readonly<Record<string, string | boolean | (string | boolean)[] | undefined>>;
};

/** What a host calls on 맥손 (`src/index.ts` exports it as `macson`). */
export type Macson = {
  /** `mac windows | look | do | press | power | recipe | stop | resume | approve | drop | selftest | serve`. */
  readonly cli: (host: MacHost, args: MacsonArgs) => Promise<void>;
  /** "맥 …" / "맥에서 …" in the owner's chat: the goal, or undefined. */
  readonly goalOf: (text: string) => string | undefined;
  readonly enqueue: (host: MacState, job: MacsonJob) => void;
  /** How many jobs wait in the queue. */
  readonly queued: (host: MacState) => number;
  /** 진행 (go) or 버리기 on a held task; false when it is no longer held. */
  readonly decidePending: (host: MacState, id: string, go: boolean) => boolean;
  readonly markSolved: (host: MacState, id: string) => void;
  /** A button's callback data: a 맥손 press, a permission-prompt press, or the sealed 🔐 password. */
  readonly parsePress: (data: string | undefined) => MacPress | undefined;
  readonly parseConsentPress: (data: string | undefined) => { id: string; n: number } | undefined;
  readonly recordDecision: (host: MacState, id: string, n: number) => boolean;
  readonly parseSealed: (data: string | undefined) => { id: string; c: string } | undefined;
  readonly keepSealed: (host: MacState, s: { id: string; c: string }) => void;
  /** Tasks since `since` (ms) that failed for a reason in the code. */
  readonly fixableFailures: (host: MacState, since: number) => readonly MacsonFailure[];
};

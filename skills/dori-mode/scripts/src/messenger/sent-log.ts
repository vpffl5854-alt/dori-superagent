/**
 * What the harness posted to 도리방, kept where someone other than the bot can read it (2026-12-08): the 2026-12-08
 * "맥손 serve 가 안 꺼짐" alert never reached Devin, because Telegram keeps a bot's own posts out of its reading path.
 * Every send that goes through `Telegram` appends one line here: `시각 \t chat \t 보낸 곳 \t 글`.
 *
 * The record outlives no message: the line is written after the send succeeded, and nothing here may throw into the
 * caller. Values are masked on their shape and on the word before them, so a password typed after `암호` or `password`
 * never lands here; the file is 0600, and at 5 MB it becomes `.1`.
 *
 * The path comes from the caller's config (`dirname(stateDir)/logs`, the folder every other dori log uses), never from
 * `DORI_HOME`: lanes can run under different homes but share one state dir, and only the state dir decides where
 * `logs/` is. `DORI_SENT_LOG` stays as the one override, for a test run to keep its synthetic chats out of the record.
 */
import {
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const SENT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const SENT_LOG_TEXT_MAX = 2000;

/** `dirname(stateDir)/logs/dorichat-sent.log`, next to `slack-inbound.log` and the other dori logs. */
export const sentLogPath = (stateDir: string): string => join(stateDir, "..", "logs", "dorichat-sent.log");

/** What every Telegram client built from this config records into; `DORI_SENT_LOG` only redirects a test run. */
export const sentLogFor = (config: { readonly stateDir: string }): string =>
  process.env["DORI_SENT_LOG"] ?? sentLogPath(config.stateDir);

const MASK = "«가림»";
const BOT_TOKEN = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
const GIT_TOKEN = /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}\b/g;
const LONG_HEX = /\b[A-Fa-f0-9]{32,}\b/g;
const PROSE = new Set("어요 아요 이에요 에요 합니다 습니다 해요 할게요 할래요 수 있어요 있어요 없어요".split(" "));
/** Korean words that commonly follow `암호`/`비밀번호` as prose rather than as the secret itself. */
const STEM_PROSE = ["창", "칸", "를", "을", "는", "가", "이", "따로", "확인", "요청", "질문", "입력", "부분"];
const HANGUL_START = /^[가-힣]/;
const HANGUL_PARTICLE_END = /(?:\s|에서|으로|로|부터|까지|에게|에는|에도|을|를|이|가|은|는|의|에|도|만|과|와)$/;

/** `token: 값`, `api_key=가나다` — the value runs to the next `key=`/`key:` or the end of the line, Korean included. */
const NAMED_SECRET =
  /(\b[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*\s*[=:]\s*)[^=\s:]\S*(?:\s+[^=\s:]+)*?(?=\s+[A-Za-z0-9_-]+\s*[=:]|$)/gim;
/** `token 값`, `password is hunter2`, `맥 암호 hunter2`, `비밀번호 가나다` — the word before makes the next value a secret. */
const WORD_SECRET =
  /((?:^|[\s"'`([])(?:token|secret|password|passwd|비밀번호|비번|암호|mtoken|otp|otp\s*코드)\s*(?:is|was|=|:|은|는|이|가)?\s*)(\S[^\n]*)/gim;

/** `api_token: 123456789:AAF…` — the name's own value rule stops at the token's colon, so the token is caught here. */
const AFTER_SECRET_NAME =
  /(\b[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*\s*[=:]\s*)\d{5,}:[A-Za-z0-9_-]{20,}\b/gim;

const isSecretWord = (w: string): boolean => {
  if (!w || w.includes("«")) return false;
  const stem = w.replace(HANGUL_PARTICLE_END, "");
  if (!HANGUL_START.test(w)) return stem.length > 0;
  return stem.length >= 2 && !PROSE.has(w) && !PROSE.has(stem) && !STEM_PROSE.some((p) => stem.endsWith(p));
};

/** Values are masked on the word before them too, and a mask that still carries a token shape is masked again. */
export const maskSecrets = (text: string): string =>
  text
    .replace(BOT_TOKEN, MASK)
    .replace(GIT_TOKEN, MASK)
    .replace(NAMED_SECRET, (_m, prefix: string) => `${prefix}${MASK}`)
    .replace(LONG_HEX, MASK)
    .replace(WORD_SECRET, (_whole, prefix: string, rest: string) => {
      const first = /^\S+/.exec(rest)?.[0] ?? "";
      const head = first.startsWith(MASK)
        ? first
        : HANGUL_START.test(first)
          ? (/^[가-힣]+/.exec(first)?.[0] ?? first)
          : first;
      return isSecretWord(head) ? `${prefix}${MASK}${rest.slice(head.length)}` : `${prefix}${rest}`;
    })
    .replace(AFTER_SECRET_NAME, (_m, prefix: string) => `${prefix}${MASK}`);

/** One field of a log line: secrets masked (named and word-led, on the flattened line), tabs and newlines folded. */
export const logField = (value: unknown, max: number): string => {
  const flat = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ");
  return maskSecrets(flat).replace(/\n+/g, "⏎").slice(0, max);
};

/** The first frame outside this pair of files, so a line names the caller and not the messenger every time. */
export const senderOf = (stack: string | undefined = new Error().stack): string => {
  if (!stack) return "-";
  for (const frame of stack.split("\n")) {
    const m = /([^\s()]+\.(?:ts|js)):(\d+):\d+/.exec(frame);
    if (!m?.[1] || m[1].endsWith("sent-log.ts") || m[1].endsWith("messenger/telegram.ts")) continue;
    const file = m[1].startsWith("file://") ? decodeURIComponent(m[1].slice(7)) : m[1];
    return `${file.split("/").slice(-2).join("/")}:${m[2]}`;
  }
  return "-";
};

/**
 * Moves a full file to `.1` and leaves a fresh 0600 file in its place. All or nothing: when the rename or the rewrite
 * fails, the full file is put back and the caller keeps appending to it. Two senders that both saw the same full file
 * find `path` gone after the first rotation and skip their own — the second only appends.
 */
const rotate = (path: string): void => {
  try {
    renameSync(path, `${path}.1`);
  } catch {
    return;
  }
  try {
    const fd = openSync(path, "wx", 0o600);
    closeSync(fd);
  } catch {
    if (existsSync(path)) return;
    try {
      renameSync(`${path}.1`, path);
    } catch {}
  }
};

/**
 * Appends one line with a 0600 file and a 0700 folder: the mode is set on the open descriptor before the first byte,
 * so a file someone made world-readable is tightened before anything is written into it, never after.
 */
const appendPrivate = (path: string, line: string): void => {
  const dir = dirname(path);
  const ours = !existsSync(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const quiet = (fn: () => void): void => {
    try {
      fn();
    } catch {}
  };
  if (ours) quiet(() => withHandle(dir, "r", (d) => fchmodSync(d, 0o700)));
  const created = !existsSync(path);
  withHandle(
    path,
    created ? "wx" : "a",
    (fd) => {
      fchmodSync(fd, 0o600);
      writeSync(fd, `${line}\n`);
      fsyncSync(fd);
    },
    0o600,
  );
};

const withHandle = <T>(p: string, flag: string, fn: (fd: number) => T, mode?: number): T => {
  const fd = mode === undefined ? openSync(p, flag) : openSync(p, flag, mode);
  try {
    return fn(fd);
  } finally {
    closeSync(fd);
  }
};

/**
 * Appends one line per send (one per part of a split answer). The rotation keeps the previous file as `.1` so a
 * reader never has to care about sizes; both stay 0600. `path` is `undefined` when the caller has no state dir, and
 * then nothing is written. `now` is passed by the caller so a test reads a fixed time.
 */
export const recordSent = (
  input: { readonly chat: number | string; readonly text: string; readonly where?: string },
  path: string | undefined,
  now = new Date(),
): void => {
  if (!path) return;
  try {
    const line = [
      now.toISOString(),
      logField(input.chat, Number.MAX_SAFE_INTEGER),
      logField(input.where ?? senderOf(), 200),
      logField(input.text, SENT_LOG_TEXT_MAX),
    ].join("\t");
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= SENT_LOG_MAX_BYTES) rotate(path);
    appendPrivate(path, line);
  } catch {
    return;
  }
};

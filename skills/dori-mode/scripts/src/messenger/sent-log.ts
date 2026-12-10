/**
 * What the harness posted to 도리방, kept where someone other than the bot can read it (2026-12-08): the 2026-12-08
 * "맥손 serve 가 안 꺼짐" alert never reached Devin, because Telegram keeps a bot's own posts out of its reading path.
 * Every post that goes through `Telegram` appends one line here: `시각 \t chat \t 보낸 곳 \t 글`. What the owner typed
 * in 도리방 does not pass through it: `cli-dorichat.ts` hands the text to the harness over its argv (a child process)
 * and answers with fixed lines, and the sealed password posts nothing at all — so no reply echoes it back into here.
 * One send path is not a `Telegram` instance either: shorts' argv fallback (`cli-shorts.ts`, the `agent-telegrambot`
 * command) posts through a configured argv when no `DORI_TELEGRAM_TOKEN` is set, and is not recorded.
 *
 * The record outlives no message: the line is written after the send succeeded, and nothing here may throw into the
 * caller. Every field is masked: shape first, then the secret word before it — after such a word the rest of the line
 * goes, so the log fails closed rather than open. Bot tokens, git tokens and a 64+ hex key are masked wherever they
 * are, while a 32-63 hex run (a sha, a uuid) is masked only after a hex secret's name, so an alert keeps its sha. The
 * file is 0600 before the first byte; `logs/` is 0700 only when this call makes it (an existing one keeps its mode),
 * and at 5 MB the file becomes `.1`.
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
/**
 * A long hex run (2026-12-10, PR #59 review): at 32+ any uuid-shaped id, 40-char sha or `0x…` value in an alert went
 * `«가림»` and the log lost the line it exists for. Now only 64+ (a pasted key) or a 32+ run right after a hex secret's
 * name (`sha`, `hash`, `signature`, …) is masked; a bare uuid, sha or `0x` value in prose stays readable.
 */
const HEX_RUN = /[A-Fa-f0-9]{32,63}/g;
/**
 * A hex secret's name right before a run (`sha 0123…`, `sig=…`, `sha1 0123…`). Read back from the end of the text:
 * spaces and `=` only, then the name and up to 9 letters/digits it may carry (`sha1`, `checksums`, `signed`). Hand
 * written because Bun 1.4.5 answers every anchored spelling of this test wrongly on short text (a lookbehind start, a
 * `{0,n}` before `$`, or an alternation of names each fail for a name that ends the text).
 */
const HEX_NAMES = [
  "sha1",
  "sha224",
  "sha256",
  "sha384",
  "sha512",
  "hash",
  "digest",
  "hmac",
  "signature",
  "checksum",
  "mac",
  "sha",
  "sig",
].sort((a, b) => b.length - a.length);
const nameTail = (before: string): boolean => {
  let i = before.length;
  while (i > 0 && (before[i - 1] === " " || before[i - 1] === "=")) i--;
  let start = i;
  while (start > 0 && /[A-Za-z0-9_]/.test(before[start - 1] ?? "")) start--;
  const word = before.slice(start, i).toLowerCase();
  if (!word) return false;
  return HEX_NAMES.some((n) => word.startsWith(n) && word.length <= n.length + 9);
};
/**
 * The hex run masked as far back as a hex secret's name reaches (`sha 0123…` masks all of it, `sig=` masks the run that
 * follows and leaves the `sig=` shape alone). A run that starts with hex digits can swallow the last of a name's digits
 * (`sha1 ` then the run), so each split point up to 20 is asked whether a name ends just before it.
 */
const maskAfterName = (run: string, at: number, text: string): string => {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  for (let split = 0; split <= Math.min(20, run.length - 32); split++) {
    const before = text.slice(lineStart, at + split).replace(/[ ]+$/, "");
    if (nameTail(before)) return `${run.slice(0, split)}${MASK}`;
  }
  return run;
};
const LONG_HEX = /\b[A-Fa-f0-9]{64,}\b/g;

const SRC_NAMED =
  "(?<head>(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*(?:token|secret|password|passwd|pass|pw|pwd|auth|bearer|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*)\\s*[=:]\\s*)[^=\\s:]\\S*(?:\\s+[^=\\s:]+)*?(?=\\s+[A-Za-z0-9_-]+\\s*[=:]|$)";
const SRC_TOKEN_NAMED =
  "(?<head>(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*(?:token|secret|password|passwd|pass|pw|pwd|auth|bearer|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*)\\s*[=:]\\s*)\\d{5,}:[A-Za-z0-9_-]{20,}\\b";
const SRC_WORD =
  "(?<=^|[^\\S\\n])(?<head>(?<!\\w)(?:[A-Za-z0-9_-]*?(?:token|secret|password|passwd|pass|pw|pwd|auth|bearer|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*|(?:비밀번호|비번|암호|mtoken|otp))(?:는|은|이|가)?(?:\\s*(?:is|was)|[=:])?\\s+)\\S[^\\n]*";

/** `token: 값`, `api_key=가나다` — the value runs to the next `key=`/`key:` or the end of the line, Korean included. */
const NAMED_SECRET = new RegExp(SRC_NAMED, "gim");
/** `api_token: 123456789:AAF…` — the named rule stops at the token's colon, so the token itself is caught here. */
const AFTER_SECRET_NAME = new RegExp(SRC_TOKEN_NAMED, "gim");
/** `맥 암호 hunter2`, `password is hunter2` — after the secret word the rest of the line goes: fail closed, not open. */
const WORD_SECRET = new RegExp(SRC_WORD, "gim");

const maskAfter = (text: string): string =>
  text
    .replace(NAMED_SECRET, (_m, head: string) => `${head}${MASK}`)
    .replace(AFTER_SECRET_NAME, (_m, head: string) => `${head}${MASK}`)
    .replace(WORD_SECRET, (_m, head: string) => `${head}${MASK}`);

/**
 * Masks every secret in one line. Bot tokens, git tokens and a 64+ hex run are masked wherever they are; a named secret
 * (`token: 값`) masks to the next `key=`; a 32-63 hex run is masked when a hex secret's name (`sha`, `hash`, `sig`, …)
 * reaches it within 20 characters on the same line, and a bare uuid, sha or `0x…` in prose stays readable.
 */
export const maskSecrets = (text: string): string =>
  maskAfter(
    text.replace(BOT_TOKEN, MASK).replace(GIT_TOKEN, MASK).replace(LONG_HEX, MASK).replace(HEX_RUN, maskAfterName),
  );
/**
 * One field of a log line: secrets masked, tabs and newlines folded, cut to `max` characters. The cut comes before the
 * mask (masking only ever shortens a match), so a line cut at the limit ends on whole text, never half a `«가림»`.
 */
export const logField = (value: unknown, max: number): string =>
  maskSecrets(
    String(value ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, " ")
      .slice(0, max),
  ).replace(/\n+/g, "⏎");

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
    closeSync(openSync(path, "wx", 0o600));
  } catch {
    if (existsSync(path)) return;
    try {
      renameSync(`${path}.1`, path);
    } catch {}
  }
};

/**
 * Appends one line with a 0600 file: the mode is set on the open descriptor before the first byte, so a file someone
 * made world-readable is tightened before anything is written into it, never after. A `logs/` folder this call did not
 * create keeps its own mode — other dori logs share it — and only one this call makes is 0700. The mode is the
 * `mkdir`'s, never a later chmod: every folder it creates is ours.
 */
const appendPrivate = (path: string, line: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(path, existsSync(path) ? "a" : "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, `${line}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

/**
 * Appends one line per send (one per part of a split answer). The rotation keeps the previous file as `.1` so a
 * reader never has to care about sizes; both stay 0600. `path` is `undefined` when the caller has no state dir, and
 * then nothing is written. A test keeps its lines out of `~/.dori/logs` by pointing `DORI_SENT_LOG` at its own folder.
 * `now` is passed by the caller so a test reads a fixed time.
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

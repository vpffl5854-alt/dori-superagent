/**
 * What the harness posted to 도리방, kept where someone other than the bot can read it (2026-12-08): the 2026-12-08
 * "맥손 serve 가 안 꺼짐" alert never reached Devin, because Telegram keeps a bot's own posts out of its reading path.
 * Every post that goes through `Telegram` appends one line here: `시각 \t chat \t 보낸 곳 \t 글`, where `보낸 곳` is the
 * frame that called the send. What the owner typed in 도리방 does not pass through it: `cli-dorichat.ts` hands the text to the harness over its argv (a child process)
 * and answers with fixed lines, and the sealed password posts nothing at all — so no reply echoes it back into here.
 * One send path is not a `Telegram` instance either: shorts' argv fallback (`cli-shorts.ts`, the `agent-telegrambot`
 * command) posts through a configured argv when no `DORI_TELEGRAM_TOKEN` is set, and is not recorded.
 *
 * The record outlives no message: the line is written after the send succeeded, once the caller already holds the
 * answer — a slow disk must never stall the reply loop — so a process killed in that window loses the line, never the
 * message. Nothing here may throw into the caller. Every field is masked: shape first, then the secret word before
 * it — after such a word the rest of the line goes, so the log fails closed rather than open. Bot tokens, git tokens and a 64+ hex key are masked wherever they
 * are, while a 32-63 hex run (a sha, a uuid) is masked only after a hex secret's name, so an alert keeps its sha.
 * The file is 0600 before the first byte, and at 5 MB it becomes `.1`. `logs/` is 0700 only when this call makes it
 * (an existing one keeps its mode).
 *
 * The path comes from the caller's config (`dirname(stateDir)/logs`, the folder every other dori log uses), never from
 * `DORI_HOME`: lanes can run under different homes but share one state dir, and only the state dir decides where
 * `logs/` is. `DORI_SENT_LOG` stays as the one override, for a test run to keep its synthetic chats out of the record.
 */
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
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
const LONG_HEX = /\b[A-Fa-f0-9]{64,}\b/g;
/**
 * The hex run masked as far back as a hex secret's label reaches (`sha 0123…` masks all of it, `sig=` masks the run that
 * follows and leaves the `sig=` shape alone, `sha of the build 0123…` masks the whole run). A run that starts with hex
 * digits can swallow the last of a name's digits (`sha1 ` then the run), and a pasted `sha256:0123…` has no space
 * before the run at all, so each split point up to 20 is asked whether a label ends just before it.
 */
const maskAfterName = (run: string, at: number, text: string): string => {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  for (let split = 0; split <= Math.min(20, run.length - 32); split++) {
    const before = text.slice(lineStart, at + split).replace(/[ ]+$/, "");
    if (LABEL_BEFORE.test(before)) return `${run.slice(0, split)}${MASK}`;
  }
  return OF_WHAT.test(text.slice(lineStart, at - 1)) ? MASK : run;
};
/**
 * A hex secret's label right before a run, asked of the text ahead of every split point: `commit-sha `, `SHA-256: `,
 * `hmac-sig `, `sha256:` and plain `sha ` / `sig=` all end in one. Digits glued to the name make an algorithm's own
 * name (`sha256`) and are tried before the bare name, or `256` would be read as the name's tail and the remainder of
 * `sha` as its separator; the tail after the name is read non-greedily for the same reason (`commit-sha ` is one word
 * ending in `sha`, and a greedy tail never backtracks onto it). Digits stay out of the one separator character, so a
 * dance step like `step-2` is not read as a `sha`-label over the 32 hex after it.
 */
const LABEL_BEFORE = /(?:hash|digest|checksum|signature|hmac|sig|sha(?:1|256|512)?\b)[-_ ]?[0-9a-z]*?[\s:=]*$/i;
/**
 * `sha of the build `: a bare `sha`, then prose, then one of these nouns or off. The 20 split points that let a run
 * swallow its own leading hex digits cannot reach back over the prose in between, so the run is looked at exactly once
 * more through these fixed words; the name is still a hex secret's name, so this only fails closed.
 */
const OF_WHAT =
  /(?:^|[^A-Za-z0-9_-])sha\s+of\s+(?:(?:the|this|that|a|an|our|my|your|their|[0-9a-z]+)\s+){0,3}(?:build|commit|branch|release|binary|image|file|tag|patch|tree|snapshot|artifact|package)s?\s*[\s:=]*$/i;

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
 * (`token: 값`) masks to the next `key=`; a 32-63 hex run is masked when a hex secret's label (`sha`, `commit-sha`,
 * `SHA-256:`, `sha of the build`, `hash`, `sig`, …) ends right before it on the same line within 20 characters, and a
 * bare uuid, sha or `0x…` in prose stays readable.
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

/**
 * The first frame outside this file and `telegram.ts`, so a line names the frame that called the send. `call` and
 * `upload` build it at their send sites, so the frame is the alert or reply code itself, never the file that happened
 * to construct the client; `send`, `edit`, `draft` and `streamDraft.finish` reach a post through `call` and are
 * named the same way.
 */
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

/** The Telegram methods that put a post in a chat; the others (edits, drafts, typing, topic upkeep) change a chat, not its record. */
export const POSTS = new Set([
  "sendMessage",
  "sendPhoto",
  "sendVideo",
  "sendDocument",
  "sendAnimation",
  "sendAudio",
  "sendVoice",
]);

export type PostInput = {
  readonly logPath: string | undefined;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly now: Date;
  /** The send-site frame `senderOf` read, so the line names the code that sent. */
  readonly where: string;
  /** The body exactly as the request carried it: a caption is already cut to Telegram's 1024. */
  readonly body: string;
};

/**
 * One line per post (`method topic=… body`); no argv post (`cli-shorts.ts`), and the log masks it. Built here, where the
 * line's owner lives, so `telegram.ts` stays a client.
 */
export const recordPost = ({ logPath, method, params, now, where, body }: PostInput): void => {
  if (!POSTS.has(method)) return;
  const thread = params["message_thread_id"] === undefined ? "" : ` topic=${params["message_thread_id"]}`;
  recordSent({ chat: String(params["chat_id"] ?? "-"), text: `${method}${thread} ${body}`, where }, logPath, now);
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
  // Recording must never block the caller on something that is not a file: open("a") waits forever on a FIFO.
  if (!(lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? true)) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(path, existsSync(path) ? "a" : "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, `${line}\n`);
  } finally {
    closeSync(fd);
  }
};

/**
 * Appends one line per send (one per part of a split answer). The rotation keeps the previous file as `.1` so a
 * reader never has to care about sizes; both stay 0600. `path` is `undefined` when the caller has no state dir, and
 * then nothing is written. A test keeps its lines out of `~/.dori/logs` by pointing `DORI_SENT_LOG` at its own folder.
 * `now` is passed by the caller so a test reads a fixed time, and `where` by the send site, captured there so the line
 * names it. A breadcrumb, not a ledger: plain append, no fsync.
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
    if ((lstatSync(path, { throwIfNoEntry: false })?.size ?? 0) >= SENT_LOG_MAX_BYTES) rotate(path);
    appendPrivate(path, line);
  } catch {
    return;
  }
};

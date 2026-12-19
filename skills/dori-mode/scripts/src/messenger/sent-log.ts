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
 * are, and a line that mentions a secret word goes whole (`«가림 (비밀값 의심, N자)»`), so no shape can leak from it.
 * The file is 0600 before the first byte, and at 5 MB it becomes `.1`. `logs/` is 0700 only when this call makes it
 * (an existing one keeps its mode).
 *
 * The path comes from the caller's config (`dirname(stateDir)/logs`, the folder every other dori log uses), never from
 * `DORI_HOME`: lanes can run under different homes but share one state dir, and only the state dir decides where
 * `logs/` is. `DORI_SENT_LOG` stays as the one override, for a test run to keep its synthetic chats out of the record.
 */
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const SENT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const SENT_LOG_TEXT_MAX = 2000;

/** True under `bun test` (it sets `NODE_ENV=test`); an inherited environment is not a test run. */
const isTestRun = (): boolean => process.env["NODE_ENV"] === "test";

/**
 * `dirname(stateDir)/logs/dorichat-sent.jsonl`, beside the other dori logs. Not `.log`: `dori incidents` reads every
 * `.log` there and classifies prose by `error|failed|…`, and a reply quoting "the build failed" would become an incident.
 */
export const sentLogPath = (stateDir: string): string => join(stateDir, "..", "logs", "dorichat-sent.jsonl");

/**
 * Where every client built from this config records. `DORI_SENT_LOG` is a test-only knob (honored only under a test
 * runner, resolved against the cwd), so an inherited environment cannot redirect a harness post into another file.
 */
export const sentLogFor = (config: { readonly stateDir: string }): string => {
  const override = isTestRun() ? process.env["DORI_SENT_LOG"] : undefined;
  return override ? resolve(override) : sentLogPath(config.stateDir);
};

/** A bot token or a paste key is masked even on a line with no secret word: its own shape is proof enough. */
const BOT_TOKEN = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
const GIT_TOKEN = /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}\b/g;
/** A pasted key: 64+ hex, masked wherever it is, even on a line with no secret word (PR #59 review 1). */
const LONG_HEX = /[A-Fa-f0-9]{64,}/g;
/**
 * The one masking rule (lead, PR #59 round 5): a line that mentions a secret word is a secret line, and its whole body
 * goes. Shape matching line by line kept leaking one shape and eating another (`맥 암호 창이 떴어요`), and no finite list
 * of shapes is fail-closed; this is, by construction — a line with no secret word is recorded as it is, with only a
 * pasted key masked. `where` and `chat` are not bodies (a path, an id) and never go through it.
 */
const SECRET_WORD = /token|secret|password|pass|pw|pwd|auth|bearer|otp|code|key|암호|비밀번호|비번|인증번호|키/iu;
/** The whole body of a secret line, and its length kept so a reader still knows what was there. */
export const maskSecrets = (text: string): string => {
  if (!SECRET_WORD.test(text))
    return text.replace(BOT_TOKEN, "«가림»").replace(GIT_TOKEN, "«가림»").replace(LONG_HEX, "«가림»");
  const n = [...text].length; // oxlint-disable-line typescript/no-misused-spread -- code points, not UTF-16 units
  return `«가림 (비밀값 의심, ${n}자)»`;
};
/**
 * One field of a log line: tabs folded, cut to `max` characters, newlines folded to `⏎`, then masked. A secret line
 * becomes one whole `«가림 (비밀값 의심, N자)»` with N what survived the cut, so a cut can never leave half a secret or
 * a clipped marker; a clean line is kept as it was, cut.
 */
export const logField = (value: unknown, max: number): string => {
  const kept = [
    // oxlint-disable-next-line typescript/no-misused-spread -- code points: a cut never splits a character
    ...String(value ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, " ")
      .slice(0, max),
  ].join("");
  return maskSecrets(kept).replace(/\n+/g, "⏎");
};
/** The first frame outside this file and `telegram.ts`: the code that sent, not the file that built the client. */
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

/** The methods that put a post in a chat; edits, drafts, typing and topic upkeep change a chat, not its record. */
export const POSTS = new Set([
  "sendMessage",
  "sendPhoto",
  "sendVideo",
  "sendDocument",
  "sendAnimation",
  "sendAudio",
  "sendVoice",
]);

/** `where` is the send-site frame `senderOf` read; `body` is the body exactly as sent (a caption cut to 1024). */
export type PostInput = {
  readonly logPath: string | undefined;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly now: Date;
  readonly where: string;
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
 * Two writers are not locked against each other: both may rotate, and the second's `.1` replaces the first's. A line at
 * worst goes missing — never another file's bytes — and the append mode keeps a concurrent writer from losing its own.
 *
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
 * Appends one line with a 0600 file: the mode is set on the open descriptor before the first byte. A `logs/` folder this
 * call makes is 0700 and one that already exists keeps its mode; the mode is the `mkdir`'s, never a later chmod.
 */
const appendPrivate = (path: string, line: string): void => {
  // Only a regular file, never a symlink (appending through one writes someone else's file) and never a FIFO (open waits).
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found && !found.isFile()) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(path, "a", 0o600);
  try {
    fchmodSync(fd, 0o600);
    // Bytes, not a string: a surrogate pair cut by the field's limit must never make writeSync throw.
    writeSync(fd, Buffer.from(`${line}\n`, "utf8"));
  } finally {
    closeSync(fd);
  }
};

/**
 * Appends one line per send (one per part of a split answer); at 5 MB the file becomes `.1`, both 0600. `path` is
 * `undefined` without a state dir and nothing is written then; `DORI_SENT_LOG` redirects a test run. `now` and `where`
 * come from the send site. A breadcrumb, not a ledger: plain append, no fsync, failures swallowed.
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
      // A path and an id: masked as text they would only hide where a line came from.
      String(input.chat)
        .replace(/[\t\n]+/g, " ")
        .slice(0, 40),
      (input.where ?? senderOf()).replace(/[\t\n]+/g, " ").slice(0, 200),
      logField(input.text, SENT_LOG_TEXT_MAX),
    ].join("\t");
    if ((lstatSync(path, { throwIfNoEntry: false })?.size ?? 0) >= SENT_LOG_MAX_BYTES) rotate(path);
    appendPrivate(path, line);
  } catch {
    return;
  }
};

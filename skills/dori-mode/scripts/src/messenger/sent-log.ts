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
import { dirname, join, resolve } from "node:path";

export const SENT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const SENT_LOG_TEXT_MAX = 2000;

/** True under `bun test` (it sets `NODE_ENV=test`); an inherited environment is not a test run. */
const isTestRun = (): boolean => process.env["NODE_ENV"] === "test" || Boolean(process.env["SENPI_TEST"]);

/** `dirname(stateDir)/logs/dorichat-sent.log`, next to `slack-inbound.log` and the other dori logs. */
export const sentLogPath = (stateDir: string): string => join(stateDir, "..", "logs", "dorichat-sent.log");

/**
 * Where every client built from this config records. `DORI_SENT_LOG` is a test-only knob (honored only under a test
 * runner, resolved against the cwd), so an inherited environment cannot redirect a harness post into another file.
 */
export const sentLogFor = (config: { readonly stateDir: string }): string => {
  const override = isTestRun() ? process.env["DORI_SENT_LOG"] : undefined;
  return override ? resolve(override) : sentLogPath(config.stateDir);
};

const MASK = "«가림»";
const BOT_TOKEN = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
const GIT_TOKEN = /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}\b/g;
/**
 * A long hex run (2026-12-10, PR #59 review): at 32+ any uuid-shaped id, 40-char sha or `0x…` value in an alert went
 * `«가림»` and the log lost the line it exists for. A 32+ run is masked when a hex secret's label (`sha`, `hash`,
 * `sig`, …) ends right before it; a bare uuid, sha or `0x` value in prose stays readable.
 */
const HEX_RUN = /[A-Fa-f0-9]{32,}/g;
const LONG_HEX = /[A-Fa-f0-9]{64,}/g;
const SPLITS = 64;
/**
 * The hex run masked as far back as its label reaches (`sig=0123…` keeps `sig=`). A run starting with hex digits can
 * swallow a name's digits (`sha1 0123…`) and `sha256:0123…` has no space before it, so every split point asks whether a
 * label ends just before it; the run itself is always masked.
 */
const maskAfterName = (run: string, at: number, text: string): string => {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  for (let split = 0; split <= Math.min(SPLITS, run.length); split++) {
    const before = text.slice(lineStart, at + split).replace(/[ ]+$/, "");
    if (LABEL_BEFORE.test(before)) return `${run.slice(0, split)}${MASK}`;
  }
  return OF_WHAT.test(text.slice(lineStart, at - 1)) ? MASK : run;
};
/**
 * A hex secret's label right before a run: `commit-sha `, `SHA-256: `, `hmac-sig `, `sha256:` and plain `sha ` / `sig=`
 * all end in one. Digits glued to the name make an algorithm's own name (`sha256`) and are tried before the bare name;
 * the tail after the name is read non-greedily, because `commit-sha ` is one word ending in `sha` and a greedy tail
 * never backtracks onto it. A separator never starts with a letter, so a word that merely ends in a name (`hashish`)
 * cannot pass its letters off as one, and digits stay out of the separator so `step-2` is not read as a `sha` label.
 */
const LABEL_BEFORE = /(?:hash|digest|checksum|signature|hmac|sig|sha(?:1|256|512)?\b)[-_ ]?[0-9a-z]*?[\s:=]*$/i;
/** `sha of the build 0123…`: the split points cannot reach back over the prose, so the run is looked at once more here. */
const OF_WHAT =
  /(?:^|[^A-Za-z0-9_-])sha\s+of\s+(?:(?:the|this|that|a|an|our|my|your|their|[0-9a-z]+)\s+){0,3}(?:build|commit|branch|release|binary|image|file|tag|patch|tree|snapshot|artifact|package)s?(?:[\s=:]|[A-Fa-f0-9](?![A-Za-z0-9]))*$/i;
/** A secret's key (`token`, `api_key`, `verify_code`, `code`), whole and not mid-word. */
const SECRET_KEY =
  /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*(?:token|secret|password|passwd|pass|pw|pwd|auth|bearer|api[_-]?key|apikey|access[_-]?key|(?:verify|verification|auth|login|sms|secret|otp|2fa)[_-]?code|code|코드))/gi;
const WORD_START = /(?:^|[A-Za-z0-9_-]+)\s*[=:]/;
const SPACE = /\s/;
/** `token: 값`: the value runs to the next `key=` or the line end, Korean included; one forward scan per key. */
const maskKeyed = (text: string): string => {
  let out = "";
  let last = 0;
  for (const key of text.matchAll(SECRET_KEY)) {
    const at = key.index ?? 0;
    if (at < last) continue;
    let i = at + key[0].length;
    while (text[i] === " " || text[i] === "\t") i++;
    if (text[i] !== "=" && text[i] !== ":") continue;
    i++;
    while (text[i] === " " || text[i] === "\t") i++;
    if (i >= text.length) continue;
    let end = i;
    while (end < text.length && text[end] !== "\n") {
      if (SPACE.test(text[end - 1] ?? "") && WORD_START.test(text.slice(end))) break;
      end++;
    }
    out += text.slice(last, i) + MASK;
    last = end;
  }
  return out + text.slice(last);
};
/**
 * A prose secret word, its separator (`is`, `=`, `:`, a particle) and the value: what follows the word is masked, the
 * word and the prose before it stay, so an answer that merely says `🔐 암호 창이 떴어요` still reads. Digits glued to a
 * word (`otp 482911`) are its value, not its letters, so only letters keep a glued word out.
 */
const WORD_SECRET =
  /(?<head>(?:[A-Za-z0-9_-]*(?:token|secret|api[_-]?key|apikey|access[_-]?key)(?![A-Za-z])|(?:password|passwd|pass|pw|pwd|auth|bearer|code|코드)(?![A-Za-z])|(?:비밀번호|비번|암호|인증번호|mtoken|otp(?:[_-]?(?:code|번호|number))?))[\s=:]*)(?:\S[^\n]*)?/gim;
/**
 * Keyed values first; a line they already masked is left as they made it. Otherwise a prose secret word masks the rest
 * of its line, so a value that is not a bare word (`Bearer abc.def`, `otp 482911`) still goes.
 */
const maskAfter = (text: string): string => {
  const keyed = maskKeyed(text);
  if (keyed.includes(MASK)) return keyed;
  return keyed.replace(WORD_SECRET, (_m: string, head: string) => head + MASK);
};
/**
 * Masks every secret in one line: bot and git tokens wherever they are, a keyed value (`token: 값`, `code=482911`), the
 * rest of a line after a prose secret word, and a hex run right after a hex secret's label (`sha`, `commit-sha`,
 * `SHA-256:`, `sha of the build`, …). A bare uuid, sha or `0x…` in prose stays readable.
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
  const fd = openSync(path, existsSync(path) ? "a" : "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, `${line}\n`);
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

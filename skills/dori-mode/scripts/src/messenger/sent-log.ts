/**
 * What the harness posted to 도리방, kept where someone other than the bot can read it (2026-12-08): the 2026-12-08
 * "맥손 serve 가 안 꺼짐" alert never reached Devin, because Telegram keeps a bot's own posts out of its reading path.
 * Every send that goes through `Telegram` appends one line here: `시각 \t chat \t 보낸 곳 \t 글`.
 *
 * The record outlives no message: the line is written after the send succeeded, and nothing here may throw into the
 * caller. Token-shaped values are masked, the file is 0600, and at 5 MB it becomes `.1`.
 *
 * The path comes from the caller's config (`dirname(stateDir)/logs`, the folder every other dori log uses), never from
 * `DORI_HOME`: lanes can run under different homes but share one state dir, and only the state dir decides where
 * `logs/` is. `DORI_SENT_LOG` stays as the one override, for a test run to keep its synthetic chats out of the record.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SENT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const SENT_LOG_TEXT_MAX = 2000;

/** `dirname(stateDir)/logs/dorichat-sent.log`, next to `slack-inbound.log` and the other dori logs. */
export const sentLogPath = (stateDir: string): string => join(stateDir, "..", "logs", "dorichat-sent.log");

/** What every Telegram client built from this config records into; `DORI_SENT_LOG` only redirects a test run. */
export const sentLogFor = (config: { readonly stateDir: string }): { readonly logPath: string } => ({
  logPath: process.env["DORI_SENT_LOG"] ?? sentLogPath(config.stateDir),
});

const MASK = "«가림»";
const BOT_TOKEN = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
const GIT_TOKEN = /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}\b/g;
const NAMED_SECRET =
  /\b[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*\s*[=:]\s*\S+|\b(?:token|secret|password|passwd)\s+\S+/gi;
const LONG_HEX = /\b[A-Fa-f0-9]{32,}\b/g;

export const maskSecrets = (text: string): string =>
  text.replace(BOT_TOKEN, MASK).replace(GIT_TOKEN, MASK).replace(NAMED_SECRET, MASK).replace(LONG_HEX, MASK);

/** One field of a log line: tabs and newlines folded, secrets masked, cut to `max` characters. */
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
    writeFileSync(path, "", { mode: 0o600, flag: "wx" });
  } catch {
    if (existsSync(path)) return;
    try {
      renameSync(`${path}.1`, path);
    } catch {}
  }
};

/**
 * Appends one line per send (one per part of a split answer). The rotation keeps the previous file as `.1` so a
 * reader never has to care about sizes; both stay 0600. `path` is `undefined` when the caller has no state dir, and
 * then nothing is written.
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
      logField(input.chat, 80),
      logField(input.where ?? senderOf(), 200),
      logField(input.text, SENT_LOG_TEXT_MAX),
    ].join("\t");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= SENT_LOG_MAX_BYTES) rotate(path);
    appendFileSync(path, `${line}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(path, 0o600);
  } catch {
    return;
  }
};

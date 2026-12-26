/**
 * Finding the pane's answer in its session log. Every messenger reads an answer the same way: the pane is handed the
 * message, it writes its answer in the turn that follows, and the last assistant text after the message's offset is
 * that answer. Only the messenger's own receiving program knows when to read and where to post; this part is shared.
 *
 * The log belongs to the pane's own process, never to the newest file in its cwd (2026-12-04, PR #11): a lane that
 * opened later in the same cwd made the newest file the wrong one and the room's answer was read where it was not.
 * Finding the log is `pane.ts`; reading an answer out of it is here.
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";

/**
 * Lines the pane writes for itself, never for the person in the room: its routing line and its hand-off block. A slot
 * label only counts with the colon that makes it a label, so a real Korean answer that happens to start with `Now` is
 * left alone.
 */
const META_LINE = /^\s*(I read this as\b|Ask:|wanted:|For you:|Now:|Next:|HANDOFF\b)/i;

/** The bridge's concrete bookkeeping marker, not general words such as `pending`, `reply`, or `pipeline`. */
const INTERNAL_CONTENT = [/\b[\w.-]+-reply-pending\.json\b/i] as const;
const INTERNAL_LABEL = /^\s*(?:내부\s*(?:메모|판단)|답장\s*배관|internal\s+(?:note|reasoning)|reply\s+pipeline)\s*:/i;

/** Only a message explicitly labelled as internal, or made entirely of bookkeeping lines, is excluded. */
const isInternalContent = (text: string): boolean => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  if (INTERNAL_LABEL.test(lines[0] ?? "")) return true;
  return lines.every((line) => INTERNAL_CONTENT.some((pattern) => pattern.test(line)));
};

/**
 * The answer text of one assistant message, or undefined for a message that carries none (a tool call only).
 * Leading lines the pane writes for itself are dropped; a message that is nothing but those lines is no answer, and
 * posting it would put an English sentence in a Korean room.
 */
export const answerText = (message: unknown): string | undefined => {
  const parts = (message as { content?: unknown } | null)?.content;
  if (!Array.isArray(parts)) return undefined;
  const text = parts
    .filter((p): p is { type: string; text: string } => {
      const part = p as { type?: unknown; text?: unknown } | null;
      return part?.type === "text" && typeof part.text === "string";
    })
    .map((p) => p.text)
    .join("\n")
    .trim();
  if (!text) return undefined;
  const lines = text.split("\n");
  let first = 0;
  while (first < lines.length && META_LINE.test(lines[first] ?? "")) first += 1;
  const answer = lines.slice(first).join("\n").trim();
  return !answer || isInternalContent(answer) ? undefined : answer;
};

/** A turn's "nothing to say" note, such as `(대기 중)`: parenthesised or bare, so a real sentence about waiting is kept. */
export const isStandbyNote = (text: string): boolean =>
  /^\s*`?(\([^()\n]{0,40}(대기 중|조용히 기다|메모 없이|봇 리액션)[^()\n]{0,40}\)|대기 ?중)`?\s*[.。]?\s*$/.test(text);

/** The last assistant answer in a session log written after `fromOffset`, or undefined when there is none yet. */
export const lastAnswer = (
  sessionPath: string,
  fromOffset: number,
  skip: (text: string) => boolean = () => false,
): string | undefined => {
  let size = 0;
  try {
    size = statSync(sessionPath).size;
  } catch {
    return undefined;
  }
  if (size <= fromOffset) return undefined;
  const buf = Buffer.alloc(size - fromOffset);
  const fd = openSync(sessionPath, "r");
  try {
    readSync(fd, buf, 0, buf.length, fromOffset);
  } finally {
    closeSync(fd);
  }
  let last: string | undefined;
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    let entry: { message?: { role?: unknown; content?: unknown } };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    if (entry.message?.role !== "assistant") continue;
    const text = answerText(entry.message);
    if (text && !skip(text)) last = text;
  }
  return last;
};

export const sessionSize = (sessionPath: string): number => {
  try {
    return statSync(sessionPath).size;
  } catch {
    return 0;
  }
};

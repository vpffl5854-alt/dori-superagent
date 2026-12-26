/**
 * The ceilings on what Dori says to bots. A loop once filled the room, used up the usage quota and got the account
 * blocked, so several independent limits stand between a bot post and Dori's answer (owner 2026-12-26): a total
 * between two posts by a person (`discord-bot-replies.ts`), and here an hourly and a daily ceiling, a minimum gap, a
 * refusal to say nearly the same thing twice, and a stop word. Answers to people pass through none of these.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const HOURLY_CAP = 60;
export const DAILY_CAP = 600;
export const MIN_GAP_MS = 30_000;
/** How many recent answers a new one is compared with, and how alike two may be before the new one is a repeat. */
const RECENT = 10;
const SAME = 0.85;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type State = {
  readonly stopped: readonly string[];
  readonly at: readonly number[];
  readonly recent: readonly string[];
};

const file = (stateDir: string): string => join(stateDir, "discord-bot-guard.json");

const read = (stateDir: string): State => {
  try {
    const p = JSON.parse(readFileSync(file(stateDir), "utf8")) as Partial<State>;
    return { stopped: p.stopped ?? [], at: p.at ?? [], recent: p.recent ?? [] };
  } catch {
    return { stopped: [], at: [], recent: [] };
  }
};

const write = (stateDir: string, state: State): void => {
  try {
    writeFileSync(file(stateDir), JSON.stringify(state));
  } catch {}
};

const STOP = /^(?:도리|@dori|<@!?1560538193735188561>)[\s,야아]*(그만|다시)(?:해|해줘)?[\s.!~ㅋㅎ]*$/i;

/** "도리 그만" from a person stops the answers to bots in that channel; "도리 다시" starts them again. */
export const noteStopWord = (stateDir: string, channel: string, text: string): void => {
  const word = STOP.exec(text.trim())?.[1];
  if (!word) return;
  const state = read(stateDir);
  const others = state.stopped.filter((id) => id !== channel);
  write(stateDir, { ...state, stopped: word === "그만" ? [...others, channel] : others });
};

/** Why Dori may not answer a bot now, or null when it may. */
export const blocked = (stateDir: string, channel: string, now: number): string | null => {
  const state = read(stateDir);
  if (state.stopped.includes(channel)) return "stopped by a person";
  if (state.at.filter((t) => now - t < HOUR).length >= HOURLY_CAP) return "the hourly ceiling is reached";
  if (state.at.filter((t) => now - t < DAY).length >= DAILY_CAP) return "the daily ceiling is reached";
  return null;
};

/** How long to wait before the next answer to a bot may be posted. */
export const gapLeft = (stateDir: string, now: number): number => {
  const last = read(stateDir).at.at(-1);
  return last === undefined ? 0 : Math.max(0, last + MIN_GAP_MS - now);
};

const pairs = (text: string): Set<string> => {
  const flat = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return new Set(Array.from({ length: Math.max(0, flat.length - 1) }, (_, i) => flat.slice(i, i + 2)));
};

/** True when `text` says nearly what one of the recent answers to bots already said. */
export const repeats = (stateDir: string, text: string): boolean => {
  const mine = pairs(text);
  return read(stateDir).recent.some((old) => {
    if (old.trim() === text.trim()) return true;
    const theirs = pairs(old);
    const shared = [...mine].filter((p) => theirs.has(p)).length;
    const all = mine.size + theirs.size - shared;
    return all > 0 && shared / all >= SAME;
  });
};

export const recordAnswer = (stateDir: string, text: string, now: number): void => {
  const state = read(stateDir);
  write(stateDir, {
    ...state,
    at: [...state.at.filter((t) => now - t < DAY), now],
    recent: [...state.recent, text].slice(-RECENT),
  });
};

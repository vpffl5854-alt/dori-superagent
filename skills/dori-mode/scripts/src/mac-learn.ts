/** What 맥손 keeps between tasks. The history of every spoken task (`history.jsonl`) is what the nightly fixer reads
 * for failures; it carries the gate's intent so the fixer reads a structured fact, not a phrase in the reply text.
 * The tips (`tips.json`) are per app: when a task failed on one way and then got done another way, the
 * model writes one line about the way that worked, and every later question about that app carries it, so the next
 * task starts with the way that works (the Discord Quick Switcher, a URL opened rather than typed).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Turn } from "./mac-brain.ts";
import type { Intent } from "./mac-intent.ts";
import type { MacTask } from "./mac.ts";

/** The same request in other spacing or punctuation is the same request. */
export const goalKey = (goal: string): string =>
  goal
    .replace(/소넷으로|sonnet으로|sonnet/gi, "")
    .replace(/[\s.,!?~]+/g, "")
    .toLowerCase();

/**
 * The recipe key: the words plus, when the goal stopped for a value, the fields it lacked. A goal typed without one of
 * them never matches a recipe, so it goes to the gate and is asked; the answer naming them is another key, replayed.
 */
export const learnedKey = (key: string, missing?: readonly string[]): string =>
  [key, ...(missing ?? []).map((f) => f.toLowerCase()).sort()].filter(Boolean).join("|");

/** The recipe for this goal: its plain key, or one that asked for fields the words now name (pair order kept). */
export const learnedFor = (
  all: Record<string, MacTask & { readonly missing?: readonly string[] }>,
  goal: string,
): MacTask | undefined => {
  const bare = goalKey(goal);
  if (all[bare]) return all[bare];
  const noSpace = goal.toLowerCase().replace(/[\s.,!?~]+/g, "");
  for (const [k, t] of Object.entries(all)) {
    const [words, ...fields] = k.split("|");
    const word = fields.length ? goalKey(words ?? "") : words;
    const named =
      !!t.missing?.length &&
      !!words &&
      k.includes(
        `|${t.missing
          .map((f) => f.toLowerCase())
          .sort()
          .join("|")}`,
      );
    if (word && noSpace !== word && noSpace.startsWith(word) && named) return t;
  }
  return undefined;
};

export type HistoryEntry = {
  readonly at: string;
  readonly id: string;
  readonly goal: string;
  readonly ok: boolean;
  readonly held: boolean;
  readonly text: string;
  readonly turns: readonly Turn[];
  /** The gate's intent, when it got that far; `intent.missing` set means the request stopped to ask the owner. */
  readonly intent?: Intent;
};

export const appendHistory = (dir: string, e: HistoryEntry): void => {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "history.jsonl"), `${JSON.stringify(e)}\n`);
};

export const readHistory = (dir: string, since: number): HistoryEntry[] => {
  const path = join(dir, "history.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        const e = JSON.parse(l) as HistoryEntry;
        return Date.parse(e.at) >= since ? [e] : [];
      } catch {
        return [];
      }
    });
};

/**
 * A failure worth fixing in the code: not one held for the owner's button, stopped by them, waiting while they used
 * the app, refused as not doable, asking the owner for a value the goal lacks, or met with a locked screen. Those
 * are 맥손 doing what it should.
 */
export const fixableFailure = (e: HistoryEntry): boolean =>
  !e.ok &&
  !e.held &&
  // A regression-check job (`dori eval`/`deploy`) is a probe of this Mac's state, not a task that went wrong.
  !e.goal.startsWith(EVAL_GOAL_MARK) &&
  !e.intent?.missing.length &&
  !/멈춰|쓰는 중|할 수 없는 일|잠겨 있거나|꺼져 있어요|내가 쓰지 않은 글/.test(e.text);

/** How the live check's 맥손 goals begin (live-eval-scenarios.ts), so the nightly fixer leaves them out. */
export const EVAL_GOAL_MARK = "[회귀 시험]";

const TIPS_MAX = 6;
const key = (app: string): string => app.normalize("NFC").trim().toLowerCase();

const readTips = (dir: string): Record<string, string[]> => {
  try {
    return JSON.parse(readFileSync(join(dir, "tips.json"), "utf8")) as Record<string, string[]>;
  } catch {
    return {};
  }
};

export const tipsOf = (dir: string, app: string): string[] => readTips(dir)[key(app)] ?? [];

/** Keeps the newest few per app; the same tip again (any case) moves to the end instead of repeating. */
export const addTip = (dir: string, app: string, tip: string): void => {
  const all = readTips(dir);
  const same = (t: string) => t.toLowerCase() === tip.toLowerCase();
  all[key(app)] = [...(all[key(app)] ?? []).filter((t) => !same(t)), tip].slice(-TIPS_MAX);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "tips.json"), JSON.stringify(all, null, 2));
};

export const tipPrompt = (goal: string, app: string, turns: readonly Turn[]): string =>
  [
    `A Mac task in the app "${app}" first failed on some ways and was then done another way.`,
    `Goal (Korean): ${goal}`,
    "What was done, in order (action -> result):",
    ...turns.map((t, i) => `${i + 1}. ${t.act} -> ${t.result}`),
    "",
    `Write ONE line for the next task in "${app}": the way that failed and the way that worked, in English, at most`,
    "30 words, naming only actions that were tried above. Nothing about actions not tried, nothing about this",
    "goal's own text. If nothing general was learned, answer NONE.",
  ].join("\n");

/** The tip in a model's answer: its first line, or undefined for NONE or an answer that is no line. */
export const parseTip = (answer: string): string | undefined => {
  const line = answer
    .trim()
    .split("\n")[0]
    ?.replace(/^[-*\s"']+|["'\s]+$/g, "")
    .trim();
  return line && !/^none\b/i.test(line) && line.length >= 10 ? line.slice(0, 300) : undefined;
};

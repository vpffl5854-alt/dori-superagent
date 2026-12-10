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

/** What a recipe remembered: the goal's words as first asked, and the fields its gate asked for. */
export type RecipeGroup = {
  readonly recipe: MacTask;
  /** The words of the request that started the group (the one that lacked a value), as typed; absent for a plain recipe. */
  readonly asked?: string;
  readonly missing: readonly string[];
};

/** The same request in other spacing or punctuation is the same request. */
export const goalKey = (goal: string): string =>
  goal
    .replace(/소넷으로|sonnet으로|sonnet/gi, "")
    .replace(/[\s.,!?~]+/g, "")
    .toLowerCase();

/**
 * The recipe key. A plain recipe is its words. A recipe made from an answer is stored under the words that started the
 * ask plus its fields (`starting words # recipient`), so the words that lacked the value, keyed on themselves, find no
 * recipe; only a request that says `starting words` and then the value finds it.
 */
export const learnedKey = (goal: string, fields: readonly string[] = []): string =>
  fields.length ? `${goalKey(goal)} # ${fields.join(",").toLowerCase()}` : goalKey(goal);

/**
 * The recipe for this goal, with the ask it answers. A plain recipe needs no value; a grouped one plays only for a goal
 * whose words begin with its starting words and that is not those words alone (`남에게 보내` → `남에게 김철수에게 보내`).
 * That is what makes the words that lacked the value go to the gate and its answer replay.
 */
/**
 * The recipe for this goal, with the ask it answers. A plain recipe needs no value. A grouped one plays only for the ask
 * answered with a value the gate asked for (learnedFor's namedValue below): the words that lacked it never match.
 */
export const learnedFor = (
  all: Record<string, MacTask & { readonly asked?: string; readonly missing?: readonly string[] }>,
  goal: string,
): RecipeGroup | undefined => {
  const bare = goalKey(goal);
  const plain = all[bare];
  if (plain && !plain.missing?.length) return { recipe: plain, missing: [] };
  for (const [k, recipe] of Object.entries(all)) {
    const fields = k.split(" # ")[1]?.split(",") ?? [];
    const asked = recipe.asked;
    if (!asked || !fields.length || recipe === plain) continue;
    if (namedValue(goal, asked, fields)) return { recipe, asked, missing: fields };
  }
  return undefined;
};

/**
 * True when this goal is the ask's answer: the words that came after the asked value in the original request are the
 * same here, and the goal names one of the fields the gate asked for. The words that lacked the value have no value
 * named, so they never match; a different value without its name matches neither.
 */
const namedValue = (goal: string, asked: string, fields: readonly string[]): boolean => {
  const split = (s: string) =>
    s
      .toLowerCase()
      .split(/[\s.,!?~]+/)
      .filter(Boolean);
  const words = split(goal);
  const value = words.find((w) => fields.includes(w));
  if (!value) return false;
  const tail = (ws: readonly string[]) => ws.filter((w) => !fields.includes(w)).join("");
  return tail(words) === tail(split(asked));
};

/** The key a success is saved under: its own words, or, when the run answered an ask, the ask's starting words + fields. */
export const keyForSave = (goal: string, answered: RecipeGroup | undefined): string =>
  answered?.asked ? learnedKey(answered.asked, answered.missing) : learnedKey(goal);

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

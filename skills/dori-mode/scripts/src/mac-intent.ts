/**
 * The first state of a Mac request (docs/harness-core.md, step 1): the spoken goal turned into a typed intent before
 * anything is touched. The model answers once with whether it can be done, what kind of work it is, the values the
 * goal names and the values it cannot go without; a goal missing one of those stops here with a question for the
 * owner instead of a run that guesses. DeepSeek's "not feasible" is asked of Sonnet once more; Sonnet's no ends it.
 */
import type { Thought } from "./mac-think.ts";
import { firstObject, type Tier, type Turn } from "./mac-brain.ts";
import { DANGER } from "./mac.ts";

/** Where the work happens: Mac apps, websites in the owner's Safari, or the same web steps over many items. */
export const INTENT_KINDS = ["app", "web", "bulk"] as const;
export type IntentKind = (typeof INTENT_KINDS)[number];
export type Missing = { readonly field: string; readonly ask: string };
export type Intent = {
  readonly kind: IntentKind;
  /** The app or site the work happens in, when the goal names one ("메모", "news.hada.io"). */
  readonly target?: string;
  /**
   * The goal pays, deletes, sends, posts or uploads. It changes no gate of its own: every dangerous step is still held
   * for the owner's 진행 / 버리기 in 도리방 when it comes (mac-acts.ts), as before the intent existed.
   */
  readonly risky: boolean;
  readonly milestones: readonly string[];
  readonly params: Readonly<Record<string, string>>;
  readonly missing: readonly Missing[];
  /** The model answered: an old-shape answer or a model error is no plan, and does not pretend to be an app intent. */
  readonly fromModel: boolean;
};
export type Plan = ({ readonly feasible: true } & Intent) | { readonly feasible: false; readonly reason: string };

const MISSING_MAX = 5;
const PARAMS_MAX = 12;
export const planPrompt = (goal: string, apps: readonly string[]): string =>
  [
    "You will operate the owner's Mac in the background. Before anything is touched, decide these things.",
    `Goal (Korean): ${goal}`,
    `Open apps: ${apps.join(", ") || "(none)"}. Any installed Mac app can be opened by name.`,
    "",
    "1. Can this be done with Mac apps, the menu bar, keys, the mouse or websites in the owner's Safari (his saved Apple",
    "   Passwords fill a site's login: web login)? If it needs",
    "   something the Mac does not have, or makes no sense, it is not feasible. Saying no is better than faking it.",
    "2. If feasible: 2-6 milestones, each a STATE the screen should be in (not a click). Korean.",
    '3. kind: "app" (Mac apps), "web" (websites), "bulk" (the same web steps over many pages or items).',
    "   target: the app or site the work happens in, if the goal names or clearly implies one.",
    "   risky: true when the goal pays, buys, deletes, sends, posts, shares or uploads something.",
    "4. params: the values the goal itself names (text to type, recipient, file, site, amount), English keys.",
    "5. missing: only a value the work cannot be done without, that the goal does not give and the Mac cannot show",
    "   (whom to send it to, which of several files). One short Korean question each. Never ask for a password.",
    "   Leave missing empty when the goal is enough: most goals are.",
    "Answer with ONE JSON object and nothing else:",
    '{"feasible":true,"kind":"app","target":"계산기","risky":false,"milestones":["계산기가 열려 있다","계산기 화면에 42가 보인다"],"params":{"expression":"6*7"},"missing":[]}',
    '{"feasible":false,"reason":"<Korean: why not>"}',
  ].join("\n");

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Values the goal names: strings, and numbers or booleans as their text; anything else is left out. */
const paramsOf = (v: unknown): Record<string, string> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v).slice(0, PARAMS_MAX))
    if (str(k) && (str(x) || typeof x === "number" || typeof x === "boolean")) out[k.trim()] = String(x).trim();
  return out;
};

const missingOf = (v: unknown): Missing[] =>
  (Array.isArray(v) ? v : [])
    .flatMap((m: unknown) => {
      const o = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
      return str(o["field"]) && str(o["ask"]) ? [{ field: o["field"].trim(), ask: o["ask"].trim().slice(0, 200) }] : [];
    })
    .slice(0, MISSING_MAX);

export const parsePlan = (answer: string): Plan | undefined => {
  const o = firstObject(answer);
  if (o?.["feasible"] === false && str(o["reason"])) return { feasible: false, reason: o["reason"].trim() };
  const ms = o?.["milestones"];
  const usable = Array.isArray(ms) && ms.length > 0 && ms.every(str);
  // Feasible with no usable milestones is still an answer: what it lacks and whether it is risky are kept, so a goal the
  // model lacked a value for stops at the gate even when it gave no plan.
  if (o?.["feasible"] !== true) return undefined;
  const kind = INTENT_KINDS.find((k) => k === o["kind"]) ?? "app";
  const target = str(o["target"]) ? o["target"].trim().slice(0, 100) : undefined;
  return {
    feasible: true,
    kind,
    ...(target ? { target } : {}),
    risky: o["risky"] === true,
    milestones: usable ? (ms as string[]).map((m) => m.trim()) : [],
    params: paramsOf(o["params"]),
    missing: missingOf(o["missing"]),
    fromModel: true,
  };
};

/** The owner's question when the goal lacks a value: what is needed, one line each, and how to answer. */
export const askText = (missing: readonly Missing[]): string =>
  [
    "이 일을 하려면 더 알려 주세요:",
    ...missing.map((m, i) => `${i + 1}. ${m.ask}`),
    '알려 줄 내용을 넣어 "맥 …"으로 다시 시켜 주세요. 아무것도 누르거나 고치지 않았어요.',
  ].join("\n");

export type Gate = { readonly intent: Intent } | { readonly stop: string };

/** The danger words, never global: a g-flagged test would keep state between goals and flip the flag. */
const dangerIn = (goal: string): boolean => new RegExp(DANGER.source, "i").test(goal);

/**
 * The gate: the intent, or why the request ends untouched. A "not feasible" line is asked of Sonnet once more; a model
 * that could not answer at all, or whose answer is no plan, is asked of Sonnet too, because the gate is the only check
 * against doing the impossible and an outage of the first model must not become "nothing planned".
 */
export const resolveIntent = async (
  goal: string,
  g: {
    readonly think: (tier: Tier, prompt: string) => Promise<Thought>;
    readonly tier: () => Tier;
    readonly toSonnet: () => void;
    readonly apps: () => Promise<readonly string[]>;
    readonly history: Turn[];
  },
): Promise<Gate> => {
  for (;;) {
    const thought = await g.think(g.tier(), planPrompt(goal, await g.apps()));
    const raw = "text" in thought ? parsePlan(thought.text) : undefined;
    // A feasible answer with no milestones has no plan: it is no usable answer either, so the other tier is asked once.
    const p = raw?.feasible && !raw.milestones.length && !raw.missing.length ? undefined : raw;
    // No usable answer: the history says so, and the ask moves on like a "not feasible" one, to Sonnet and then a stop.
    if (p === undefined) {
      g.history.push({
        act: "관문 답 없음",
        result: "text" in thought ? "JSON 한 개로 답하지 않음" : thought.error,
      });
      if (g.tier() === "sonnet")
        return {
          stop: '관문에 못 물었어요(답 없음). 아무것도 건드리지 않았어요. 잠시 뒤 "맥 …"으로 다시 시켜 주세요.',
        };
      g.toSonnet();
      continue;
    }
    if (p.feasible) {
      const { feasible: _, ...intent } = p;
      // A model that missed the danger a word of the goal names is overruled: the flag only ever goes up.
      return { intent: intent.risky || !dangerIn(goal) ? intent : { ...intent, risky: true } };
    }
    g.history.push({ act: "할 수 있나 판단", result: `안 됨: ${p.reason}` });
    if (g.tier() === "sonnet") return { stop: `할 수 없는 일이라 손대지 않았어요: ${p.reason}` };
    g.toSonnet();
  }
};

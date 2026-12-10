/**
 * One spoken Mac request ("계산기로 6 곱하기 7 해줘") worked out end to end: the gate and the plan first
 * (mac-intent.ts), then one action a turn with a look back at the last one, the hand doing each (mac-acts.ts), and the
 * result going into the next question. DeepSeek decides until it fails twice or gives up, then Sonnet.
 */
import {
  actLine,
  badAnswerNote,
  DEEPSEEK_FAILS,
  MAX_TURNS,
  nextTier,
  parseDecision,
  prompt,
  type Tier,
  type Turn,
  wantsSonnet,
} from "./mac-brain.ts";
import { findWindow, isPasswordApp, type MacTask, modelView, sheetPassword, type Win } from "./mac.ts";
import { doAct, menuView } from "./mac-acts.ts";
import type { Engine } from "./mac-engine.ts";
import { photo, type RunOpts } from "./mac-run.ts";
import type { Thought } from "./mac-think.ts";
import { askCaptcha, type TabSeen, tabPage } from "./mac-captcha.ts";
import { doWeb, NO_PAGE, type WebDeps, type WebResult, webCtx, webTurn, webView } from "./mac-web.ts";
import { askText, type Intent, resolveIntent } from "./mac-intent.ts";
import { forgetGone, waitSheet } from "./mac-password-wait.ts";

/** A learned task (mac-do.ts learned.json): every step is replayed by name, menu or key in one app. */
export type Replay = (recipe: MacTask) => Promise<ReplayResult>;

export type GoalDeps = RunOpts &
  WebDeps & {
    readonly think: (tier: Tier, prompt: string) => Promise<Thought>;
    readonly openApp: (app: string, url?: string) => Promise<void>;
    /** Hold a dangerous step for the owner's 진행. */
    readonly hold: (task: MacTask) => Promise<void>;
    /** The name the Mac shows for an app the model named in English or Korean ("TextEdit" -> "텍스트 편집기"). */
    readonly appName?: (app: string) => Promise<string>;
    readonly autoSend?: boolean;
    readonly settingsFree?: boolean;
    /** A password / Touch ID sheet is up: tell the owner and wait until it closes (true) or gives up (false). */
    readonly waitPassword?: (app: string, inWindow?: string) => Promise<boolean>;
    /** The tips learned for an app, and how one is learned after a task that failed one way and worked another. */
    readonly tips?: (app: string) => readonly string[];
    readonly learnTip?: (app: string, turns: readonly Turn[]) => Promise<void>;
    /** The recipe learned for this goal, if any; played with no model once the gate says the goal lacks nothing. */
    readonly replay?: Replay;
  };

export type ReplayResult = Pick<GoalResult, "ok" | "history" | "before" | "after"> & {
  readonly shown: readonly string[];
};

export type GoalResult = {
  readonly ok: boolean;
  readonly text: string;
  readonly history: readonly Turn[];
  readonly tiers: readonly Tier[];
  readonly held: boolean;
  readonly plan?: readonly string[];
  /** What the gate made of the goal; its `missing` set means the run stopped there to ask the owner. */
  readonly intent?: Intent;
  /** When every step that worked can be replayed by name, menu or key in one app: worth keeping as a recipe. */
  readonly recipe?: MacTask;
  /** A recipe played with no model (the gate said the goal lacks nothing). */
  readonly played?: { readonly recipe: MacTask; readonly result: ReplayResult };
  /** The gate's ask when the goal stopped for a value (`intent.missing`); the recipe key keeps it, so a re-ask replays. */
  readonly missing?: Intent["missing"];
  readonly before?: Uint8Array<ArrayBuffer>;
  readonly after?: Uint8Array<ArrayBuffer>;
};

/** `recipe`: a task the same words did before; run with no model once the gate says the goal lacks nothing. */
export const runGoal = async (e: Engine, goal: string, d: GoalDeps, recipe?: MacTask): Promise<GoalResult> => {
  let tier: Tier = wantsSonnet(goal) ? "sonnet" : "deepseek";
  const tiers: Tier[] = [tier];
  const history: Turn[] = [];
  const steps: { app: string; step: string }[] = [];
  const typed: string[] = [];
  /** The app of the last action that failed: a task that ends well after it has a way worth remembering there. */
  let missed: string | undefined;
  let replayable = true;
  let fails = 0;
  let app: string | undefined;
  /** The app's window the model chose with look; unset, the front titled one. */
  let title: string | undefined;
  const names = new Map<string, string>();
  const named = async (a: string): Promise<string> => {
    if (!names.has(a)) names.set(a, d.appName ? await d.appName(a).catch(() => a) : a);
    return names.get(a) ?? a;
  };
  let plan: readonly string[] = [];
  let intent: Intent | undefined;
  /** The Safari tab this task opened, and whether the last action was on it (then its page is shown, not an app). */
  let tab: number | undefined;
  let onWeb = false;
  /** Whether a page of the task's tab was ever read: an answer about a website needs one (see NO_PAGE). */
  let pageRead = false;
  let before: Uint8Array<ArrayBuffer> | undefined;
  const wait = d.waitPassword;
  const sheets = { acted: false, stale: new Set<string>(), noted: new Set<string>() };
  const shown = (where: string) => (where.endsWith("Agent") ? "맥 암호 창" : `${where} 암호 창`);
  const menus = new Map<string, string>();
  const windows = async (): Promise<Win[]> => ((await e.call("windows")).result as Win[] | undefined) ?? [];
  const snapshotOf = async (id: string): Promise<string> =>
    ((await e.call("ax.snapshot", { target: id, opts: { all: true, maxNodes: 3000 } })).result as { text?: string })
      ?.text ?? "";
  const finish = async (ok: boolean, text: string, held = false, missing?: Intent["missing"]): Promise<GoalResult> => {
    if (ok && missed && d.learnTip) await d.learnTip(missed, history).catch(() => undefined);
    const w = app ? findWindow(await windows(), app, title) : undefined;
    const after = d.photos && w ? await photo(e, w.id) : undefined;
    const apps = new Set(steps.map((s) => s.app));
    const recipe =
      ok && replayable && steps.length && apps.size === 1
        ? { app: steps[0]?.app ?? "", steps: steps.map((s) => s.step) }
        : undefined;
    return {
      ok,
      text,
      history,
      tiers,
      held,
      ...(plan.length ? { plan } : {}),
      ...(intent ? { intent } : {}),
      ...(missing ? { missing } : {}),
      ...(recipe ? { recipe } : {}),
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
    };
  };
  const toSonnet = (): void => {
    tier = "sonnet";
    tiers.push(tier);
    fails = 0;
    history.push({ act: "모델 바꿈", result: "sonnet 이(가) 이어서 함" });
  };
  const failed = (): "same" | "switched" | "out" => {
    fails++;
    const next = nextTier(tier, fails);
    if (!next) return "out";
    if (next === tier) return "same";
    toSonnet();
    return "switched";
  };

  // A learned recipe runs with no model at all, as before the gate: the same words never spend a model call, and a
  // DeepSeek hiccup cannot turn a known replay into a head run. The lookup (mac-do.ts learnedKey) already leaves out a
  // goal that lacks a value the gate asked for, so this never skips the ask. A failed replay falls through to the gate.
  const played = recipe && d.replay ? await d.replay(recipe) : undefined;
  if (played?.ok && recipe)
    return { ...(await finish(true, "")), history: played.history, tiers: [], played: { recipe, result: played } };
  // The gate: a "not feasible" from DeepSeek is asked of Sonnet once more; Sonnet's no ends the task untouched.
  // It lives in mac-intent.ts: the typed intent, the request ends untouched, or it asks for what the goal lacks.
  const apps = async () => [...new Set((await windows()).map((w) => w.app))];
  const gate = await resolveIntent(goal, { think: d.think, tier: () => tier, toSonnet, apps, history });
  if ("stop" in gate) return finish(false, gate.stop);
  intent = gate.intent;
  plan = intent.milestones;
  if (intent.missing.length) return finish(false, askText(intent.missing), false, intent.missing);
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    if (d.stopped()) return finish(false, '도리방 "멈춰"로 멈췄어요');
    let wins = await windows();
    const lock = wins.find((x) => isPasswordApp(x.app));
    // The owner types the password (screen sharing from the phone); the task goes on once the sheet is gone.
    if (lock) {
      const a = await waitSheet(sheets, lock.id, shown(lock.app), history, wait && (() => wait(lock.app)));
      if (!a.closed) return finish(false, "맥 암호 창이 닫히지 않아서 멈췄어요");
      if (a.wait) wins = await windows();
    }
    const w = app ? findWindow(wins, app, title) : undefined;
    const titles = w ? wins.filter((x) => x.app === w.app && x.title.trim()).map((x) => x.title) : [];
    if (w && d.photos && !before) before = await photo(e, w.id);
    let snapshot = w ? await snapshotOf(w.id) : "";
    // A password sheet inside the app's own window waits for the owner the same way (지브 2026-12-03).
    if (w && sheetPassword(snapshot)) {
      const a = await waitSheet(sheets, w.id, shown(w.app), history, wait && (() => wait(w.app, w.id)));
      if (!a.closed) return finish(false, "맥 암호 창이 닫히지 않아서 멈췄어요");
      if (a.wait) snapshot = await snapshotOf(w.id);
    }
    if (lock || w) forgetGone(sheets, [lock?.id ?? "", w?.id ?? ""], new Set(wins.map((x) => x.id)));
    if (w && !menus.has(w.app)) menus.set(w.app, await menuView(e, w.id).catch(() => ""));
    const seen: TabSeen = onWeb ? await tabPage(d.browser, tab, d.waitCaptcha, history) : {};
    if (seen.stop) return finish(false, seen.stop);
    pageRead ||= Boolean(seen.page);
    const q = prompt(
      goal,
      [...new Set(wins.map((x) => x.app))],
      w?.app,
      modelView(snapshot),
      w ? (menus.get(w.app) ?? "") : "",
      plan,
      history,
      w ? [w.title, ...titles.filter((t) => t !== w.title)] : [],
      w ? (d.tips?.(w.app) ?? []) : [],
      onWeb ? (seen.page ? webView(seen.page, d.codeSince !== undefined) : "(페이지를 아직 못 읽었어요)") : undefined,
    );
    const thought = await d.think(tier, q);
    const dec = "text" in thought ? parseDecision(thought.text) : undefined;
    if (!dec) {
      history.push({ act: "(모델 답 이상)", result: "error" in thought ? thought.error : badAnswerNote(thought.text) });
      if (failed() === "out") return finish(false, "모델이 답을 제대로 못 했어요");
      continue;
    }
    if (dec.plan) plan = dec.plan;
    const act = "app" in dec.act ? { ...dec.act, app: await named(dec.act.app) } : dec.act;
    const look = dec.reflect ? ` (돌아보기: ${dec.reflect})` : "";
    if (act.do === "done" && !pageRead && history.some(webTurn)) {
      history.push(NO_PAGE);
      if (failed() === "out") return finish(false, "사이트를 열지 못해서 멈췄어요");
      continue;
    }
    if (act.do === "done") return finish(true, act.answer);
    if (act.do === "fail") {
      // DeepSeek giving up hands the task to Sonnet at once; Sonnet giving up ends it.
      history.push({ act: actLine(act) + look, result: "모델이 포기" });
      const captcha = onWeb ? await askCaptcha(d, tab, seen.page, act.reason, history) : undefined;
      if (captcha === "stop") return finish(false, act.reason);
      if (captcha) continue;
      if (tier === "sonnet") return finish(false, act.reason);
      fails = DEEPSEEK_FAILS - 1;
      failed();
      continue;
    }
    const web = act.do === "web";
    if (!web && (act.do === "look" || act.do === "open" || act.app !== app))
      title = act.do === "look" ? act.window : undefined;
    if (!web) app = act.app;
    const r: WebResult = web
      ? await doWeb(act, webCtx(d, tab, seen.page))
      : await doAct(e, act, { ...d, wins, ...(w ? { shown: w } : {}), snapshot, windows, typed });
    if (web && r.tab !== undefined) tab = r.tab;
    onWeb = web && tab !== undefined;
    if (act.do !== "look") sheets.acted = true;
    if (r.ok && act.do === "type") typed.push(act.text);
    if (r.end) {
      // An action that ended the run (a hold, a stop with the owner in front) still counts as its own for a sheet: the
      // next turn must wait on a password sheet this run raised, not pass it off as an earlier request's.
      if (act.do !== "look") sheets.acted = true;
      return finish(false, r.end.text, r.end.held);
    }
    history.push({ act: actLine(act) + look, result: r.result });
    // Only what worked is learned: a failed step in the recipe would fail every replay.
    if (r.ok && r.step && !web) steps.push({ app: act.app, step: r.step });
    if (web || (r.ok && (act.do === "type" || (act.do === "press" && !r.step)))) replayable = false;
    if (!r.ok) missed = web ? "Safari" : act.app;
    if (!r.ok && failed() === "out") return finish(false, `더 못 하겠어요: ${r.result}`);
  }
  return finish(false, `${MAX_TURNS}번 해도 끝나지 않아서 멈췄어요`);
};

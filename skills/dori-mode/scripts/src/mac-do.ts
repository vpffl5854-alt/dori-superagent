/**
 * dori mac do: a spoken request run end to end. A request done before is replayed from its learned recipe with no
 * model at all, before the gate; if the replay fails (the app changed), the gate sees it and the head works it out again.
 * A recipe the gate answered for is saved under the words that answered it (learnedKey), so the words that lacked a
 * value are never a key of their own and always reach the gate, which asks. A success made only of presses
 * in one app is learned for next time. 도리방 gets the before/after photos, what was done, and which model decided.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dorichatBot } from "./dorichat-bot.ts";
import type { DoriConfig } from "./config.ts";
import { findWindow, type MacTask, type Win } from "./mac.ts";
import { enginePath, foregroundGranted, openEngine } from "./mac-engine.ts";
import { type GoalResult, type ReplayResult, runGoal } from "./mac-goal.ts";
import { sendCmd } from "./browser-bridge.ts";
import { frontBundle, handClick, loginFront, safariToFront } from "./mac-login.ts";
import type { Browser } from "./mac-web.ts";
import { hidIdleMs, isStopped, macConfig, macDir, submit, waitCaptcha } from "./mac-jobs.ts";
import { waitPassword } from "./mac-password.ts";
import { addTip, appendHistory, keyForSave, learnedFor, parseTip, tipPrompt, tipsOf } from "./mac-learn.ts";
import { parseQuick } from "./mac-quick.ts";
import { runQuick } from "./mac-quick-run.ts";
import { runTask } from "./mac-run.ts";
import { ask } from "./mac-think.ts";
import { run } from "./run.ts";

type Learned = Record<string, MacTask & { readonly asked?: string; readonly missing?: readonly string[] }>;
const loginHelpers = { activate: safariToFront, frontApp: frontBundle, click: handClick };
const learnedPath = (config: DoriConfig): string => macDir(config, "learned.json");
const readLearned = (config: DoriConfig): Learned =>
  existsSync(learnedPath(config)) ? (JSON.parse(readFileSync(learnedPath(config), "utf8")) as Learned) : {};

/** Opens an app in the background; a Korean name ("계산기") is found through Spotlight's localized names. */
/** The name the Mac shows for an app (its display name, "TextEdit" -> "텍스트 편집기"); the name itself otherwise. */
export const shownAppName = async (app: string): Promise<string> => {
  const q = (field: string) =>
    run(
      ["mdfind", `kMDItemContentType == "com.apple.application-bundle" && ${field} == "${app.replace(/"/g, "")}.app"c`],
      {
        timeoutMs: 10_000,
      },
    );
  const path = ((await q("kMDItemFSName")).out.trim() || (await q("kMDItemDisplayName")).out.trim()).split("\n")[0];
  if (!path) return app;
  const shown = (await run(["mdls", "-raw", "-name", "kMDItemDisplayName", path], { timeoutMs: 10_000 })).out.trim();
  // Names read from the file system are decomposed Hangul (NFD); the engine's app names are composed (NFC).
  return shown && shown !== "(null)" ? shown.replace(/\.app$/, "").normalize("NFC") : app;
};

const openApp = async (app: string, background = true, url?: string): Promise<boolean> => {
  const bg = background ? ["-g"] : [];
  const page = url ? [url] : [];
  if ((await run(["open", ...bg, "-a", app, ...page], { timeoutMs: 20_000 })).code === 0) return true;
  const found = (await run(["mdfind", "-name", app], { timeoutMs: 20_000 })).out
    .split("\n")
    .find((p) => p.endsWith(".app"));
  return found ? (await run(["open", ...bg, "-a", found, ...page], { timeoutMs: 20_000 })).code === 0 : false;
};

export const doGoal = async (config: DoriConfig, goal: string): Promise<GoalResult & { replayed: boolean }> => {
  /** 인증번호는 이 일을 시작한 뒤 온 문자만 쓴다. */
  const since = Date.now();
  const c = macConfig(config);
  const path = enginePath(c.engine);
  const empty = { history: [], tiers: [], held: false, replayed: false as const };
  if (!path) return { ok: false, text: "OmO 화면 엔진을 못 찾았어요", ...empty };
  const { engine, caps } = await openEngine(path);
  try {
    if (caps.screenLocked || caps.displayAsleep)
      return { ok: false, text: "맥 화면이 잠겨 있거나 꺼져 있어요", ...empty };
    const base = {
      stopped: () => isStopped(config),
      sleep: (ms: number) => Bun.sleep(ms),
      waitMs: c.waitMs ?? 10_000,
      maxWaits: c.maxWaits ?? 30,
      photos: true,
      ownerIdleMs: hidIdleMs,
      foregroundGrant: () => foregroundGranted(engine),
    };
    const answered = learnedFor(readLearned(config), goal);
    const learned = answered?.recipe;
    /** The goal done before by the same words: its steps run again with no model, from its app. */
    const replay = async (recipe: MacTask): Promise<ReplayResult> => {
      // A learned task starts where the model's run started: with its app open.
      const wins = ((await engine.call("windows")).result as Win[] | undefined) ?? [];
      if (!findWindow(wins, recipe.app)) {
        await openApp(recipe.app);
        await Bun.sleep(1_500);
      }
      const r = await runTask(engine, recipe, { ...base, foregroundGrant: () => foregroundGranted(engine) });
      return {
        ok: r.ok,
        shown: r.shown,
        history: [{ act: `${recipe.app}: ${recipe.steps.join(" → ")}`, result: r.ok ? "레시피 그대로" : "실패" }],
        ...(r.before ? { before: r.before } : {}),
        ...(r.after ? { after: r.after } : {}),
      };
    };
    const browser: Browser = (cmd) =>
      sendCmd(config, cmd).catch((e: unknown) => ({
        ok: false,
        error: `도리 손 다리에 못 붙었어요: ${e instanceof Error ? e.message : String(e)}`,
      }));
    /** The app in front before a login brought Safari forward: it goes back to the front when the task ends. */
    let front: string | undefined;
    const g = await runGoal(
      engine,
      goal,
      {
        ...base,
        foregroundGrant: () => foregroundGranted(engine),
        ...(learned ? { replay } : {}),
        think: (tier, p) => ask(tier, c.think ?? {}, p, run, macDir(config)),
        openApp: async (app, url) => void (await openApp(app, true, url)),
        appName: shownAppName,
        autoSend: c.autoSend ?? false,
        settingsFree: c.settingsFree ?? false,
        waitPassword: (app, inWindow) => waitPassword(config, engine, app, undefined, inWindow),
        tips: (app) => tipsOf(macDir(config), app),
        learnTip: async (app, turns) => {
          const t = await ask("deepseek", c.think ?? {}, tipPrompt(goal, app, turns), run, macDir(config));
          const tip = "text" in t ? parseTip(t.text) : undefined;
          if (!tip) return;
          addTip(macDir(config), app, tip);
          console.log(`MAC_TIP ${app}: ${tip}`);
        },
        hold: async (task) => void (await submit(config, task, true)),
        browser,
        waitCaptcha: (url, stillUp) => waitCaptcha(config, url, stillUp),
        login: async (tabId) => {
          const r = await loginFront(engine, tabId, { ...base, ...loginHelpers, browser });
          front ??= r.front;
          return r;
        },
        codeSince: since,
      },
      learned,
    );
    if (front) await run(["open", "-b", front], { timeoutMs: 10_000 });
    if (g.ok && g.recipe) saveRecipe(config, goal, g, answered?.asked);
    return { ...g, replayed: Boolean(g.played) };
  } finally {
    await engine.close();
  }
};

/** Keeps this success as a recipe: under the ask's group key when the run answered one, else its own words. */
/**
 * Keeps this success as a recipe under the words that answered it, with the fields its gate asked for (so a later ask of
 * the same words is not a plain recipe): another answer to the same ask is other words, and other words are other keys.
 */
export const saveRecipe = (config: DoriConfig, goal: string, g: GoalResult, asked: string | undefined): void => {
  if (!g.ok || !g.recipe) return;
  const fields = (g.missing ?? []).map((x) => x.field);
  if (asked) fields.push(...(g.intent?.missing ?? []).map((x) => x.field));
  const recipe = fields.length ? { ...g.recipe, asked: asked ?? goal, missing: fields } : g.recipe;
  writeFileSync(
    learnedPath(config),
    JSON.stringify({ ...readLearned(config), [keyForSave(goal, fields)]: recipe }, null, 2),
  );
};

export const goalReport = (goal: string, g: GoalResult & { replayed: boolean }): string => {
  const done = g.ok && !g.replayed;
  const played = g.played;
  return [
    `${g.ok ? "맥 작업 끝" : g.held ? "맥 작업 승인 대기" : g.intent?.missing.length ? "맥 작업 되묻기" : "맥 작업 실패"}: ${goal}`,
    g.replayed
      ? `배운 순서대로 했어요 (모델 없이)${played?.result.shown?.length ? `. 보이는 값: ${played.result.shown.slice(0, 3).join(", ")}` : ""}`
      : g.text,
    ...(g.history.length ? ["한 일:", ...g.history.map((h, i) => `${i + 1}. ${h.act} → ${h.result}`)] : []),
    g.replayed ? "모델: 안 씀 (배운 순서)" : `모델: ${g.tiers.join(" → ") || "-"}`,
    ...(done && g.recipe ? ["다음엔 이 순서를 그대로 해요 (모델 없이)"] : []),
  ].join("\n");
};

/** Hands the result to the asker's own command too (`reply`, e.g. doritalk-say for a 도리톡 room): `… [--photo F] "<text>"`. */
const replyWith = async (
  reply: readonly string[] | undefined,
  text: string,
  photo?: Uint8Array<ArrayBuffer>,
): Promise<void> => {
  if (!reply?.length) return;
  const file = photo ? join(tmpdir(), `mac-reply-${Date.now()}.png`) : undefined;
  if (file && photo) writeFileSync(file, photo);
  const r = await run([...reply, ...(file ? ["--photo", file] : []), text], { timeoutMs: 60_000 });
  if (file) rmSync(file, { force: true });
  if (r.code !== 0) console.log(`MAC_REPLY_FAILED ${r.code} ${(r.err || r.out).slice(0, 160)}`);
};

export const doAndReport = async (
  config: DoriConfig,
  id: string,
  goal: string,
  send: boolean,
  reply?: readonly string[],
): Promise<boolean> => {
  const bot = send ? dorichatBot(config) : undefined;
  const chatId = bot?.cfg.chatId;
  const quick = parseQuick(goal);
  if (quick) {
    const q = await runQuick(quick, openApp, macConfig(config).think);
    console.log(`MAC_QUICK ${id} ${quick.kind} ok=${q.ok} ${q.text}`);
    if (bot && chatId)
      await (q.photo ? bot.tg.sendPhoto({ chatId }, q.photo, "screen.jpg", q.text) : bot.tg.send({ chatId }, q.text));
    await replyWith(reply, q.text, q.photo);
    return q.ok;
  }
  const g = await doGoal(config, goal);
  const text = goalReport(goal, g);
  appendHistory(macDir(config), {
    at: new Date().toISOString(),
    id,
    goal,
    ok: g.ok,
    held: g.held,
    text: g.text,
    turns: g.history,
    ...(g.intent ? { intent: g.intent } : {}),
  });
  console.log(`MAC_DO ${id} ok=${g.ok} tiers=${g.tiers.join(">") || "recipe"}\n${text}`);
  if (bot && chatId) {
    if (g.before) await bot.tg.sendPhoto({ chatId }, g.before, "before.png", "하기 전");
    if (g.after) await bot.tg.sendPhoto({ chatId }, g.after, "after.png", text);
    else await bot.tg.send({ chatId }, text);
  }
  await replyWith(reply, text, g.after);
  return g.ok;
};

/**
 * What 맥손 hands the owner in 도리방 while a task waits on its page: a captcha to solve, or a login it could not
 * finish (장부 2026-12-13). The owner's button press lands as a file under the mac state's `solved` folder.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { macCallback, type Win } from "./mac.ts";
import type { Engine } from "./mac-engine.ts";
import { isStopped, macDir, newId } from "./mac-jobs.ts";
import { type Browser, readPage, type WebResult } from "./mac-web.ts";

type Say = (text: string, markup?: unknown) => Promise<void>;
const sayDorichat =
  (config: DoriConfig): Say =>
  async (text, reply_markup) => {
    const bot = dorichatBot(config);
    if (bot?.cfg.chatId)
      await bot.tg.call("sendMessage", { chat_id: bot.cfg.chatId, text, ...(reply_markup ? { reply_markup } : {}) });
  };
const solvedPath = (config: DoriConfig, id: string): string => {
  mkdirSync(macDir(config, "solved"), { recursive: true });
  return macDir(config, "solved", id);
};
/** 도리방's 풀었어 on a captcha 맥손 is waiting on. */
export const markSolved = (config: DoriConfig, id: string): void => writeFileSync(solvedPath(config, id), "");

/** What 맥손 hands the owner on its page: a captcha to solve, or a login it could not finish (장부 2026-12-13). */
export type OwnerWait = "captcha" | "login";
const WAIT_TEXT: Record<
  OwnerWait,
  { ask: (url: string, why: string) => string; button: string; done: string; still?: string; timeout: string }
> = {
  captcha: {
    ask: (url) =>
      `🧩 맥손이 쓰는 사파리 탭에 캡챠가 떴어요: ${url}\n사파리에서 그 탭을 열어 풀고 [풀었어]를 눌러 주세요(10분 기다려요).`,
    button: "풀었어",
    done: "캡챠가 풀렸어요. 맥손이 이어서 할게요",
    still: "아직 그 탭에 캡챠가 보여요. 다 풀리면 알아서 이어서 해요",
    timeout: "캡챠가 10분 동안 안 풀려서 맥손이 멈췄어요",
  },
  login: {
    ask: (url, why) =>
      `🔑 맥손이 로그인에서 막혔어요: ${url}${why ? `\n${why}` : ""}\n사파리 그 탭에서 로그인하고 [했어]를 눌러 주세요(10분 기다려요).`,
    button: "했어",
    done: "로그인 칸이 사라졌어요. 맥손이 이어서 할게요",
    timeout: "로그인을 10분 동안 기다렸는데 안 돼서 맥손이 멈췄어요",
  },
};
type Shot = (photo: Uint8Array<ArrayBuffer>, caption: string) => Promise<void>;
const shotDorichat =
  (config: DoriConfig): Shot =>
  async (photo, caption) => {
    const bot = dorichatBot(config);
    if (bot?.cfg.chatId) await bot.tg.sendPhoto({ chatId: bot.cfg.chatId }, photo, "page.png", caption);
  };

/**
 * A captcha or a login on 맥손's page: 도리방 gets the tab's photo when there is one, then one ask with a button. A
 * captcha goes on as soon as the page no longer shows one (a press of 풀었어 checks again at once); a login goes on at
 * 했어 or once the login form is gone. Both give up after `waitMs` (10 minutes) or on 멈춰.
 */
export const waitOwner = async (
  config: DoriConfig,
  kind: OwnerWait,
  url: string,
  stillUp: () => Promise<boolean>,
  o: {
    say?: Say;
    shot?: Shot;
    photo?: () => Promise<Uint8Array<ArrayBuffer> | undefined>;
    why?: string;
    waitMs?: number;
    tickMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<boolean> => {
  const say = o.say ?? sayDorichat(config);
  const sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  const t = WAIT_TEXT[kind];
  const id = newId();
  const photo = await o.photo?.().catch(() => undefined);
  // The photo is a help, not the ask: a failed send must not keep [했어]/[풀었어] from going out (리뷰 #97).
  if (photo)
    await (o.shot ?? shotDorichat(config))(photo, "맥손이 보고 있는 화면").catch((e: unknown) =>
      console.error(`MAC_OWNER_PHOTO_FAILED ${e instanceof Error ? e.message : String(e)}`),
    );
  await say(t.ask(url, o.why ?? ""), {
    inline_keyboard: [[{ text: t.button, callback_data: macCallback("solved", id) }]],
  });
  let nagged = false;
  for (let left = o.waitMs ?? 600_000; left > 0; left -= o.tickMs ?? 3_000) {
    await sleep(o.tickMs ?? 3_000);
    if (isStopped(config)) return false;
    const pressed = existsSync(solvedPath(config, id));
    if (pressed) rmSync(solvedPath(config, id), { force: true });
    if ((kind === "login" && pressed) || !(await stillUp())) {
      await say(t.done);
      return true;
    }
    if (pressed && !nagged && t.still) {
      nagged = true;
      await say(t.still);
    }
  }
  await say(t.timeout);
  return false;
};
export const waitCaptcha = (
  config: DoriConfig,
  url: string,
  stillUp: () => Promise<boolean>,
  o: Parameters<typeof waitOwner>[4] = {},
): Promise<boolean> => waitOwner(config, "captcha", url, stillUp, o);

/** A login 맥손 could not finish, as the head's web step sees it: on once the owner logged in, else the task stops. */
export const loginByOwner = async (
  config: DoriConfig,
  b: Browser,
  url: string,
  why: string,
  tabId: number,
  o: Parameters<typeof waitOwner>[4] = {},
): Promise<WebResult> => {
  // Only a page read back without its login form counts as logged in: an unreadable tab is not proof (리뷰 #97).
  const still = async (): Promise<boolean> => (await readPage(b, tabId))?.login !== false;
  return (await waitOwner(config, "login", url, still, { why, ...o }))
    ? { ok: true, result: "지브가 로그인했어요. 페이지를 다시 보고 이어서 하세요" }
    : { ok: false, result: "", end: { text: `로그인을 못 해서 멈췄어요: ${why}`, held: false } };
};

/**
 * The task tab's photo for 도리방 when 맥손 hands the owner a captcha or a login (장부 2026-12-13). Only a tab Safari
 * already shows in its window is photographed: no tab is brought forward for it, so the owner's own tab stays put.
 */
export const tabShot = async (
  e: Engine,
  b: Browser,
  tabId: number | undefined,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  if (tabId === undefined) return undefined;
  const tabs = ((await b({ op: "tabs", args: {} })).data ?? []) as {
    tabId?: number;
    title?: string;
    active?: boolean;
  }[];
  const t = tabs.find((x) => x.tabId === tabId);
  if (!t?.active || !t.title) return undefined;
  const wins = ((await e.call("windows")).result as Win[] | undefined) ?? [];
  const same = wins.filter((x) => x.app === "Safari" && x.title === t.title);
  // Two Safari windows of one title could be the owner's own: no photo rather than the wrong window (리뷰 #97).
  const w = same.length === 1 ? same[0] : undefined;
  if (!w) return undefined;
  const shot = (await e.call("capture", { target: w.id, caps: { maxWidth: 900, maxBytes: 2_000_000 } })).result as
    | { data?: string }
    | undefined;
  return shot?.data ? new Uint8Array(Buffer.from(shot.data, "base64")) : undefined;
};

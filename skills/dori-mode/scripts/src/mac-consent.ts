/**
 * macOS permission prompts ("Herdr Core.app에서 Finder.app을(를) 제어하려고 합니다") handed to the owner's phone.
 * 맥손 watches for them; a new one goes to 도리방 as a photo with its text and one button per choice. The owner's
 * press is pressed on the Mac by 맥손, and only if the same prompt is still there: a prompt that changed or closed is
 * left alone. Nothing here ever answers a prompt by itself (see isConsentApp in mac.ts).
 * A prompt that asks for a password (SecurityAgent, 2026-12-08) gets no buttons: a press there cannot carry the
 * password, so it takes the 🔐 path a task takes (mac-password.ts waitPassword) and the owner types it from 도리방.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { isPasswordApp, type Win } from "./mac.ts";
import type { Engine } from "./mac-engine.ts";
import { macDir, newId } from "./mac-jobs.ts";
import { waitPassword } from "./mac-password.ts";

/** Windows that are prompts (not System Settings itself, a normal window the owner works in). */
const PROMPT_APPS = /usernotificationcenter|securityagent|coreservicesuiagent|coreauth/i;
const SKIP_BUTTON = /^(도움말|help)$/i;

/** A prompt asking for a password: a text field next to words that ask for one (SecurityAgent's "암호:", 2026-12-08). */
const asksPassword = (snapshot: string): boolean =>
  /^\s*- (?:secure)?textfield\b/m.test(snapshot) && /statictext[^\n]*: "[^"\n]*(?:암호|password)/i.test(snapshot);

export type PromptView = { readonly text: string; readonly buttons: readonly string[] };
type Saved = {
  readonly id: string;
  readonly windowId: string;
  readonly app: string;
  readonly key: string;
  readonly buttons: readonly string[];
  readonly password?: boolean;
  /** A press for this prompt was refused or could not land, so the next scan offers it again (2026-12-10 review). */
  readonly refused?: boolean;
};
/** How a password prompt is waited on; a test stands in for the 🔐 round trip. */
export type WaitPassword = (app: string, sheet: string) => Promise<boolean>;

/** The prompt's words and its choice buttons from its accessibility snapshot. */
export const readPrompt = (snapshot: string): PromptView => ({
  text: [...snapshot.matchAll(/- statictext[^\n]*?: "([^"\n]+)"/g)].map((m) => m[1] ?? "").join("\n"),
  buttons: [...snapshot.matchAll(/- button "([^"\n]+)" \[ref=e\d+\]/g)]
    .map((m) => m[1] ?? "")
    .filter((b) => b && !SKIP_BUTTON.test(b)),
});

/** The same window showing the same words is the same prompt. */
export const promptKey = (windowId: string, v: PromptView): string =>
  createHash("sha256")
    .update(`${windowId}\n${v.text}\n${v.buttons.join("|")}`)
    .digest("hex")
    .slice(0, 16);

export const consentCallback = (id: string, n: number): string => `perm:${id}:${n}`;
export const parseConsentPress = (data: string | undefined): { id: string; n: number } | undefined => {
  const m = /^perm:([A-Za-z0-9]+):(\d{1,2})$/.exec(data ?? "");
  return m?.[1] && m[2] ? { id: m[1], n: Number(m[2]) } : undefined;
};

/** 도리방's press, written by the listener (launchd) for 맥손 (Herdr) to carry out. */
export const recordDecision = (config: DoriConfig, id: string, n: number): boolean => {
  if (!existsSync(macDir(config, "consent", `${id}.json`))) return false;
  writeFileSync(macDir(config, "consent", `${id}.decision`), String(n));
  return true;
};

const snapshotOf = async (e: Engine, id: string): Promise<string> =>
  ((await e.call("ax.snapshot", { target: id, opts: { all: true, maxNodes: 200 } })).result as { text?: string })
    ?.text ?? "";

/** The 🔐 waits this module started and has not seen end; kept so a second scan cannot offer a twin for one window. */
const pending = new Set<Promise<unknown>>();
/** Windows holding a live 🔐 wait, so the next scan cannot offer a twin for one sheet (2026-12-10 review). */
const waiting = new Set<string>();

/** New prompts on screen go to 도리방 once each. */
export const scanConsent = async (
  e: Engine,
  config: DoriConfig,
  wait: WaitPassword = (app, sheet) => waitPassword(config, e, app, { job: false, sheet }),
): Promise<number> => {
  const bot = dorichatBot(config);
  const chatId = bot?.cfg.chatId;
  const wins = (((await e.call("windows")).result as Win[] | undefined) ?? []).filter((w) => PROMPT_APPS.test(w.app));
  const saved = readdirSync(macDir(config, "consent"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(macDir(config, "consent", f), "utf8")) as Saved);
  // A prompt that has closed (the owner answered it at the Mac) is forgotten; a late press for it is refused.
  for (const p of saved)
    if (!wins.some((w) => w.id === p.windowId) && !existsSync(macDir(config, "consent", `${p.id}.decision`)))
      rmSync(macDir(config, "consent", `${p.id}.json`), { force: true });
  // A record still waiting for the owner's decision counts as seen; one whose press was refused does not, or the prompt it
  // was refused for would never be offered again (2026-12-10 review).
  const seen = saved.filter((p) => !p.refused).map((p) => p.key);
  let sent = 0;
  for (const w of wins) {
    const snap = await snapshotOf(e, w.id);
    const v = readPrompt(snap);
    const key = promptKey(w.id, v);
    const password = isPasswordApp(w.app) || asksPassword(snap);
    if ((!v.buttons.length && !password) || seen.includes(key)) continue;
    seen.push(key);
    const id = newId();
    writeFileSync(
      macDir(config, "consent", `${id}.json`),
      JSON.stringify({ id, windowId: w.id, app: w.app, key, buttons: password ? [] : v.buttons, password }),
    );
    if (password) {
      // Only SecurityAgent's sheet can be typed into from here; a password field elsewhere is the owner's at the Mac.
      console.log(`MAC_CONSENT_PASSWORD ${id} ${w.app}`);
      sent++;
      if (isPasswordApp(w.app)) {
        // One 🔐 per window, not per scan: the sheet's text grows after the first press (it may say the field is not
        // selected), so a key made from that text would differ every ten seconds and offer a twin 🔐 each time, and each
        // extra waiter presses Escape on the owner's own sheet when it times out (2026-12-10 review).
        const windowKey = `password:${w.id}`;
        // The claim follows the live wait: a scan that runs while the 🔐 is still up (the sheet's text grew after the first
        // press, so its key changed) must not offer a twin, and the claim is released the moment that wait settles - a
        // wait that already returned is a sheet the owner answered or dismissed, and the next scan may offer again.
        if (waiting.has(windowKey)) continue;
        waiting.add(windowKey);
        // The 🔐 wait runs to its own end (up to a minute) without holding the scan: 맥손's loop dequeues work every
        // ten seconds, and a prompt on screen must not stall it. Only the claim is released when the wait settles: the
        // record stays, because it is how the owner's decision comes back for that sheet.
        // The release is attached with then, not finally: the claim has to be gone as soon as the wait answers, before a
        // scan that runs in the same turn reads it (2026-12-10 review).
        const again = wait(w.app, w.id).then(
          (answered) => {
            waiting.delete(windowKey);
            return answered;
          },
          (e: unknown) => {
            waiting.delete(windowKey);
            throw e;
          },
        );
        pending.add(again);
        void again.finally(() => pending.delete(again));
        continue;
      }
      if (bot && chatId)
        await bot.tg.send(
          { chatId },
          `맥에 암호 칸이 있는 창이 떴어요 (${w.app})\n${v.text.slice(0, 600)}\n\n암호가 필요해서 허용 버튼은 안 보냈어요. 맥에서 직접 넣어 주세요.`,
        );
      continue;
    }
    console.log(`MAC_CONSENT_ASKED ${id} ${w.app} ${v.buttons.join("|")}`);
    sent++;
    if (!bot || !chatId) continue;
    const shot = (await e.call("capture", { target: w.id, caps: { maxWidth: 800 } })).result as
      | { data?: string }
      | undefined;
    if (shot?.data)
      await bot.tg.sendPhoto(
        { chatId },
        new Uint8Array(Buffer.from(shot.data, "base64")),
        "prompt.png",
        "맥에 권한 창이 떴어요",
      );
    await bot.tg.call("sendMessage", {
      chat_id: chatId,
      text: `맥 권한 창 (${w.app})\n${v.text.slice(0, 600)}\n\n어떻게 할까요? 누르시면 맥손이 그대로 눌러요.`,
      reply_markup: {
        inline_keyboard: [v.buttons.map((b, n) => ({ text: b, callback_data: consentCallback(id, n) }))],
      },
    });
  }
  return sent;
};

/** The owner's presses, pressed on the Mac if the very same prompt is still showing; each answer goes back to 도리방. */
export const applyConsent = async (e: Engine, config: DoriConfig): Promise<number> => {
  const bot = dorichatBot(config);
  const tell = async (t: string) =>
    bot?.cfg.chatId ? void (await bot.tg.send({ chatId: bot.cfg.chatId }, t)) : undefined;
  let done = 0;
  for (const f of readdirSync(macDir(config, "consent")).filter((x) => x.endsWith(".decision"))) {
    const id = f.replace(/\.decision$/, "");
    const n = Number(readFileSync(macDir(config, "consent", f), "utf8"));
    rmSync(macDir(config, "consent", f), { force: true });
    const path = macDir(config, "consent", `${id}.json`);
    if (!existsSync(path)) continue;
    const p = JSON.parse(readFileSync(path, "utf8")) as Saved;
    // The record outlives a press that did not land: a refused password prompt or a sheet whose text changed is dropped
    // here and the next scan offers it again, which needs the record still there (2026-12-10 review).
    const name = p.buttons[n];
    const snap = await snapshotOf(e, p.windowId);
    // A press on a password prompt (one sent before 2026-12-08) would go in without the password: it is dropped,
    // and the next scan asks for the password instead.
    if (p.password || isPasswordApp(p.app) || asksPassword(snap)) {
      writeFileSync(path, JSON.stringify({ ...p, refused: true }));
      console.log(`MAC_CONSENT_REFUSED ${id} password prompt`);
      await tell(`암호를 묻는 창이라 "${name ?? "?"}"은(는) 누르지 않았어요. 곧 🔐 버튼으로 다시 물어볼게요`);
      continue;
    }
    const ref = name
      ? new RegExp(`- button "${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" \\[ref=(e\\d+)\\]`).exec(snap)?.[1]
      : undefined;
    if (!snap || promptKey(p.windowId, readPrompt(snap)) !== p.key || !ref) {
      writeFileSync(path, JSON.stringify({ ...p, refused: true }));
      await tell(`권한 창이 이미 닫혔거나 바뀌어서 안 눌렀어요 (${name ?? "?"})`);
      continue;
    }
    const r = await e.call("ax.perform", { ref, action: "AXPress" });
    if (!r.error) rmSync(path, { force: true });
    console.log(`MAC_CONSENT_PRESSED ${id} ${name} ok=${!r.error}`);
    await tell(r.error ? `"${name}"을(를) 못 눌렀어요: ${r.error.message}` : `맥 권한 창에서 "${name}"을(를) 눌렀어요`);
    done++;
  }
  return done;
};

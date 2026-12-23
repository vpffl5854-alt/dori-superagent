/**
 * 맥손's chat window on 도리톡(키키): text, photos and buttons go out through the hub (`/hub/send`), and a button the
 * owner presses comes back as `dori-skill press <callback>` (the 도리톡 Mac bridge picks the press up from the hub state).
 * Telegram (`dorichatBot`) stays only when `mac.chat` is "telegram"; the default is 키키.
 */
import type { DoriConfig } from "./config.ts";
import type { MacChat } from "./macson-contract.ts";
import { doorAllowed, hubKey, keychainRun, SMS_API } from "./sms.ts";

type Bot = { readonly id: string; readonly room_id: string; readonly name: string };
const DORI_ROOM = "r_dori";
const TIMEOUT_MS = 10_000;

export type KikiChatConfig = { readonly api?: string; readonly room?: string; readonly bot?: string };
/** 운영 도리톡 hub(실제 주소). 시험에서는 여기로 못 보내게 막는다(2026-12-22: 시험이 운영 도리방에 승인 카드를 올린 사고). */
const REAL_HUB = "doritalk.lsh5854.workers.dev";
export const kikiChatTarget = (c: KikiChatConfig | undefined): { api: string; room?: string; bot: string } => {
  const given = c?.api ?? process.env["DORITALK_API"];
  // 시험에서는 설정이 비면(api 없음) 운영 주소(SMS_API)로 떨어지지 않고 여기서 실패한다: 아무것도 보내지 않는다.
  if (process.env["NODE_ENV"] === "test") {
    if (!given) throw new Error("시험에서는 mac.doritalk.api(가짜 hub)가 없으면 아무것도 보내지 않아요");
    if (given.includes(REAL_HUB))
      throw new Error(
        "시험에서는 실제 도리톡(운영 hub)으로 못 보내요 — 가짜 mac.doritalk.api 를 두거나 mac.chat='telegram' 을 쓰세요",
      );
  }
  const api = given ?? SMS_API;
  return { api, bot: c?.bot ?? "맥손", ...(c?.room ? { room: c.room } : {}) };
};

export type ChatDeps = {
  readonly key: () => Promise<string | undefined>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
};
export const chatDeps: ChatDeps = { key: () => hubKey(keychainRun), fetch: (u, i) => fetch(u, i) };

/** The password page opened from a 키키 button stays inside the 키키 window (`?pw=1`, pw.js · index.ts). */
export const pageUrlForKiki = (url: string): string => {
  try {
    const u = new URL(url);
    if (u.pathname.endsWith("/pw") && !u.searchParams.has("pw")) u.searchParams.set("pw", "1");
    return u.toString();
  } catch {
    return url;
  }
};

/** 도리톡은 봇 글의 `[[버튼:라벨]]` 을 누르는 버튼으로 그린다: 바깥에서 온 글(아이폰 kind/target·fixer 요약·맥손 결과)이 버튼이 되지 않게 `[[` 를 중화한다(briefing-doritalk.ts inert 와 같은 규칙). */
export const inert = (s: string): string => s.replace(/\[\[/g, "[\u200b[");

type MarkupBtn = { text?: unknown; callback_data?: unknown; url?: unknown; web_app?: { url?: unknown } };
/** Telegram's reply_markup (inline_keyboard · keyboard) → 도리톡's two button shapes: 링크([{_l,_u}]) and 누름([{_l,_c}]). */
export const kikiButtons = (
  reply_markup: unknown,
): { links: { _l: string; _u: string }[]; btns: { _l: string; _c: string }[] } => {
  const out: { links: { _l: string; _u: string }[]; btns: { _l: string; _c: string }[] } = { links: [], btns: [] };
  const rm = (typeof reply_markup === "object" && reply_markup !== null ? reply_markup : {}) as {
    inline_keyboard?: MarkupBtn[][];
    keyboard?: MarkupBtn[][];
  };
  for (const row of [...(rm.inline_keyboard ?? []), ...(rm.keyboard ?? [])])
    for (const b of row ?? []) {
      if (!b || typeof b !== "object") continue;
      const l = typeof b.text === "string" ? inert(b.text.trim()).slice(0, 30) : "";
      if (!l) continue;
      const c = typeof b.callback_data === "string" ? b.callback_data.trim().slice(0, 80) : "";
      const u = typeof b.url === "string" ? b.url : typeof b.web_app?.url === "string" ? b.web_app.url : "";
      if (c && /^[\w:.-]{1,80}$/.test(c)) out.btns.push({ _l: l, _c: c });
      else if (u && u.startsWith("https://")) out.links.push({ _l: l, _u: pageUrlForKiki(u) });
    }
  return out;
};

const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
/** A 맥손 photo as the hub takes it (`data:image/…;base64,…`, standard base64). */
export const photoDataUrl = (bytes: Uint8Array, filename: string): string => {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(filename)?.[1]?.toLowerCase() ?? "png";
  return `data:${MIME[ext] ?? "image/png"};base64,${Buffer.from(bytes).toString("base64")}`;
};

/** The 맥손 bot of the owner's 도리 room on 도리톡 (or `room` when set). 열쇠 없음·hub 오류·봇 없음을 서로 다른 말로 던진다. */
const botOf = async (api: string, target: { bot: string; room?: string }, deps: ChatDeps): Promise<Bot> => {
  const key = await deps.key();
  if (!key) throw new Error("허브 열쇠가 없어요 (키체인 doritalk-hub-key 또는 DORITALK_HUB_KEY)");
  const s = await deps.fetch(`${api}/hub/state?since=${Number.MAX_SAFE_INTEGER}`, {
    headers: { "x-hub": key },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!s.ok) throw new Error(`도리톡 상태를 못 읽었어요 (${s.status})`);
  const named = (((await s.json()) as { bots?: Bot[] }).bots ?? []).filter((b) => b.name === target.bot);
  const b = target.room
    ? named.find((b) => b.room_id === target.room)
    : (named.find((b) => b.room_id === DORI_ROOM) ?? named[0]);
  if (!b) throw new Error(`도리톡에 ${target.bot} 봇이 있는 방이 없어요`);
  return b;
};

/** 키키 as 맥손's chat: 글 · 사진(허브 photo) · 버튼(links · btns). undefined when the door is not https. */
export const kikiChatOf = (config: DoriConfig, c?: KikiChatConfig, deps: ChatDeps = chatDeps): MacChat | undefined => {
  const t = kikiChatTarget(c ?? (config as { mac?: { doritalk?: KikiChatConfig } }).mac?.doritalk);
  if (!doorAllowed(t.api)) return undefined;
  const post = async (body: Record<string, unknown>) => {
    const key = await deps.key();
    if (!key) throw new Error("허브 열쇠가 없어요 (키체인 doritalk-hub-key 또는 DORITALK_HUB_KEY)");
    const r = await deps.fetch(`${t.api}/hub/send`, {
      method: "POST",
      headers: { "x-hub": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`도리톡에 못 보냈어요 (${r.status})`);
    return r.json().catch(() => ({}));
  };
  let botP: Promise<Bot> | undefined;
  const botOnce = () =>
    (botP ??= botOf(t.api, t, deps).catch((e) => {
      botP = undefined;
      throw e;
    }));
  const send = async (text: string, extra: Record<string, unknown> = {}) => {
    const b = await botOnce();
    return post({ member: b.id, text: inert(text), ...extra });
  };
  return {
    send: (text) => send(text),
    photo: (bytes, filename, caption) => send(caption, { photo: photoDataUrl(bytes, filename) }),
    markup: (text, reply_markup) => {
      const { links, btns } = kikiButtons(reply_markup);
      if (!links.length && !btns.length) return send(text);
      return send(text, { ...(links.length ? { links } : {}), ...(btns.length ? { btns } : {}) });
    },
  };
};

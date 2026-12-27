/**
 * The morning briefing goes to 도리톡 (키키, the owner's chat app), as a card in 도리's room: the briefing text,
 * posted by the 도리 bot through the 도리톡 hub (the Mac bridge's hub key), and each undecided item as 도리톡 message
 * buttons (`[[버튼:진행 <id>]]`, the 도리방 labels). A press comes back as the owner's message "진행 <id>"; the 도리톡
 * Mac bridge hands that to `dori-skill briefing-press` (cli-briefing-press.ts), which takes it like a 도리방 press.
 * On unless `briefing.doritalk` is false (or `{ "enabled": false }`).
 */
import { doorAllowed, hubKey, keychainRun, SMS_API } from "./sms.ts";

export type DoritalkBriefingConfig =
  | boolean
  | {
      readonly enabled?: boolean;
      /** The hub door; DORITALK_API or the 도리톡 worker when absent. */
      readonly api?: string;
      /** The room id to post in; when absent, the 도리 room (r_dori) if the bot is there, else its first room. */
      readonly room?: string;
      /** The bot that posts; "도리" when absent. */
      readonly bot?: string;
    };
export type BriefingItem = { readonly id: string; readonly label: string };
/** A press button on the hub message (`btns`): label up to 30 characters, callback the shape `dori press` takes. */
export type DoritalkPress = { readonly label: string; readonly callback: string };
/** A file sent with a hub message: `file` is a data: URL, `name` what the room shows. */
export type DoritalkFile = { readonly file: string; readonly name: string };
type Bot = { readonly id: string; readonly room_id: string; readonly name: string };

/** 도리톡 cuts a message at 4000 characters; the card stays under it with the buttons whole. */
export const CARD_MAX = 3_900;
/** 도리톡 draws `[[버튼:…]]` only for a label of at most 30 characters. */
const LABEL_MAX = 30;
/** One item's line above its buttons. */
const ITEM_MAX = 80;
/** The 도리방 labels (dorichat.ts LABELS): the press text the bridge hands to `dori-skill briefing-press`. */
const ACTIONS = ["진행", "보류", "버리기"] as const;
const HEAD = "## ☀️ 아침 브리핑\n";
const BLOCK = "\n\n**버튼으로 정하기** — 도리방 버튼과 같아요\n";
/** The 도리 room on the owner's 도리톡 (also the live eval's default room). */
const DORI_ROOM = "r_dori";
const TIMEOUT_MS = 10_000;

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);
/** The hub's press buttons (`btns`): what the app looks up by label when the owner taps one (`/api/press`). */
const pressBody = (
  presses: readonly DoritalkPress[] | undefined,
): { btns: { _l: string; _c: string }[] } | undefined => {
  const btns = (presses ?? [])
    .map((p) => ({ _l: cut(p.label.trim(), LABEL_MAX), _c: p.callback }))
    .filter((p) => p._l && /^[\w:.-]{1,80}$/.test(p._c))
    .slice(0, 8);
  return btns.length ? { btns } : undefined;
};
/** The card leaves out the weather line (`[날씨] …`), the briefing text's last line; every other line stays. */
const withoutWeather = (text: string): string =>
  text
    .split("\n")
    .filter((l) => !l.startsWith("[날씨]"))
    .join("\n");
/** Text from elsewhere (a hunted issue's title) must not become a 도리톡 button: `[[` is broken with a zero-width space. */
const inert = (s: string): string => s.replace(/\[\[/g, "[\u200b[");

export const doritalkCard = (text: string, items: readonly BriefingItem[]): string => {
  const rows: string[] = [];
  let room = CARD_MAX - HEAD.length - BLOCK.length - 200; // the body keeps at least 200 characters
  for (const i of items) {
    if (!ACTIONS.every((a) => `${a} ${i.id}`.length <= LABEL_MAX)) continue;
    const row = `- ${cut(inert(i.label), ITEM_MAX)}\n${ACTIONS.map((a) => `[[버튼:${a} ${i.id}]]`).join(" ")}`;
    if (row.length + 1 > room) break;
    rows.push(row);
    room -= row.length + 1;
  }
  const buttons = rows.length ? `${BLOCK}${rows.join("\n")}` : "";
  return `${HEAD}${cut(inert(withoutWeather(text)), CARD_MAX - HEAD.length - buttons.length)}${buttons}`;
};

/**
 * The card body without the morning-briefing heading.
 * Used for immediate alerts (now) so they do not look like the morning briefing.
 * Keeps buttons, the `withoutWeather` trimming and the `[[버튼:` escaping the same way the card does;
 * only the `## ☀️ 아침 브리핑` head is left out.
 */
export const doritalkCardBody = (text: string, items: readonly BriefingItem[]): string => {
  const rows: string[] = [];
  let room = CARD_MAX - BLOCK.length - 200; // the body keeps at least 200 characters, no HEAD reserved
  for (const i of items) {
    if (!ACTIONS.every((a) => `${a} ${i.id}`.length <= LABEL_MAX)) continue;
    const row = `- ${cut(inert(i.label), ITEM_MAX)}\n${ACTIONS.map((a) => `[[버튼:${a} ${i.id}]]`).join(" ")}`;
    if (row.length + 1 > room) break;
    rows.push(row);
    room -= row.length + 1;
  }
  const buttons = rows.length ? `${BLOCK}${rows.join("\n")}` : "";
  return `${cut(inert(withoutWeather(text)), CARD_MAX - buttons.length)}${buttons}`;
};

/** Where the card goes and with what; undefined when the owner turned it off. */
export const doritalkTarget = (
  c: DoritalkBriefingConfig | undefined,
): { api: string; room?: string; bot: string } | undefined => {
  if (c === false || (typeof c === "object" && c.enabled === false)) return undefined;
  const o = typeof c === "object" ? c : {};
  return {
    api: o.api ?? process.env["DORITALK_API"] ?? SMS_API,
    bot: o.bot ?? "도리",
    ...(o.room ? { room: o.room } : {}),
  };
};

export type DoritalkDeps = {
  readonly key: () => Promise<string | undefined>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
};
export const doritalkDeps: DoritalkDeps = {
  key: () => hubKey(keychainRun),
  fetch: (u, i) => {
    if (process.env["NODE_ENV"] === "test" && u.includes("doritalk.lsh5854.workers.dev"))
      throw new Error("시험에서는 실제 도리톡(운영 hub)으로 못 보내요");
    return fetch(u, i);
  },
};

/**
 * Posts the card. Returns "off", "sent", or why it was not posted (never the door's own words); it never throws.
 * With `presses` the message carries the hub's press buttons ([승인]/[거절]): a tap comes back as `dori-skill press`.
 */
export const postDoritalk = async (
  c: DoritalkBriefingConfig | undefined,
  text: string,
  items: readonly BriefingItem[],
  deps: DoritalkDeps = doritalkDeps,
  presses?: readonly DoritalkPress[],
  card: typeof doritalkCard = doritalkCard,
  file?: DoritalkFile,
): Promise<string> => {
  const t = doritalkTarget(c);
  if (!t) return "off";
  try {
    if (!doorAllowed(t.api)) return "도리톡 대문 주소는 https 여야 해요 (http 는 localhost 시험용만)";
    const key = await deps.key();
    if (!key) return "허브 열쇠가 없어요 (키체인 doritalk-hub-key 또는 DORITALK_HUB_KEY)";
    const headers = { "x-hub": key, "content-type": "application/json" };
    // A since past every message: only the bots come back, no conversation is read.
    const s = await deps.fetch(`${t.api}/hub/state?since=${Number.MAX_SAFE_INTEGER}`, {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!s.ok) return `도리톡 대문이 ${s.status} 를 줬어요`;
    const named = (((await s.json()) as { bots?: Bot[] }).bots ?? []).filter((b) => b.name === t.bot);
    const bot = t.room
      ? named.find((b) => b.room_id === t.room)
      : (named.find((b) => b.room_id === DORI_ROOM) ?? named[0]);
    if (!bot) return `도리톡에 ${t.bot} 봇이 있는 방이 없어요`;
    const r = await deps.fetch(`${t.api}/hub/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({ member: bot.id, text: card(text, items), ...pressBody(presses), ...file }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return r.ok ? "sent" : `도리톡에 못 올렸어요 (${r.status})`;
  } catch (e) {
    return `도리톡에 못 올렸어요 (${e instanceof Error ? e.name : "오류"})`;
  }
};

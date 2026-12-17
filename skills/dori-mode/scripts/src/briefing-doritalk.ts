/**
 * The morning briefing also goes to 도리톡 (the owner's chat app), as a card in 도리's room: the same text Telegram got,
 * posted by the 도리 bot through the 도리톡 hub (the Mac bridge's hub key), and each undecided item as 도리톡 message
 * buttons (`[[버튼:라벨]]`). A pressed button comes back to the lead as the owner's message, like any 도리톡 message.
 * On unless `briefing.doritalk` is false (or `{ "enabled": false }`).
 */
import { hubKey, keychainRun, SMS_API } from "./sms.ts";

export type DoritalkBriefingConfig =
  | boolean
  | {
      readonly enabled?: boolean;
      /** The hub door; DORITALK_API or the 도리톡 worker when absent. */
      readonly api?: string;
      /** The room id to post in; the first room the bot is in when absent. */
      readonly room?: string;
      /** The bot that posts; "도리" when absent. */
      readonly bot?: string;
    };
export type BriefingItem = { readonly id: string; readonly label: string };
type Bot = { readonly id: string; readonly room_id: string; readonly name: string };

/** 도리톡 refuses a message over 4000 characters; the buttons must survive, so the text is cut first. */
const TEXT_MAX = 3_400;
/** 도리톡 draws `[[버튼:…]]` only for a label of at most 30 characters. */
const LABEL_MAX = 30;
const ACTIONS = ["승인", "보류", "버리기"] as const;

export const doritalkCard = (text: string, items: readonly BriefingItem[]): string => {
  const body = text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text;
  const rows = items
    .filter((i) => ACTIONS.every((a) => `${a} ${i.id}`.length <= LABEL_MAX))
    .map((i) => `- ${i.label}\n${ACTIONS.map((a) => `[[버튼:${a} ${i.id}]]`).join(" ")}`);
  const buttons = rows.length
    ? `\n\n**승인 기다리는 것** — 누르면 도리가 도리방 버튼처럼 처리해요\n${rows.join("\n")}`
    : "";
  return `## ☀️ 아침 브리핑\n${body}${buttons}`;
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
export const doritalkDeps: DoritalkDeps = { key: () => hubKey(keychainRun), fetch: (u, i) => fetch(u, i) };

/** Posts the card. Returns "off", "sent", or why it was not posted; it never throws. */
export const postDoritalk = async (
  c: DoritalkBriefingConfig | undefined,
  text: string,
  items: readonly BriefingItem[],
  deps: DoritalkDeps = doritalkDeps,
): Promise<string> => {
  const t = doritalkTarget(c);
  if (!t) return "off";
  try {
    if (!/^https:\/\//.test(t.api)) return "도리톡 대문 주소는 https 여야 해요";
    const key = await deps.key();
    if (!key) return "허브 열쇠가 없어요 (키체인 doritalk-hub-key 또는 DORITALK_HUB_KEY)";
    const headers = { "x-hub": key, "content-type": "application/json" };
    // A since past every message: only the bots come back, no conversation is read.
    const s = await deps.fetch(`${t.api}/hub/state?since=${Number.MAX_SAFE_INTEGER}`, { headers });
    if (!s.ok) return `도리톡 대문이 ${s.status} 를 줬어요`;
    const bots = ((await s.json()) as { bots?: Bot[] }).bots ?? [];
    const bot = bots.find((b) => b.name === t.bot && (!t.room || b.room_id === t.room));
    if (!bot) return `도리톡에 ${t.bot} 봇이 있는 방이 없어요`;
    const r = await deps.fetch(`${t.api}/hub/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({ member: bot.id, text: doritalkCard(text, items) }),
    });
    return r.ok ? "sent" : `도리톡에 못 올렸어요 (${r.status} ${(await r.text()).slice(0, 120)})`;
  } catch (e) {
    return `도리톡에 못 올렸어요 (${String(e instanceof Error ? e.message : e).slice(0, 120)})`;
  }
};

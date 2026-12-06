/**
 * 인증문자: 지브 아이폰 단축어가 도리톡 대문에 보낸 문자를 맥손이 꺼내 쓴다. 보내는 열쇠는 폰 단축어에만 있고,
 * 꺼내는 열쇠는 맥 다리와 같은 허브 열쇠(키체인 doritalk-hub-key)다. 맥은 이 모듈로 대문에 묻기만 하고 문자를 남기지 않는다.
 */
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { run } from "./run.ts";

export const SMS_API = "https://doritalk.lsh5854.workers.dev/api";
export const HUB_KEYCHAIN = "doritalk-hub-key";
export type SmsHit = { readonly t: number; readonly from: string; readonly text: string; readonly code: string | null };
export type SmsRange = { readonly since: number; readonly from?: string };

export type SmsFetch = (range: SmsRange) => Promise<SmsHit | null>;

export const hubKey = async (run: (argv: string[]) => Promise<string | undefined>): Promise<string | undefined> =>
  process.env["DORITALK_HUB_KEY"]?.trim() ||
  (await run(["security", "find-generic-password", "-s", HUB_KEYCHAIN, "-w"]))?.trim() ||
  undefined;

export const smsFetch =
  (hub: () => Promise<string | undefined>): SmsFetch =>
  async (r) => {
    const key = await hub();
    if (!key) throw new Error(`허브 열쇠가 없어요 (키체인 ${HUB_KEYCHAIN} 또는 DORITALK_HUB_KEY)`);
    const q = new URLSearchParams({ since: String(Math.floor(r.since)) });
    if (r.from) q.set("from", r.from);
    const api = process.env["DORITALK_API"] ?? SMS_API;
    const res = await fetch(`${api}/hub/sms?${q}`, {
      headers: { "x-hub": key },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`대문 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const o = (await res.json()) as { sms?: SmsHit | null };
    return o.sms ?? null;
  };

const keychainRun = async (argv: string[]): Promise<string | undefined> => {
  const r = await run(argv, { timeoutMs: 10_000 });
  return r.code === 0 ? r.out : undefined;
};

export const smsFetchOf = (keychain: (argv: string[]) => Promise<string | undefined> = keychainRun): SmsFetch =>
  smsFetch(() => hubKey(keychain));

const AGO: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

export const parseSince = (v: string | undefined, now = Date.now()): number => {
  const s = (v ?? "").trim();
  if (!s) return now - 10 * 60_000;
  const ago = /^-(\d+)([mhd])$/.exec(s);
  if (ago?.[1] && ago[2]) return now - Number(ago[1]) * AGO[ago[2]]!;
  const t = Number(s);
  if (/^\d+$/.test(s)) return t > 1e12 ? t : now - t * 60_000;
  if (!Number.isNaN(t) && /^-?\d+(\.\d+)?$/.test(s)) return t;
  const iso = Date.parse(s);
  if (Number.isNaN(iso)) throw new Error("--since 는 시각(2026-12-06T10:00:00Z), 밀리초, 분 수, 또는 -5m 로 써 주세요");
  return iso;
};

export const waitSms = async (
  fetchSms: SmsFetch,
  range: SmsRange,
  o: { readonly waitMs?: number; readonly tickMs?: number; readonly sleep?: (ms: number) => Promise<void> } = {},
): Promise<SmsHit | null> => {
  const sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  const tick = o.tickMs ?? 3_000;
  let left = o.waitMs ?? 0;
  for (;;) {
    const hit = await fetchSms(range);
    if (hit || left <= 0) return hit;
    await sleep(Math.min(tick, left));
    left -= tick;
  }
};

export const sayRoom =
  (config: DoriConfig) =>
  async (text: string): Promise<void> => {
    const bot = dorichatBot(config);
    if (bot?.cfg.chatId) await bot.tg.send({ chatId: bot.cfg.chatId }, text);
  };

export const smsLine = (s: SmsHit): string =>
  `${s.code ? `번호 ${s.code}` : "번호 없음"} · ${s.from || "보낸 이 없음"} · ${new Date(s.t).toLocaleTimeString("ko-KR")}`;

/**
 * The approval the iPhone hand (agent_iphone, ~/Desktop/아빠/devin/iphone-control) waits on before a pay, transfer,
 * delete, post, message send or settings change: the hold goes to `state/iphone/pending`, 도리방 gets the phone's
 * screen (when given) and [진행]/[버리기] (`ip:go|drop:<id>`), and the listener (cli-dorichat.ts → decideIphone)
 * writes the owner's answer to `state/iphone/decided/<id>`. The holds are kept apart from 맥손's on purpose: nothing
 * but the owner's press in 도리방 (no `mac approve`, no other command) can answer one. Only 진행 is a yes; 버리기, ten minutes without a press, 멈춰 and
 * any failure on the way are all a no, so nothing goes ahead without the owner.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, sep } from "node:path";
import type { DoriConfig } from "./config.ts";
import { isStopped, newId } from "./mac-jobs.ts";

const iphoneDir = (config: DoriConfig, ...parts: string[]): string => {
  const dir = join(config.stateDir, "iphone");
  mkdirSync(join(dir, "pending"), { recursive: true });
  mkdirSync(join(dir, "decided"), { recursive: true });
  return join(dir, ...parts);
};
export const iphonePending = (config: DoriConfig): string => iphoneDir(config, "pending");
export const iphoneDecided = (config: DoriConfig): string => iphoneDir(config, "decided");

export const iphoneCallback = (go: boolean, id: string): string => `ip:${go ? "go" : "drop"}:${id}`;
export const parseIphonePress = (data: string | undefined): { go: boolean; id: string } | undefined => {
  const m = /^ip:(go|drop):([A-Za-z0-9-]+)$/.exec(data ?? "");
  return m?.[1] && m[2] ? { go: m[1] === "go", id: m[2] } : undefined;
};

export type IphoneAsk = { readonly kind: string; readonly target: string; readonly shot?: string };
export type ApproveDeps = {
  /** One 도리방 message (with buttons when given); its message id. */
  readonly say: (text: string, markup?: unknown) => Promise<number>;
  readonly photo: (bytes: Uint8Array<ArrayBuffer>, filename: string, caption: string) => Promise<void>;
  readonly clear: (messageId: number) => Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly waitMs?: number;
  readonly tickMs?: number;
  /** Set when the waiting process is told to stop (SIGTERM): the hold is withdrawn, a no. */
  readonly aborted?: () => boolean;
};

/** Only a photo in a temp folder is deleted after sending: a path anywhere else is not ours to remove. */
export const inTemp = (path: string): boolean => {
  try {
    const real = realpathSync(path);
    return [tmpdir(), "/tmp"].some((d) => real.startsWith(`${realpathSync(d)}${sep}`));
  } catch {
    return false;
  }
};

/** The phone's screen, read once and removed at once (a temp file), so it never outlives the question. */
const takeShot = (path: string | undefined): Uint8Array<ArrayBuffer> | undefined => {
  if (!path) return undefined;
  try {
    return new Uint8Array(readFileSync(path));
  } catch {
    return undefined;
  } finally {
    if (inTemp(path)) rmSync(path, { force: true });
  }
};

export const iphoneText = (id: string, a: IphoneAsk, minutes: number): string =>
  [
    `📱 아이폰 승인 필요 (${id})`,
    `종류: ${a.kind}`,
    `할 것: ${a.target}`,
    `[진행]을 누르면 아이폰 손이 그대로 해요. ${minutes}분 안에 안 누르면 거절돼요.`,
  ].join("\n");

const take = (path: string): string => {
  const v = readFileSync(path, "utf8").trim();
  rmSync(path, { force: true });
  return v;
};

/**
 * The hold is taken back; a press that claimed it first (the listener removes the hold before writing the answer)
 * still counts, so its answer is waited for a moment.
 */
const withdraw = async (pending: string, decided: string, sleep: (ms: number) => Promise<void>) => {
  try {
    rmSync(pending);
    return undefined;
  } catch {
    for (let i = 0; i < 10; i++) {
      if (existsSync(decided)) return take(decided);
      await sleep(500);
    }
    return undefined;
  }
};

/** How long a hold stays good: the ten-minute wait and a minute's slack; anything older belongs to a dead waiter. */
const HOLD_MS = 660_000;
const old = (path: string, now: number): boolean => now - statSync(path).mtimeMs > HOLD_MS;

/**
 * The owner's press in 도리방: the hold is claimed (removed) and the answer written for the waiter. A hold older than
 * its life belongs to a waiter that was killed: it is removed and the press is not a yes ("stale").
 */
export const decideIphone = (
  config: DoriConfig,
  id: string,
  go: boolean,
  now = Date.now(),
): "decided" | "stale" | undefined => {
  const path = iphoneDir(config, "pending", `${id}.json`);
  if (!existsSync(path)) return undefined;
  const stale = old(path, now);
  rmSync(path);
  if (stale) return "stale";
  writeFileSync(iphoneDir(config, "decided", id), go ? "go" : "drop");
  return "decided";
};

/** Leftovers of dead waiters (holds and answers older than a hold's life) go before a new hold is made. */
export const pruneIphone = (config: DoriConfig, now = Date.now()): void => {
  for (const dir of [iphonePending(config), iphoneDecided(config)])
    for (const f of readdirSync(dir)) if (old(join(dir, f), now)) rmSync(join(dir, f), { force: true });
};

/** Asks 도리방 and waits; true only when the owner pressed 진행. */
export const askIphone = async (config: DoriConfig, a: IphoneAsk, d: ApproveDeps): Promise<boolean> => {
  const shot = takeShot(a.shot);
  if (isStopped(config)) {
    console.log("IPHONE_APPROVE_STOPPED");
    return false;
  }
  const sleep = d.sleep ?? ((ms: number) => Bun.sleep(ms));
  const waitMs = d.waitMs ?? 600_000;
  const tickMs = d.tickMs ?? 2_000;
  pruneIphone(config);
  const id = newId();
  const pending = iphoneDir(config, "pending", `${id}.json`);
  const decided = iphoneDir(config, "decided", id);
  writeFileSync(pending, JSON.stringify({ id, iphone: { kind: a.kind, target: a.target } }));
  let messageId: number | undefined;
  let why = "시간이 지나서";
  try {
    if (shot)
      await d
        .photo(shot, `iphone${extname(a.shot ?? "") || ".png"}`, `📱 지금 아이폰 화면 (${id})`)
        .catch((e: unknown) => console.log(`IPHONE_APPROVE_PHOTO_ERROR ${String(e).slice(0, 160)}`));
    messageId = await d.say(iphoneText(id, a, Math.round(waitMs / 60_000)), {
      inline_keyboard: [
        [
          { text: "진행", callback_data: iphoneCallback(true, id) },
          { text: "버리기", callback_data: iphoneCallback(false, id) },
        ],
      ],
    });
    console.log(`IPHONE_APPROVE_HELD ${id}`);
    for (let left = waitMs; left > 0; left -= tickMs) {
      await sleep(tickMs);
      if (isStopped(config) || d.aborted?.()) {
        why = isStopped(config) ? '"멈춰"라서' : "아이폰 손이 기다림을 그만둬서";
        break;
      }
      if (existsSync(decided)) return take(decided) === "go";
    }
  } catch (e) {
    why = "보내다 오류가 나서";
    console.log(`IPHONE_APPROVE_ERROR ${String(e).slice(0, 200)}`);
  }
  const late = await withdraw(pending, decided, sleep);
  // A press that won the race still counts, unless the hand stopped listening or 멈춰 is on.
  if (late && !d.aborted?.() && !isStopped(config)) return late === "go";
  if (late) console.log(`IPHONE_APPROVE_LATE ${id} ${late} ignored`);
  if (messageId !== undefined) {
    await d.clear(messageId).catch(() => undefined);
    await d.say(`${id}: ${why} 거절했어요. 아이폰 손은 하지 않아요`).catch(() => undefined);
  }
  return false;
};

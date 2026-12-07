/**
 * The approval the iPhone hand (agent_iphone, ~/Desktop/아빠/devin/iphone-control) waits on before a pay, transfer,
 * delete, post, message send or settings change: the hold is written where 맥손's are (`state/mac/pending`), 도리방
 * gets the phone's screen (when given) and [진행]/[버리기], and the listener (cli-dorichat.ts → decidePending) writes
 * the owner's answer to `state/mac/decided/<id>`. Only 진행 is a yes; 버리기, ten minutes without a press, 멈춰 and
 * any failure on the way are all a no, so nothing goes ahead without the owner.
 */
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, sep } from "node:path";
import type { DoriConfig } from "./config.ts";
import { macCallback } from "./mac.ts";
import { isStopped, macDir, newId } from "./mac-jobs.ts";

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
  const id = newId();
  const pending = macDir(config, "pending", `${id}.json`);
  const decided = macDir(config, "decided", id);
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
          { text: "진행", callback_data: macCallback("go", id) },
          { text: "버리기", callback_data: macCallback("drop", id) },
        ],
      ],
    });
    console.log(`IPHONE_APPROVE_HELD ${id}`);
    for (let left = waitMs; left > 0; left -= tickMs) {
      await sleep(tickMs);
      if (existsSync(decided)) return take(decided) === "go";
      if (isStopped(config) || d.aborted?.()) {
        why = isStopped(config) ? '"멈춰"라서' : "아이폰 손이 기다림을 그만둬서";
        break;
      }
    }
  } catch (e) {
    why = "보내다 오류가 나서";
    console.log(`IPHONE_APPROVE_ERROR ${String(e).slice(0, 200)}`);
  }
  const late = await withdraw(pending, decided, sleep);
  if (late) return late === "go";
  if (messageId !== undefined) {
    await d.clear(messageId).catch(() => undefined);
    await d.say(`${id}: ${why} 거절했어요. 아이폰 손은 하지 않아요`).catch(() => undefined);
  }
  return false;
};

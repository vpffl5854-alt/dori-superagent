/**
 * A bare 🔐 request with no sheet (지브 2026-12-10), for a command that wants the password itself (`sudo shutdown`).
 * Same page and checks as a sheet's 🔐 (mac-password.ts); the caller pipes the password straight into the command and
 * drops it. undefined on timeout or 멈춰. The clock is a parameter so a test can run the full wait without waiting.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { DoriConfig } from "./config.ts";
import { isStopped, macConfig } from "./mac-jobs.ts";
import { inbox, openSealed } from "./mac-password-sealed.ts";
import { request, type Tell, tellDorichat } from "./mac-password.ts";

export type Clock = { readonly now: () => number; readonly sleep: (ms: number) => Promise<unknown> };
const realClock: Clock = { now: Date.now, sleep: Bun.sleep };
const POLL_MS = 2_000;

export const askPassword = async (
  config: DoriConfig,
  why: string,
  say: Tell = tellDorichat(config),
  ms = macConfig(config).powerPasswordWaitMs ?? 180_000,
  clock: Clock = realClock,
): Promise<string | undefined> => {
  const { id, n, button } = await request(config);
  console.log(`MAC_PASSWORD_ASK ${id}`);
  await say(
    `🔐 ${why}\n아래 [🔐 맥 암호 넣기]를 눌러 맥 암호를 넣어 주세요. 채팅에는 안 남아요(${Math.max(1, Math.round(ms / 60_000))}분 기다려요).`,
    button,
  );
  for (const until = clock.now() + ms; clock.now() < until && !isStopped(config); ) {
    await clock.sleep(POLL_MS);
    const f = inbox(config, id);
    if (!existsSync(f)) continue;
    const sealed = readFileSync(f, "utf8");
    rmSync(f, { force: true });
    const got = await openSealed(config, sealed).catch(() => ({}) as { id?: string; n?: string; pw?: string });
    if (got.id === id && got.n === n && typeof got.pw === "string" && got.pw.length > 0) {
      await say("암호를 받았어요", { remove_keyboard: true });
      return got.pw;
    }
    console.log("MAC_PASSWORD_REFUSED not this request");
  }
  await say(isStopped(config) ? "멈춰서 그만뒀어요" : "암호가 안 와서 그만뒀어요", { remove_keyboard: true });
  return undefined;
};

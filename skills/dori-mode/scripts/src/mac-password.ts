/**
 * The Mac password, given by the owner from 도리방 (지브 2026-12-02). When a task meets the password sheet, 도리방 gets
 * a 🔐 button that opens a small page inside Telegram. The page seals the password with this Mac's public key
 * (RSA-OAEP, the private key never leaves the Mac) and hands the sealed text back to the bot; the chat shows nothing.
 * 맥손 opens it once, checks it answers this very request, hands it to a small helper that types it into the sheet's
 * password field only (keys posted to the sheet's process, not to whatever is in front; the engine is refused while
 * secure input is on) and forgets it.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readSecretValue, writeSecretOnce } from "../../../../src/vault.ts";
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { isPasswordApp, sheetPassword, type Win } from "./mac.ts";
import type { Engine } from "./mac-engine.ts";
import { hidIdleMs, isStopped, macConfig, macDir, newId } from "./mac-jobs.ts";
import { passwordChoices, sheetAsks, sheetMark } from "./mac-password-choices.ts";

export { passwordChoices, sheetAsks } from "./mac-password-choices.ts";

const PAGE = "https://doritalk.lsh5854.workers.dev/pw";
const RSA = { name: "RSA-OAEP", hash: "SHA-256" } as const;
const b64u = (b: ArrayBuffer | Uint8Array): string => Buffer.from(b as ArrayBuffer).toString("base64url");

const KEY_NAME = "mac-password.key";
const keyFile = (config: DoriConfig): string => join(dirname(config.stateDir), "secrets", KEY_NAME);
/** The Mac's key pair: keychain `dori-mac-password.key` first, else the 0600 file. */
const readKey = (config: DoriConfig): string => {
  const value = readSecretValue(dirname(keyFile(config)), KEY_NAME);
  if (!value) throw new Error(`no Mac password key (keychain dori-${KEY_NAME}, or ${keyFile(config)})`);
  return value;
};

/** The Mac's key pair, made once: the private half in a 0600 file next to the other secrets, the public half returned. */
export const publicKey = async (config: DoriConfig): Promise<string> => {
  const f = keyFile(config);
  if (!readSecretValue(dirname(f), KEY_NAME)) {
    const k = await crypto.subtle.generateKey(
      { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["encrypt", "decrypt"],
    );
    const pair = {
      priv: b64u(await crypto.subtle.exportKey("pkcs8", k.privateKey)),
      pub: b64u(await crypto.subtle.exportKey("spki", k.publicKey)),
    };
    writeSecretOnce(f, JSON.stringify(pair));
  }
  return (JSON.parse(readKey(config)) as { pub: string }).pub;
};

export const openSealed = async (
  config: DoriConfig,
  sealed: string,
): Promise<{ id?: string; n?: string; pw?: string }> => {
  const { priv } = JSON.parse(readKey(config)) as { priv: string };
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(priv, "base64url"), RSA, false, ["decrypt"]);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(RSA, key, Buffer.from(sealed, "base64"))));
};

/** What the page sends back through Telegram: the request id in the clear, the rest sealed. */
export const parseSealed = (data: string | undefined): { id: string; c: string } | undefined => {
  try {
    const d = JSON.parse(data ?? "") as { id?: unknown; c?: unknown };
    return typeof d.id === "string" && /^[a-z0-9]{6,20}$/.test(d.id) && typeof d.c === "string" && d.c.length < 2000
      ? { id: d.id, c: d.c }
      : undefined;
  } catch {
    return undefined;
  }
};
const inbox = (config: DoriConfig, id: string): string => {
  mkdirSync(macDir(config, "password"), { recursive: true, mode: 0o700 });
  return macDir(config, "password", id);
};
/** 도리방's listener drops the sealed text here for the task that asked (only the owner's message counts). */
export const keepSealed = (config: DoriConfig, s: { id: string; c: string }): void =>
  writeFileSync(inbox(config, s.id), s.c, { mode: 0o600 });

export const pageUrl = (base: string, id: string, n: string, pub: string): string => `${base}#id=${id}&n=${n}&k=${pub}`;

// The typing helper (helpers/mac-pw-type.swift), built once with swiftc: it reads the password on stdin and posts the
// keys to the SecurityAgent process alone, and only while that sheet's focused field is a secure (password) field.
const HELPER_SRC = join(import.meta.dir, "..", "helpers", "mac-pw-type.swift");
export const helperPath = (config: DoriConfig): string => join(dirname(config.stateDir), "bin", "mac-pw-type");
const helper = async (config: DoriConfig): Promise<string> => {
  const bin = helperPath(config);
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(HELPER_SRC).mtimeMs) {
    mkdirSync(dirname(bin), { recursive: true });
    const p = Bun.spawn(["swiftc", "-O", HELPER_SRC, "-o", bin], { stdout: "ignore", stderr: "pipe" });
    if ((await p.exited) !== 0)
      throw new Error(`mac-pw-type build: ${(await new Response(p.stderr).text()).slice(0, 160)}`);
  }
  return bin;
};
/** 0 typed, 2 the sheet's focused field is not the password field (nothing typed), else could not type. */
const typeInto = async (config: DoriConfig, pw: string, args: string[] = []): Promise<number> => {
  // The helper refuses to move focus while the owner is using the Mac; its clock is the same IOHIDSystem one 주인 is.
  const idle = ["--idle-ms", String(hidIdleMs())];
  const p = Bun.spawn([await helper(config), ...idle, ...args], {
    stdin: new Blob([pw]),
    stdout: "ignore",
    stderr: "pipe",
  });
  const code = await p.exited;
  if (code !== 0)
    console.log(`MAC_PASSWORD_NOT_TYPED ${code} ${(await new Response(p.stderr).text()).trim().slice(0, 80)}`);
  return code;
};

const snapshotText = async (engine: Engine, id: string): Promise<string> =>
  (
    (await engine.call("ax.snapshot", { target: id, opts: { all: true, maxNodes: 300 } })).result as
      | { text?: string }
      | undefined
  )?.text ?? "";
/**
 * The sheet still up: that password-app window (`sheet`, the one 맥손 saw), else any password-app window, or (inWindow)
 * the password sheet on that app window. With two SecurityAgent windows up, the one being answered is the one watched.
 */
const sheetUp = async (engine: Engine, inWindow?: string, sheet?: string): Promise<Win | undefined> => {
  const wins = ((await engine.call("windows")).result as Win[] | undefined) ?? [];
  if (!inWindow) return wins.find((w) => isPasswordApp(w.app) && (!sheet || w.id === sheet));
  const w = wins.find((x) => x.id === inWindow);
  return w && sheetPassword(await snapshotText(engine, w.id)) ? w : undefined;
};
type Tell = (text: string, markup?: unknown) => Promise<void>;

const tellDorichat =
  (config: DoriConfig): Tell =>
  async (text, reply_markup) => {
    const bot = dorichatBot(config);
    if (bot?.cfg.chatId)
      await bot.tg.call("sendMessage", { chat_id: bot.cfg.chatId, text, ...(reply_markup ? { reply_markup } : {}) });
  };

/** The task waits here while the sheet is up; true once it is gone (the password went in, or the owner typed it). */
export const waitPassword = async (
  config: DoriConfig,
  engine: Engine,
  app: string,
  opts: {
    readonly say?: Tell;
    readonly inWindow?: string | undefined;
    readonly sheet?: string;
    readonly job?: boolean;
  } = {},
): Promise<boolean> => {
  const { say = tellDorichat(config), inWindow, sheet, job = true } = opts;
  // Outside a task (a sheet 맥손 found on its own) there is nothing to go on with or to stop.
  const goOn = job ? " 맥손이 이어서 할게요" : "";
  const stop = job ? " 맥손이 멈췄어요" : "";
  const target = inWindow ? ["--app", app] : [];
  const c = macConfig(config);
  const ms = c.passwordWaitMs ?? 60_000;
  const mins = Math.max(1, Math.round(ms / 60_000));
  const id = newId()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const pub = await publicKey(config);
  const choicesOf = (snap: string) =>
    inWindow ? { choices: [{ label: "🔐 암호 넣고 확인" }] } : passwordChoices(snap);
  const sig = (snap: string) =>
    choicesOf(snap)
      .choices.map((ch) => `${ch.label}=${ch.press ?? "OK"}`)
      .join("|");
  let offered: { label: string; press?: string; n: string }[] = [];
  let shown = "";
  let labels = "";
  let button: unknown;
  let mark: string[] = []; // `--window-text`: the helper acts on this very sheet window only
  // Each button seals its own nonce, so which button the owner pressed comes back sealed with the password. The buttons
  // are made from what the sheet shows now; when the sheet changes (항상 허용 only appears after a first unlock, another
  // item asks), they are made again and an answer to the old ones is refused.
  const offer = async (snap: string, lead: string) => {
    const { choices, note } = choicesOf(snap);
    const asks = inWindow ? (sheetPassword(snap) ?? "") : sheetAsks(snap);
    shown = sig(snap);
    mark = inWindow ? [] : ["--window-text", sheetMark(snap)];
    offered = choices.map((ch) => ({ ...ch, n: b64u(crypto.getRandomValues(new Uint8Array(12))) }));
    button = {
      keyboard: offered.map((ch) => [
        { text: ch.label, web_app: { url: pageUrl(c.passwordPage ?? PAGE, id, ch.n, pub) } },
      ]),
      resize_keyboard: true,
      one_time_keyboard: true,
    };
    labels = offered.map((ch) => `[${ch.label}]`).join(" 또는 ");
    console.log(`MAC_PASSWORD_WAIT ${app} ${id} ${offered.map((ch) => ch.press ?? "OK").join("|")}`);
    await say(
      `${lead}${asks ? `\n창 내용: ${asks}` : ""}${note ? `\n${note}` : ""}\n맞는 일이면 아래 ${labels}를 눌러 암호를 넣어 주세요. 채팅에는 안 남고 맥만 열 수 있게 잠가서 보내요(${mins}분 기다려요).`,
      button,
    );
  };
  const first = await sheetUp(engine, inWindow, sheet);
  await offer(first ? await snapshotText(engine, first.id) : "", "🔐 맥 암호 창이 떴어요.");
  const done = async (text: string) => await say(text, { remove_keyboard: true });
  for (const until = Date.now() + ms; Date.now() < until && !isStopped(config); ) {
    await Bun.sleep(c.passwordPollMs ?? 2_000);
    const w = await sheetUp(engine, inWindow, sheet);
    if (!w) {
      await done(`맥 암호 창이 닫혔어요.${goOn}`);
      return true;
    }
    const f = inbox(config, id);
    if (!existsSync(f)) continue;
    const sealed = readFileSync(f, "utf8");
    rmSync(f, { force: true });
    const got = await openSealed(config, sealed).catch(() => ({}) as { id?: string; n?: string; pw?: string });
    const ch = offered.find((x) => x.n === got.n);
    if (got.id !== id || !ch || !got.pw) {
      console.log("MAC_PASSWORD_REFUSED not this request");
      continue;
    }
    // The sheet is read again right before typing: the button the owner chose must still be what it shows.
    const now = await snapshotText(engine, w.id);
    if (sig(now) !== shown) {
      console.log("MAC_PASSWORD_REOFFER sheet changed");
      await offer(now, "🔐 맥 암호 창 내용이 바뀌어서 넣지 않았어요. 다시 골라 주세요.");
      continue;
    }
    const code = await typeInto(config, got.pw, [...target, ...mark, ...(ch.press ? ["--press", ch.press] : [])]);
    if (code === 2) {
      await offer(
        await snapshotText(engine, w.id),
        "암호 칸이 선택돼 있지 않거나, 누를 버튼이 없거나, 맥을 지금 쓰고 계셔서(1분 안에 만짐) 넣지 않았어요. 다시 눌러 주세요.",
      );
      continue;
    }
    if (code !== 0) {
      await done(`암호를 넣지 못했어요.${stop}`);
      return false;
    }
    await Bun.sleep(2_500);
    if (!(await sheetUp(engine, inWindow, sheet))) {
      console.log(`MAC_PASSWORD_TYPED ok ${ch.press ?? "OK"}`);
      await done(`암호를 넣고 ${ch.press ? `"${ch.press}"을(를) 눌렀어요` : "확인했어요"}.${goOn}`);
      return true;
    }
    console.log("MAC_PASSWORD_TYPED still-open");
    await say(`암호가 틀린 것 같아요. ${labels}를 다시 눌러 주세요`, button);
  }
  // Time is up (지브 2026-12-03): Escape closes the sheet as 허용 안 함, so nothing waits on a password nobody gave.
  if (!isStopped(config)) await typeInto(config, "", ["--cancel", ...target, ...mark]).catch(() => 3);
  await Bun.sleep(1_500);
  const left = await sheetUp(engine, inWindow, sheet);
  console.log(`MAC_PASSWORD_TIMEOUT ${left ? "still-open" : "closed"}`);
  await done(
    left
      ? `${mins}분 안에 암호가 안 와서 그만 기다려요.${stop} 맥 암호 창은 닫지 못해 그대로 있어요`
      : `${mins}분 안에 암호가 안 와서 맥 암호 창을 닫았어요(허용 안 함).${stop}`,
  );
  return false;
};

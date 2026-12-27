/**
 * dori notify --level now|later --text T [--source S]: every 슈퍼도리 alert in one place. `now` is something the owner
 * must see at once (a new repeating fault, a bounty to race for) and goes to 키키 straight away; `later` is worth
 * knowing but can wait (an SNS selector that broke and healed) and waits in a queue for the next morning briefing.
 * `--file F` (now only) sends F to 키키 with the text as its caption, e.g. a PDF Devin made; a file 키키 does not take
 * (over about 6 MB) goes to 도리방 on Telegram as a document instead.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Command, die } from "./cli-context.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import type { DoriConfig } from "./config.ts";
import { postDoritalkAlert, postDoritalkFile } from "./doritalk-notify.ts";

export type Queued = { readonly at: string; readonly source: string; readonly text: string };

const queuePath = (config: DoriConfig): string => join(config.stateDir, "notify-queue.jsonl");

/** What waits for the briefing; a line that is not JSON is skipped. */
export const readQueue = (config: DoriConfig): Queued[] =>
  existsSync(queuePath(config))
    ? readFileSync(queuePath(config), "utf8")
        .split("\n")
        .flatMap((l) => {
          try {
            return l.trim() ? [JSON.parse(l) as Queued] : [];
          } catch {
            return [];
          }
        })
    : [];

/** Empties the queue once the briefing that carried it went out. */
export const clearQueue = (config: DoriConfig): void => {
  if (existsSync(queuePath(config))) writeFileSync(queuePath(config), "");
};

const notify: Command = async ({ opt, config }) => {
  const level = opt("level") ?? "later";
  if (level !== "now" && level !== "later") die("--level is now or later");
  const text = opt("text") ?? die("notify needs --text");
  const source = opt("source") ?? "도리";
  const file = opt("file");
  if (file && level !== "now") die("--file goes with --level now");
  if (file && !existsSync(file)) die(`no file ${file}`);
  if (level === "later") {
    appendFileSync(queuePath(config), `${JSON.stringify({ at: new Date().toISOString(), source, text })}\n`);
    return console.log("NOTIFY_QUEUED");
  }
  if (file) {
    const sent = await postDoritalkFile(config, `[${source}] ${text}`, file);
    if (sent === "sent") return console.log("NOTIFY_DORITALK_SENT");
    console.log(`NOTIFY_DORITALK_FAILED ${sent}`);
    // Too big for 키키 or refused: 도리방 on Telegram still takes it whole.
    const bot = dorichatBot(config);
    const chatId = bot?.cfg.chatId ?? die("no 도리방 bot (dorichat.tokenFile / chatId)");
    await bot?.tg.sendDocument({ chatId }, new Uint8Array(readFileSync(file)), basename(file), `[${source}] ${text}`);
    return console.log("NOTIFY_SENT");
  }
  const r = await postDoritalkAlert(config, `[${source}] ${text}`);
  console.log(r === "sent" ? "NOTIFY_DORITALK_SENT" : `NOTIFY_DORITALK_FAILED ${r}`);
};

export const notifyCommands: Readonly<Record<string, Command>> = { notify };

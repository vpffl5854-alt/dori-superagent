import { expect, test } from "bun:test";

import { Telegram } from "../src/messenger/telegram.ts";
import {
  fileTgInboundStore,
  type TgInbound,
  type TgInboundOptions,
  telegramInboundLoop,
} from "../src/messenger/telegram-inbound.ts";

import { CHAT, OWNER, recorder, TOPIC } from "./telegram-fixtures.ts";

type Update = {
  readonly update_id: number;
  readonly message?: Record<string, unknown>;
  readonly edited_message?: Record<string, unknown>;
};

const from = { id: OWNER, is_bot: false, username: "지브" };
const chat = { id: CHAT, type: "supergroup" };

const message = (updateId: number, messageId: number, text: string): Update => ({
  update_id: updateId,
  message: { message_id: messageId, from, chat, is_topic_message: true, message_thread_id: TOPIC, text },
});

const edited = (updateId: number, messageId: number, text: string): Update => ({
  update_id: updateId,
  edited_message: { message_id: messageId, from, chat, is_topic_message: true, message_thread_id: TOPIC, text },
});

const ORIGINAL_TEXT = "빌드 다시 돌려봐";
const EDITED_TEXT = "빌드 다시 돌려봐 — node 22 말고 20 으로";
const BATCH: readonly Update[] = [message(721, 320, ORIGINAL_TEXT), edited(722, 320, EDITED_TEXT)];

const OPTIONS: TgInboundOptions = { ownerId: OWNER, groupChatId: CHAT, topicId: TOPIC };

const clock = { now: () => Date.now(), sleep: async (ms: number) => void (await Bun.sleep(Math.min(ms, 5))) };

/**
 * A message followed by its edit in one `getUpdates` response reaches the receiver's `emit` as the message, then the
 * edit, both typed: `cli-telegram.ts` prints `emit`'s argument and hands over only what is typed `message`. A version
 * that typed the edit as a message, or dropped the type, hands the edit over too, and the pane is asked about one
 * thought twice - the words of the hand-over are what tell the two apart, since its format never carries the text.
 */
const chainOf = (received: readonly TgInbound[]) => {
  const handed: string[] = [];
  const printed: string[] = [];
  let chain: Promise<void> = Promise.resolve();
  for (const i of received) {
    printed.push(`INBOUND ${i.kind === "edit" ? "edit:" : ""}${i.updateId}`);
    if (i.kind !== "message") continue;
    chain = chain.then(async () => {
      handed.push(i.text ?? "");
      await Bun.sleep(2);
    });
  }
  return { handed, printed, chain };
};

const polled = async (): Promise<TgInbound[]> => {
  const kept: TgInbound[] = [];
  const store = fileTgInboundStore(`/tmp/telegram-edit-kind-${process.pid}-${Date.now()}.offset`);
  const tg = new Telegram(recorder(BATCH).http, clock, "t");
  await telegramInboundLoop(tg, store, OPTIONS, 0, (i) => {
    kept.push(i);
  });
  return kept;
};

test("a message and its edit in one batch hand the message over once and the edit never", async () => {
  const kept = await polled();
  expect(kept.map((i) => i.kind)).toEqual(["message", "edit"]);

  const run = chainOf(kept);
  await run.chain;

  expect(run.handed.filter((t) => t.includes(ORIGINAL_TEXT))).toHaveLength(1);
  expect(run.handed.filter((t) => t.includes(EDITED_TEXT))).toEqual([]);
  expect(run.printed.filter((l) => l.startsWith("INBOUND edit:"))).toHaveLength(1);
});

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/cli-dorichat.ts";
import type { DoriConfig } from "../src/config.ts";
import type { DorichatConfig } from "../src/dorichat-bot.ts";
import type { Telegram } from "../src/messenger/telegram.ts";

const homes: string[] = [];
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Call = { method: string; params: Record<string, unknown> };

const recordingTelegram = (failMarkup?: string) => {
  const calls: Call[] = [];
  const tg = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      if (method === "editMessageReplyMarkup" && failMarkup) throw new Error(failMarkup);
      return undefined;
    },
    async send(_t: unknown, text: string) {
      calls.push({ method: "send", params: { text } });
      return 1;
    },
    async editMarkup(t: { chatId: number }, messageId: number, markup: unknown) {
      return tg.call("editMessageReplyMarkup", { chat_id: t.chatId, message_id: messageId, reply_markup: markup });
    },
    async clearMarkup(t: { chatId: number }, messageId: number) {
      try {
        await tg.editMarkup(t, messageId, { inline_keyboard: [] });
      } catch {
        calls.push({ method: "markup-error", params: { message_id: messageId } });
      }
    },
  };
  const sent = () => calls.filter((c) => c.method === "send");
  return { tg: tg as unknown as Telegram, calls, sent };
};

const world = () => {
  const home = mkdtempSync(join(tmpdir(), "dorichat-test-"));
  homes.push(home);
  const stateDir = join(home, "state");
  const fixDir = join(stateDir, "fixer");
  mkdirSync(fixDir, { recursive: true });
  const config = {
    stateDir,
    incidents: { harness: ["true"] },
    fixer: { dir: fixDir, home, live: join(home, "live"), repo: "vpffl5854-alt/dori-superagent" },
  } as unknown as DoriConfig;
  return { home, stateDir, fixDir, config };
};

const cfg = { ownerId: 1, chatId: 1 } as unknown as DorichatConfig;

const fixPress = (key: string, messageId = 55) => ({
  update_id: 1,
  callback_query: {
    id: "cb1",
    from: { id: 1 },
    data: `fx:drop:${key}`,
    message: { chat: { id: 1 }, message_id: messageId, reply_markup: { inline_keyboard: [] } },
  },
});

test("a second press on an already decided fix still answers the owner, even when the buttons cannot be edited", async () => {
  const { config } = world();
  const { tg, sent } = recordingTelegram("telegram editMessageReplyMarkup: Bad Request: message to edit not found");
  const thrown = await handle(config, tg, cfg, fixPress("fix-self-20261204")).catch((e: unknown) => e);
  expect(thrown).toBeUndefined();
  expect(sent()).toHaveLength(1);
  expect(String(sent()[0]?.params["text"])).toContain("fix-self-20261204");
});

test("the buttons are cleared with an empty row list", async () => {
  const { config } = world();
  const { tg, calls } = recordingTelegram();
  await handle(config, tg, cfg, fixPress("fix-self-20261204"));
  const markup = calls.filter((c) => c.method === "editMessageReplyMarkup");
  expect(markup).toHaveLength(1);
  expect(markup[0]?.params).toEqual({ chat_id: 1, message_id: 55, reply_markup: { inline_keyboard: [] } });
});

test("a button edit Telegram refuses is logged, not thrown at the listener", async () => {
  const { config } = world();
  const { tg, calls, sent } = recordingTelegram(
    "telegram editMessageReplyMarkup: Bad Request: message to edit not found",
  );
  const thrown = await handle(config, tg, cfg, fixPress("fix-self-20261204")).catch((e: unknown) => e);
  expect(thrown).toBeUndefined();
  expect(calls.some((c) => c.method === "markup-error")).toBe(true);
  expect(sent()).toHaveLength(1);
});

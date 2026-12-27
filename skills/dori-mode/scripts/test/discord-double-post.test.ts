/**
 * 2026-12-27: the pane was writing the answer to the owner's link when a bot's reaction notice arrived. The bot path and
 * the person path both read that one answer and the room got it twice, as replies to two different posts.
 */
import { expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { startDiscordReplies } from "../src/messenger/discord-answers.ts";
import { Discord } from "../src/messenger/discord.ts";
import type { Inbound } from "../src/messenger/discord-gateway.ts";
import type { Http, HttpRequest } from "../src/messenger/http.ts";
import type { ChosenRuntimes } from "../src/run.ts";
import { assistant, config, withState } from "./channel-fakes.ts";

const until = async (done: () => boolean): Promise<void> => {
  const deadline = Date.now() + 4_000;
  while (!done() && Date.now() < deadline) await Bun.sleep(5);
};
/** An idle pane's hand-off is confirmed 700 ms later, when its status is read again. */
const HANDED_OVER = 800;

const bot = (messageId: string, text: string): Inbound =>
  ({ channel: "c1", messageId, author: "instinct", authorIsBot: true, text }) as unknown as Inbound;

const room = async (
  run: (r: {
    replies: ReturnType<typeof startDiscordReplies>;
    log: string;
    pane: { status: string };
    handed: string[];
    posts: () => { content: string; to: string | undefined }[];
  }) => Promise<void>,
) =>
  await withState(async (stateDir) => {
    const log = join(stateDir, "lead.jsonl");
    writeFileSync(log, "");
    const seen: HttpRequest[] = [];
    const http: Http = async (req) => {
      seen.push(req);
      return { status: 200, headers: {}, body: JSON.stringify({ id: "99" }) };
    };
    const pane = { status: "idle" };
    const handed: string[] = [];
    const rts = {
      for: () => ({
        list: async () => [{ ref: { runtime: "hc", id: "t1t" }, status: pane.status }],
        deliver: async (_ref: unknown, text: string) => {
          handed.push(text);
          pane.status = "working";
          return { kind: "delivered" };
        },
        read: async () => "",
      }),
    } as unknown as ChosenRuntimes;
    const replies = startDiscordReplies(
      new Discord(http, { now: () => 0, sleep: async () => {} }, "t"),
      stateDir,
      { ...config(stateDir), leadPane: "hc:t1t", discordSelfId: "dori-id" },
      async () => log,
      rts,
      5,
    );
    const posts = () =>
      seen
        .filter((req) => req.method === "POST" && req.url.endsWith("/messages"))
        .map((req) => JSON.parse(String(req.body)) as { content: string; message_reference?: { message_id: string } })
        .map((b) => ({ content: b.content, to: b.message_reference?.message_id }));
    try {
      await run({ replies, log, pane, handed, posts });
    } finally {
      replies.stop();
    }
  });

test("a reaction notice is not handed to the pane", () =>
  room(async ({ replies, handed }) => {
    expect(await replies.enqueueBot(bot("20", "👆 Instinct reacted: Reacted 🔍"))).toBe(false);
    expect(await replies.enqueueBot(bot("21", "👆 Instinct reacted: Laughed at “ㅋㅋ”"))).toBe(false);
    expect(handed).toHaveLength(0);
  }));

test("a bot post during a person's turn waits, so that turn's answer is posted once", () =>
  room(async ({ replies, log, pane, handed, posts }) => {
    await replies.enqueue({ channel: "c1", messageId: "10", sessionPath: log });
    const botDone = replies.enqueueBot(bot("20", "💬 저도 확인해 볼게요"));
    await Bun.sleep(60);
    expect(handed).toHaveLength(1);
    appendFileSync(log, assistant("지브 글에 대한 답"));
    await Bun.sleep(60);
    pane.status = "idle";
    await until(() => handed.length === 2);
    expect(handed).toHaveLength(2);
    await Bun.sleep(HANDED_OVER);
    appendFileSync(log, assistant("(대기 중)"));
    pane.status = "idle";
    await botDone;
    expect(posts()).toEqual([{ content: "지브 글에 대한 답", to: "10" }]);
  }));

test("a bot answer is posted only once the turn is over, not from its first line", () =>
  room(async ({ replies, log, pane, posts }) => {
    const botDone = replies.enqueueBot(bot("20", "💬 이건 어때요"));
    await Bun.sleep(HANDED_OVER);
    appendFileSync(log, assistant("확인해 볼게요"));
    await Bun.sleep(100);
    expect(posts()).toHaveLength(0);
    appendFileSync(log, assistant("확인해 보니 그건 달라요."));
    pane.status = "idle";
    await botDone;
    expect(posts()).toEqual([{ content: "확인해 보니 그건 달라요.", to: "20" }]);
  }));

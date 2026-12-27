/**
 * 2026-12-28: the owner sent two posts 11 seconds apart. The pane wrote one answer for both, and each pending post read
 * that same answer from the log, so the room got it twice.
 */
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

import type { Channel } from "../src/messenger/channel.ts";
import { promptOf, roomWhere } from "../src/messenger/channel.ts";
import { startReplyLoop } from "../src/messenger/reply-loop.ts";
import type { ChosenRuntimes } from "../src/run.ts";
import { assistant, config, sessionLogIn, withState } from "./channel-fakes.ts";

const run = () =>
  new Promise<string[]>((resolve, reject) => {
    withState(async (stateDir) => {
      const sessionLog = sessionLogIn(stateDir);
      const posts: string[] = [];
      let busy = false;
      const rts = {
        for: () => ({
          list: async () => [{ ref: { runtime: "hc", id: "t99" }, status: busy ? "working" : "idle" }],
          deliver: async () => {
            busy = true;
            return { kind: "delivered" };
          },
          read: async () => "",
        }),
      } as unknown as ChosenRuntimes;
      const channel: Channel = {
        platform: "telegram",
        prompt: (m, sessionPath) =>
          promptOf({ where: roomWhere("텔레 수신", m, "채팅"), m, sessionPath, answerHint: "답" }),
        post: async (_t, part) => {
          posts.push(part);
          return ["1"];
        },
      };
      const loop = startReplyLoop({
        channel,
        stateName: "one-answer",
        stateDir,
        config: config(stateDir),
        rts,
        pollMs: 20,
      });
      const send = (messageId: string, text: string) =>
        loop.enqueue({ platform: "telegram", room: "chat-a", messageId, author: "지브", text }, sessionLog);
      const finishTurn = async (answer: string) => {
        appendFileSync(sessionLog, assistant(answer));
        busy = false;
        await Bun.sleep(400);
      };
      try {
        await send("10", "링크 검증부탁");
        // The loop is already waiting on the first post alone when the second one arrives.
        await Bun.sleep(100);
        await send("11", "모델은 뭐되는지도 확인");
        await finishTurn("한 달 $5 구독이야.");
        await send("12", "다시 말해줘");
        await finishTurn("한 달 $5 구독이야.");
      } finally {
        loop.stop();
      }
      resolve(posts);
    }).catch(reject);
  });

test("one answer for two posts reaches the room once, and the same words in a later turn are still posted", async () => {
  expect(await run()).toEqual(["한 달 $5 구독이야.", "한 달 $5 구독이야."]);
}, 20_000);

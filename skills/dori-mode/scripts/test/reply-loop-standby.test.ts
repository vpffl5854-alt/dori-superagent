/**
 * 2026-12-26: the pane answered a link, a bot reaction arrived in the same turn, and the turn ended on "(대기 중)".
 * The room got that standby note instead of the answer.
 */
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

import type { Channel } from "../src/messenger/channel.ts";
import { promptOf, roomWhere } from "../src/messenger/channel.ts";
import { startReplyLoop } from "../src/messenger/reply-loop.ts";
import { assistant, config, laneRuntime, sessionLogIn, withState } from "./channel-fakes.ts";

const run = (answers: readonly string[]) =>
  new Promise<string[]>((resolve, reject) => {
    withState(async (stateDir) => {
      const sessionLog = sessionLogIn(stateDir);
      const posts: string[] = [];
      const channel: Channel = {
        platform: "telegram",
        prompt: (m, sessionPath) =>
          promptOf({ where: roomWhere("텔레 수신", m, "채팅"), m, sessionPath, answerHint: "답" }),
        post: async (_t, part) => {
          posts.push(part);
          return ["1"];
        },
      };
      const [first = "", ...rest] = answers;
      const loop = startReplyLoop({
        channel,
        stateName: "standby",
        stateDir,
        config: config(stateDir),
        rts: laneRuntime(sessionLog, [], first),
        pollMs: 5,
      });
      try {
        await loop.enqueue(
          { platform: "telegram", room: "chat-a", messageId: "10", author: "지브", text: "링크" },
          sessionLog,
        );
        for (const a of rest) appendFileSync(sessionLog, assistant(a));
        await Bun.sleep(200);
      } finally {
        loop.stop();
      }
      resolve(posts);
    }).catch(reject);
  });

test("a standby note after the answer does not replace it", async () => {
  expect(await run(["t3os 는 설치 스크립트예요.", "(대기 중)", "`(대기 중)`"])).toEqual(["t3os 는 설치 스크립트예요."]);
});

test("a turn with only a standby note posts nothing", async () => {
  expect(await run(["(대기 중)"])).toEqual([]);
});

test("a real answer that mentions waiting is still posted", async () => {
  expect(await run(["지금 승인 대기 중이에요."])).toEqual(["지금 승인 대기 중이에요."]);
});

import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { postAnswer } from "../src/messenger/channel.ts";
import type { Channel, RoomMessage, RoomTarget } from "../src/messenger/channel.ts";
import { promptOf, roomWhere } from "../src/messenger/channel.ts";
import { lastAnswer, isStandbyNote, sessionSize } from "../src/messenger/answer-log.ts";
import type { Pending } from "../src/messenger/room-state.ts";
import { batches } from "../src/messenger/reply-loop.ts";
import { sessionLogIn, withState } from "./channel-fakes.ts";

const assistant = (text: string) =>
  `${JSON.stringify({ message: { role: "assistant", content: [{ type: "text", text }] } })}\n`;

const pendingItem = (sessionLog: string, messageId: string, text: string): Pending => {
  const offset = sessionSize(sessionLog);
  return {
    channel: "chat-a",
    messageId,
    sessionPath: sessionLog,
    text,
    author: "지브",
    platform: "telegram",
    offset,
  } as Pending;
};

const run = async () => {
  const posts: string[] = [];
  await withState(async (stateDir) => {
    const sessionLog = sessionLogIn(stateDir);
    const channel: Channel = {
      platform: "telegram",
      prompt: (_m, _sp) =>
        promptOf({
          where: roomWhere(
            "텔레 수신",
            { platform: "telegram", room: "chat-a", messageId: "10", author: "지브", text: "링크 검증부탁" },
            "채팅",
          ),
          m: {} as RoomMessage,
          sessionPath: sessionLog,
          answerHint: "답",
        }),
      post: async (_target, parts, _first) => {
        posts.push(parts === undefined ? "" : String(parts));
        return ["1"];
      },
    };

    const postTurn = async (pending: readonly Pending[]) => {
      for (const b of batches(pending)) {
        const text = lastAnswer(b.sessionPath, b.from, isStandbyNote);
        if (!text) continue;
        const target: RoomTarget = {
          platform: "telegram",
          room: b.room,
          messageId: b.replyTo,
        };
        await postAnswer(channel, target, text);
      }
    };

    const pending1 = [
      pendingItem(sessionLog, "10", "링크 검증부탁"),
      pendingItem(sessionLog, "11", "모델은 뭐되는지도 확인"),
    ];
    appendFileSync(sessionLog, assistant("한 달 $5 구독이야."));
    await postTurn(pending1);

    const pending2 = [pendingItem(sessionLog, "12", "다시 말해줘")];
    appendFileSync(sessionLog, assistant("한 달 $5 구독이야."));
    await postTurn(pending2);
  });
  return posts;
};

test("one answer for two posts reaches the room once, and the same words in a later turn are still posted", async () => {
  expect(await run()).toEqual(["한 달 $5 구독이야.", "한 달 $5 구독이야."]);
});

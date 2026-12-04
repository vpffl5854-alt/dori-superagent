/**
 * Slack's channel: the room is a channel, and a threaded question is answered inside its thread. Slack takes an answer
 * whole, so no body is cut.
 */
import type { Channel, RoomMessage } from "./channel.ts";
import { promptOf, roomWhere } from "./channel.ts";
import type { Slack } from "./slack.ts";

export const slackChannel = (slack: Slack): Channel => ({
  platform: "slack",
  prompt: (m: RoomMessage, sessionPath: string) =>
    promptOf({
      where: roomWhere("슬랙 수신", m, "채널"),
      m,
      sessionPath,
      answerHint: "슬랙으로 올라갑니다",
    }),
  post: async (t, part) => [(await slack.post(t.room, part, t.thread)).ts],
});

/**
 * Slack's channel: the room is a channel, and a threaded question is answered inside its thread. A body past the limit
 * is cut into parts by the shared splitter, because Slack rejects an over-long one outright.
 */
import type { Channel, RoomMessage } from "./channel.ts";
import { promptOf, roomWhere } from "./channel.ts";
import type { Slack } from "./slack.ts";

/** One chat body's cap; matches what the live bridge sends so a long answer arrives whole in parts. */
export const MAX_SLACK_CHARS = 3900;

export const slackChannel = (slack: Slack): Channel => ({
  platform: "slack",
  // Slack rejects one message body past 40,000 characters; the existing 도리톡 bridge caps a chat body at 3,900, and a
  // limit here is what makes the shared splitter cut an over-long answer into parts instead of losing it.
  limit: MAX_SLACK_CHARS,
  prompt: (m: RoomMessage, sessionPath: string) =>
    promptOf({
      where: roomWhere("슬랙 수신", m, "채널"),
      m,
      sessionPath,
      answerHint: "슬랙으로 올라갑니다",
    }),
  // A question posted as a plain channel message has no thread of its own, so the answer is anchored under it by its
  // id — as Discord replies to the asking message — instead of starting a new top-level post.
  post: async (t, part) => [(await slack.post(t.room, part, t.thread ?? t.messageId)).ts],
});

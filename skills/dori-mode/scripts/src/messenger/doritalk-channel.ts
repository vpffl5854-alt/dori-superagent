/**
 * 도리톡's channel: the room is one bot's own room, and the answer is that bot's next post. 도리톡 has no HTTP client
 * here — a post is `doritalk-say --as <bot> "<text>"` — so the send is a command run through an injected runner. A body
 * past the limit is cut by the shared splitter, as the live bridge already does at 3,900.
 */
import type { Channel, RoomMessage } from "./channel.ts";
import { promptOf, roomWhere } from "./channel.ts";
import type { Runner } from "../run.ts";

/** One room body's cap; matches the live bridge so a long answer arrives whole in parts. */
export const MAX_DORITALK_CHARS = 3900;

export type DoritalkSay = {
  /** The say command's argv prefix, e.g. `/Users/jib/.local/bin/doritalk-say`. */
  readonly say: string;
  readonly run: Runner;
};

export const doritalkChannel = ({ say, run }: DoritalkSay): Channel => ({
  platform: "doritalk",
  limit: MAX_DORITALK_CHARS,
  prompt: (m: RoomMessage, sessionPath: string) =>
    promptOf({
      where: roomWhere("도리톡 수신", m, "방"),
      m,
      sessionPath,
      answerHint: "도리톡으로 올라갑니다",
    }),
  post: async (t, part) => {
    const r = await run([say, "--as", t.room, part]);
    if (r.code !== 0) throw new Error(`doritalk-say failed for ${t.room}: ${r.err.slice(0, 160)}`);
    return [t.room];
  },
});

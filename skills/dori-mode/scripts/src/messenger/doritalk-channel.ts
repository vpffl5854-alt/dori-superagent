/**
 * 도리톡's channel: the room is one bot's own room, and the answer is that bot's next post. 도리톡 has no HTTP client
 * here — a post is `doritalk-say --as <bot> "<text>"` — so the send is a command run through an injected runner.
 */
import type { Channel, RoomMessage } from "./channel.ts";
import { promptOf, roomWhere } from "./channel.ts";
import type { Runner } from "../run.ts";

export type DoritalkSay = {
  /** The say command's argv prefix, e.g. `/Users/jib/.local/bin/doritalk-say`. */
  readonly say: string;
  readonly run: Runner;
};

export const doritalkChannel = ({ say, run }: DoritalkSay): Channel => ({
  platform: "doritalk",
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

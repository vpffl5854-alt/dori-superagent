/**
 * 도리톡's channel: the room is one bot's own room, and the answer is that bot's next post. 도리톡 has no HTTP client
 * here — a post is `doritalk-say --as <bot> "<text>"` — so the send is a command run through an injected runner. A body
 * past the limit is cut by the shared splitter, as the live bridge already does at 3,900.
 */
import type { Runner } from "../run.ts";
import type { Channel, RoomMessage } from "./channel.ts";
import { promptOf, roomWhere } from "./channel.ts";

/** One room body's cap; matches the live bridge so a long answer arrives whole in parts. */
export const MAX_DORITALK_CHARS = 3900;

/**
 * One post's budget. The reply loop is a single sequential loop that awaits each post, so a `doritalk-say` that hangs —
 * the hub request simply never answering — would stall every 도리톡 answer behind it and leave the pending list growing.
 * Long-running commands elsewhere in this repo are bounded the same way (`mac-do.ts`, `cli-*.ts`).
 */
const SEND_TIMEOUT_MS = 60_000;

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
    // `--as <bot>` takes the next token as the bot, and `doritalk-say` reads no `--` separator after it: a body that
    // starts with a dash stays body, because the only flags it parses are the exact words --ask/--status/--photo.
    const r = await run([say, "--as", t.room, part], { timeoutMs: SEND_TIMEOUT_MS });
    if (r.code !== 0) throw new Error(`doritalk-say failed for ${t.room} (${r.code}): ${r.err.slice(0, 160)}`);
    return [t.room];
  },
});

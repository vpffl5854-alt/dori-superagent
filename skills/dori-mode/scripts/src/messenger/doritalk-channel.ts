/**
 * 도리톡's channel: the room is one bot's own room, and the answer is that bot's next post. 도리톡 has no HTTP client
 * here — a post is `doritalk-say --as <bot> "<text>"` — so the send is a command run through an injected runner. A body
 * past the limit is cut by the shared splitter, as the live bridge already does at 3,900.
 *
 * Contract for whoever fills the target: here `RoomTarget.room` is the answering bot's member id — it goes straight to
 * `--as` — not a chat id as on the other messengers. A 도리톡 bot's room is where it answers, so the bot names the room;
 * a receiver that put a room id there would post as a `--as` that is no bot.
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

/** The failure notice's own budget: short, so a hub outage costs the sequential loop one send budget, not two. */
const NOTICE_TIMEOUT_MS = 10_000;

/**
 * `doritalk-say` reads these as modes, not text, and its `case "$1"` runs before it joins the remaining words into the
 * body. An answer that is exactly one of them would be taken for a flag, fail its own argument check and exit 2.
 */
const MODE_WORDS: ReadonlySet<string> = new Set(["--ask", "--status", "--photo"]);

export type DoritalkSay = {
  /** The say command's argv prefix, e.g. `/Users/jib/.local/bin/doritalk-say`. */
  readonly say: string;
  readonly run: Runner;
  /** Overridable so a test can watch a real timeout instead of waiting out the production budget. */
  readonly sendTimeoutMs?: number;
  readonly noticeTimeoutMs?: number;
};

/**
 * A failed post is not retried: the send may well have landed, so a second attempt would put the answer in the room
 * twice — the one thing this loop is built to prevent. The answer is not lost either (the pane's session log keeps it),
 * so what is missing is delivery, and that has to be visible where the answer was wanted: one notice in the room, and
 * the failure then goes up to the loop, which records it before dropping the entry.
 */
const failedPostNotice = (why: string): string =>
  `이 답을 도리톡에 올리지 못했어요 (${why}). 답은 판의 세션기록에 그대로 남아 있습니다.`;

/** A send cut off by its budget may have reached the hub, so the room is told it is unconfirmed, not that it failed. */
const unconfirmedPostNotice = (): string =>
  "이 답이 도리톡에 올라갔는지 확인하지 못했어요 (보내기 시간 초과). 안 보이면 판의 세션기록에 그대로 남아 있습니다.";

export const doritalkChannel = ({
  say,
  run,
  sendTimeoutMs = SEND_TIMEOUT_MS,
  noticeTimeoutMs = NOTICE_TIMEOUT_MS,
}: DoritalkSay): Channel => ({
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
    const tell = async (notice: string): Promise<void> => {
      await run([say, "--as", t.room, notice], { timeoutMs: noticeTimeoutMs, killGroup: true }).catch(() => undefined);
    };
    const warnRoom = (why: string): Promise<void> => tell(failedPostNotice(why));
    // `--as <bot>` takes the next token as the bot, so the body is the first word the command sees after it. A body that
    // is exactly a mode word cannot be sent as text: refuse it here, where the reason can be named, rather than letting
    // `doritalk-say` exit 2 on its usage check and the answer vanish into a generic failure.
    if (MODE_WORDS.has(part)) {
      await warnRoom(`${part} 는 명령 플래그라 본문으로 보낼 수 없음`);
      throw new Error(`doritalk-say would read the body ${part} as a mode flag; the answer was not posted`);
    }
    const r = await run([say, "--as", t.room, part], { timeoutMs: sendTimeoutMs, killGroup: true });
    if (r.code === 0) return [t.room];
    await (r.code === 124 ? tell(unconfirmedPostNotice()) : warnRoom(`doritalk-say 종료 ${r.code}`));
    throw new Error(`doritalk-say failed for ${t.room} (${r.code}): ${r.err.slice(0, 160)}`);
  },
});

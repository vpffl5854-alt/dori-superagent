/**
 * An edit is printed and never handed over, whether or not its original was answered: re-handing it over skips the first
 * answer (a second hand-over replaces the pending entry's offset) and asks the pane twice. The owner sees the answer to
 * the text he sent before the edit.
 *
 * Both halves are asserted, not just the silence. A gate moved above the `console.log` silences the hand-over and the
 * print together, so the contract "printed, never handed over" would read as satisfied while the owner's edit vanished
 * without a trace; the INBOUND line is the only place an edit is seen.
 *
 * The riskiest shape is a message and its edit in the same `getUpdates` batch: the edit arrives before the message has
 * been handed over, so no pending entry exists to recognise it by. It is still dropped, because the edit is gated on
 * `kind` before anything that touches the pending list; that test pins the gate, so letting the batch's edit through
 * before the original is handed over (the gate moved, or a wait before the print) turns it red.
 *
 * Counting hand-overs would not see it: the pane's format says a hand-over arrives in, never which text it carries. The
 * test's edit is a different thought, so the edit's text is not in the original's body — that is what a hand-over of the
 * edit is caught by.
 */
import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { runTelegramInbound } from "../src/cli-telegram.ts";
import type { Pending } from "../src/messenger/room-state.ts";
import type { ChosenRuntimes } from "../src/run.ts";
import {
  CHAT,
  config,
  crashFails,
  CWD,
  LEAD,
  noRunner,
  offsetSaved,
  OWNER,
  paneRuntime,
  paneSession,
  recorder,
  telegramEnv,
  TOPIC,
  withState,
} from "./telegram-fixtures.ts";

/**
 * The pane that answers the seeded entry: a turn running when the run starts and over after a bound of its own reads. The
 * bound is past the run's first hands: a run that wrongly hands the edit over runs the chained hand-overs, the drain and
 * the reply loop in turn, and the turn must outlast them to stay the seeded entry's. Reading a turn's answer faithfully
 * costs a real second and a half per poll, which this sequence does not.
 */
const receivedPane = (delivered: string[]): ReturnType<typeof paneRuntime> => {
  // Bounded, and not tied to a hand-over that must never happen: a turn ends on its own reads, then the pane is idle. Tied
  // to a delivery instead, a correct run would wait out the whole drain budget on the clock.
  let reads = 0;
  return {
    for: () => ({
      list: async () => [{ ref: { runtime: "hc", id: LEAD }, status: ++reads < 200 ? "working" : "idle" }],
      deliver: async (_ref: unknown, text: string) => {
        delivered.push(text);
        return { kind: "delivered" as const };
      },
      probe: async () => ({
        status: "idle" as const,
        shellInFront: false,
        foreground: [{ name: "omo", argv: ["omo"], pid: 4242 }],
        cwd: CWD,
      }),
      read: async () => "",
    }),
  } as unknown as ChosenRuntimes;
};

const original = (updateId: number, messageId: number, text: string) => ({
  update_id: updateId,
  message: {
    message_id: messageId,
    from: { id: OWNER, is_bot: false, username: "지브" },
    chat: { id: CHAT, type: "supergroup" },
    is_topic_message: true,
    message_thread_id: TOPIC,
    text,
  },
});

const edited = (updateId: number, messageId: number, text: string) => ({
  update_id: updateId,
  edited_message: {
    message_id: messageId,
    from: { id: OWNER, is_bot: false, username: "지브" },
    chat: { id: CHAT, type: "supergroup" },
    is_topic_message: true,
    message_thread_id: TOPIC,
    text,
  },
});

const pendingEntry = (sessionLog: string, messageId: string, offset: number): Pending => ({
  channel: String(CHAT),
  messageId,
  sessionPath: sessionLog,
  offset,
  author: "지브",
  text: "빌드 다시 돌려봐",
});

/** Every INBOUND line a run prints, the originals included, captured only for the run's own duration. */
const printedLines = async (run: () => Promise<void>): Promise<string[]> => {
  const said: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
    said.push(String(line));
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return said.filter((l) => l.startsWith("INBOUND "));
};

/**
 * A one-shot receiver, run and then waited out.
 *
 * Returning when the offset is saved is not enough to judge the hand-overs: the offset is written before the chained
 * hand-over runs, and a hand-over still in progress when the test ends is cut short by `withState` deleting the state
 * dir, so an edit handed over late is never seen. The run's own completion is the end of what it does, so the whole run
 * is awaited. The fixtures' `offsetSaved` (the poll offset at the first message) bounds it with `TEST_TIMEOUT_MS` for a
 * receiver that never gets going, and `finished` fails the test outright if the run rejects.
 */
const oneShot =
  (
    stateDir: string,
    http: ReturnType<typeof recorder>["http"],
    sessionLog: string,
    delivered: string[],
    rts: ReturnType<typeof paneRuntime> = paneRuntime(sessionLog, delivered),
  ) =>
  async (): Promise<void> => {
    const { finished, settle } = crashFails();
    const run = runTelegramInbound(
      {
        config: config(stateDir),
        http,
        clock: runningClock(),
        run: noRunner,
        env: telegramEnv(),
        rts,
        pollMs: 5,
        die: (m: string) => {
          throw new Error(m);
        },
      },
      0,
    ).catch(settle);
    await Promise.race([Promise.all([run, offsetSaved(stateDir)]), finished]);
  };

/**
 * What a one-shot run sleeps through (the reply loop's polls, the hand-over's second read of the pane) moves this clock
 * instead of the wall clock. A real second and a half per poll would outlast the test's own budget.
 */
const runningClock = (): { now: () => number; sleep: (ms: number) => Promise<void> } => {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      await Bun.sleep(0);
    },
  };
};

test("a message and its edit in one batch hand over the original once and print the edit without handing it over", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http } = recorder([
      original(703, 302, "빌드 다시 돌려봐"),
      edited(704, 302, "빌드 다시 돌려봐 — node 22 말고 20 으로"),
    ]);
    // Waited out: nothing this run does may still be running when the test ends and the state dir goes with it.
    const lines = await printedLines(oneShot(stateDir, http, sessionLog, delivered));

    // The original only: a second hand-over of the edit would ask the pane twice for one thought. The edit is another
    // thought, so its text in the body is that second hand-over, whatever the count says.
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain("빌드 다시 돌려봐");
    expect(delivered[0]).not.toContain("node 22");
    // And the edit is not lost silently: it is the one place its text is recorded.
    const edits = lines.filter((l) => l.startsWith("INBOUND edit:"));
    expect(edits).toHaveLength(1);
    expect(edits[0]).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(edits[0]).toContain("mid=302");
    expect(edits[0]).toContain("node 22 말고 20 으로");
  }));

test("an edit of a message already answered is printed and never handed over", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    // The edit shares none of the original's text, so a hand-over of it would be a second body of its own.
    const { http } = recorder([edited(701, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로")]);
    const lines = await printedLines(oneShot(stateDir, http, sessionLog, delivered));
    const line = lines.find((l) => l.startsWith("INBOUND edit:"));

    expect(line).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(line).toContain("mid=300");
    expect(delivered).toEqual([]);
  }));

test("an edit of a message still waiting for its answer is not handed over either", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    writeFileSync(join(stateDir, "telegram-reply-pending.json"), JSON.stringify([pendingEntry(sessionLog, "300", 0)]));
    const delivered: string[] = [];
    const { http } = recorder([edited(702, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로")]);
    // The turn ends by itself, so the seeded entry stops waiting and the run finishes; no delivery is needed from it.
    const rts = receivedPane(delivered);
    const lines = await printedLines(oneShot(stateDir, http, sessionLog, delivered, rts));
    const line = lines.find((l) => l.startsWith("INBOUND edit:"));

    // Still waiting for its answer when the edit arrived, and the edit was not asked for a second time — the contract the
    // test's name states.
    expect(delivered).toEqual([]);
    expect(line).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(line).toContain("mid=300");
  }));

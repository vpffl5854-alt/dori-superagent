/**
 * An edit is printed and never handed over, whether or not its original was answered: re-handing it over skips the first
 * answer (a second hand-over replaces the pending entry's offset) and asks the pane twice. The owner sees the answer to
 * the text he sent before the edit.
 *
 * Both halves are asserted, not just the silence. A gate moved above the `console.log` silences the hand-over and the
 * print together, so the contract "printed, never handed over" would read as satisfied while the owner's edit vanished
 * without a trace; the INBOUND line is the only place an edit is seen.
 *
 * The silence is read after the run returns, not after the poll offset is saved: the offset is written right after an
 * edit's `emit` and before anything is decided about it, so waiting on it proves only that the edit arrived, and a gate
 * that handed the edit over could still be caught mid-decision. Nothing here is timed around a margin, and no timeout is
 * raised: the run returns on its own, and the drain that could hold it is bounded by a clock that moves on every read.
 *
 * The same batch's test reads the pane's own hand-overs, not `sends()`: a handed-over edit never gets an answer from a
 * one-shot pass (its entry is pruned before the reply loop looks, because no pane turn is running in the test), so the
 * room stays silent and only the pane's list shows the second hand-over. It reads that list after the run ends: an edit
 * that wrongly follows the original is chained after it and reaches the pane later (measured ~4.2s later on this machine).
 *
 * Mutation results, recorded so the next reader can tell what this file pins: with the kind gate deleted, all three tests
 * fail, the same batch's test among them with two hand-overs and the edit's words in the list. A setTimeout at the head
 * of the chain callback passes all three: it changes when a hand-over lands, not whether one is made. Each test's edit is
 * another thought, sharing none of the original's text, so a hand-over of it is a second body rather than the
 * original's words again.
 */
import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { runTelegramInbound } from "../src/cli-telegram.ts";
import type { Pending } from "../src/messenger/room-state.ts";
import {
  advancingClock,
  CHAT,
  config,
  crashFails,
  noRunner,
  OWNER,
  paneRuntime,
  paneSession,
  recorder,
  telegramEnv,
  TOPIC,
  withState,
} from "./telegram-fixtures.ts";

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

const pendingAt = {
  message: (updateId: number, messageId: number, text: string) => ({
    update_id: updateId,
    message: {
      message_id: messageId,
      from: { id: OWNER, is_bot: false, username: "지브" },
      chat: { id: CHAT, type: "supergroup" },
      is_topic_message: true,
      message_thread_id: TOPIC,
      text,
    },
  }),
};

const pendingEntry = (sessionLog: string, messageId: string, offset: number): Pending => ({
  channel: String(CHAT),
  messageId,
  sessionPath: sessionLog,
  offset,
  author: "지브",
  text: "빌드 다시 돌려봐",
});

/** The body of one hand-over read back from the pane's prompt: the text the pane would have answered. */
const bodyOf = (handedOver: string): string => /본문: (.*)/.exec(handedOver)?.[1] ?? "";

/**
 * Capture, run the one-shot pass, restore, then read the lines it printed. Awaiting the run is what settles the contract:
 * the pass returns only after its poll, and after its drain when it owes an answer, so the edit has been decided by the
 * time the spy comes off. Nothing the pass does is timed, so a slow machine widens the window without changing the
 * verdict; a pass that dies fails on `finished` instead of reading as silence. The spy is scoped to this await, the same
 * way every other receiver test scopes it, so no later test inherits it.
 *
 * `delivered` is the pane's own list of hand-overs. A caller that judges a message's hand-over passes its own, so the
 * entries are readable after the run; one that only judges the edit's line leaves it out and the pane records nowhere.
 */
const passLines = async (
  stateDir: string,
  http: ReturnType<typeof recorder>["http"],
  sessionLog: string,
  delivered: string[] = [],
) => {
  const said: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
    said.push(String(line));
  });
  try {
    const { finished } = crashFails();
    await Promise.race([
      runTelegramInbound(
        {
          config: config(stateDir),
          http,
          clock: advancingClock(),
          run: noRunner,
          env: telegramEnv(),
          rts: paneRuntime(sessionLog, delivered),
          pollMs: 5,
          die: (m: string) => {
            throw new Error(m);
          },
        },
        0,
      ),
      finished,
    ]);
  } finally {
    spy.mockRestore();
  }
  return { printed: said.filter((l) => l.startsWith("INBOUND edit:")) };
};

test("an edit of a message already answered is printed and never handed over", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http, sends } = recorder([edited(701, 300, "이번엔 node 22 로 돌려줘")]);
    const { printed } = await passLines(stateDir, http, sessionLog, delivered);

    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(printed[0]).toContain("mid=300");
    expect(delivered).toEqual([]);
    expect(sends()).toEqual([]);
  }));

test("an edit of a message still waiting for its answer is not handed over either", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    writeFileSync(join(stateDir, "telegram-reply-pending.json"), JSON.stringify([pendingEntry(sessionLog, "300", 0)]));
    const delivered: string[] = [];
    const { http, sends } = recorder([edited(702, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로")]);
    const { printed } = await passLines(stateDir, http, sessionLog, delivered);

    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(printed[0]).toContain("mid=300");
    expect(delivered).toEqual([]);
    expect(sends()).toEqual([]);
  }));

test("a message and its edit in one batch hand the message over once and the edit never", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http, sends } = recorder([
      pendingAt.message(721, 320, "빌드 다시 돌려봐"),
      edited(722, 320, "이번엔 node 22 로 돌려줘"),
    ]);
    // The run is awaited to its own end inside `passLines`, so the list read here is every hand-over this pass made: an
    // edit handed over after the original is in it, where a list read at the original's hand-over would not be.
    const { printed } = await passLines(stateDir, http, sessionLog, delivered);

    expect(delivered).toHaveLength(1);
    expect(bodyOf(delivered[0] as string)).toContain("빌드 다시 돌려봐");
    expect(delivered.filter((t) => t.includes("node 22"))).toEqual([]);
    expect(sends()).toEqual([]);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(printed[0]).toContain("mid=320");
    expect(printed[0]).toContain("node 22");
  }));

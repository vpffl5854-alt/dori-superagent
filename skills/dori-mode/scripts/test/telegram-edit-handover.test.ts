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

const pendingEntry = (sessionLog: string, messageId: string, offset: number): Pending => ({
  channel: String(CHAT),
  messageId,
  sessionPath: sessionLog,
  offset,
  author: "지브",
  text: "빌드 다시 돌려봐",
});

/**
 * Capture, run the one-shot pass, restore, then read the lines it printed. Awaiting the run is what settles the contract:
 * the pass returns only after its poll, and after its drain when it owes an answer, so the edit has been decided by the
 * time the spy comes off. Nothing the pass does is timed, so a slow machine widens the window without changing the
 * verdict; a pass that dies fails on `finished` instead of reading as silence. The spy is scoped to this await, the same
 * way every other receiver test scopes it, so no later test inherits it.
 */
const passLines = async (stateDir: string, http: ReturnType<typeof recorder>["http"], sessionLog: string) => {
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
          rts: paneRuntime(sessionLog, []),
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
  const printed = said.filter((l) => l.startsWith("INBOUND edit:"));
  expect(printed).toHaveLength(1);
  return { line: printed[0] as string };
};

test("an edit of a message already answered is printed and never handed over", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const { http, sends } = recorder([edited(701, 300, "빌드 다시 돌려봐 (고침)")]);
    const { line } = await passLines(stateDir, http, sessionLog);

    expect(line).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(line).toContain("mid=300");
    expect(sends()).toEqual([]);
  }));

test("an edit of a message still waiting for its answer is not handed over either", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    writeFileSync(join(stateDir, "telegram-reply-pending.json"), JSON.stringify([pendingEntry(sessionLog, "300", 0)]));
    const { http, sends } = recorder([edited(702, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로")]);
    const { line } = await passLines(stateDir, http, sessionLog);

    expect(line).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(line).toContain("mid=300");
    expect(sends()).toEqual([]);
  }));

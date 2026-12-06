/**
 * An edit is printed and never handed over, whether or not its original was answered: re-handing it over skips the first
 * answer (a second hand-over replaces the pending entry's offset) and asks the pane twice. The owner sees the answer to
 * the text he sent before the edit.
 *
 * Both halves are asserted, not just the silence. A gate moved above the `console.log` silences the hand-over and the
 * print together, so the contract "printed, never handed over" would read as satisfied while the owner's edit vanished
 * without a trace; the INBOUND line is the only place an edit is seen.
 */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { runTelegramInbound } from "../src/cli-telegram.ts";
import type { Pending } from "../src/messenger/room-state.ts";
import {
  CHAT,
  config,
  crashFails,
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

/** The run's own output, captured the way `telegram-handover-warn.test.ts` captures its WARNs. */
const capturing = () => {
  const said: string[] = [];
  const original = console.log;
  console.log = (line: string) => said.push(String(line));
  const restore = () => {
    console.log = original;
  };
  /** The INBOUND lines for the edit, after the capture is restored: the run must print them before it is awaited. */
  const inboundEdits = () => said.filter((l) => l.includes("INBOUND edit:"));
  return { restore, inboundEdits };
};

const pendingEntry = (sessionLog: string, messageId: string, offset: number): Pending => ({
  channel: String(CHAT),
  messageId,
  sessionPath: sessionLog,
  offset,
  author: "지브",
  text: "빌드 다시 돌려봐",
});

test("an edit of a message already answered is printed and never handed over", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http } = recorder([edited(701, 300, "빌드 다시 돌려봐 (고침)")]);
    const { finished, settle } = crashFails();
    const said = capturing();
    void runTelegramInbound(
      {
        config: config(stateDir),
        http,
        clock: { now: () => Date.now(), sleep: async (ms) => void (await Bun.sleep(Math.min(ms, 5))) },
        run: noRunner,
        env: telegramEnv(),
        rts: paneRuntime(sessionLog, delivered),
        pollMs: 5,
        die: (m: string) => {
          throw new Error(m);
        },
      },
      0,
    )
      .catch(settle)
      .finally(said.restore);
    await Promise.race([offsetSaved(stateDir), finished]);

    const printed = said.inboundEdits();
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(`edit:topic ${CHAT} ${TOPIC}`);
    expect(printed[0]).toContain("mid=300");
    expect(delivered).toEqual([]);
  }));

test("an edit of a message still waiting for its answer is not handed over either", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    writeFileSync(join(stateDir, "telegram-reply-pending.json"), JSON.stringify([pendingEntry(sessionLog, "300", 0)]));
    const delivered: string[] = [];
    const { http } = recorder([edited(702, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로")]);
    const { finished, settle } = crashFails();
    const said = capturing();
    void runTelegramInbound(
      {
        config: config(stateDir),
        http,
        clock: { now: () => Date.now(), sleep: async (ms) => void (await Bun.sleep(Math.min(ms, 5))) },
        run: noRunner,
        env: telegramEnv(),
        rts: paneRuntime(sessionLog, delivered),
        pollMs: 5,
        die: (m: string) => {
          throw new Error(m);
        },
      },
      0,
    )
      .catch(settle)
      .finally(said.restore);
    await Promise.race([offsetSaved(stateDir), finished]);

    const printed = said.inboundEdits();
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(`edit:topic ${CHAT} ${TOPIC}`);
    expect(printed[0]).toContain("mid=300");
    expect(delivered).toEqual([]);
  }));

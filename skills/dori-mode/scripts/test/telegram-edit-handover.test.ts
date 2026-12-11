/**
 * An edit is printed and never handed over, whether or not its original was answered: re-handing it over skips the first
 * answer (a second hand-over replaces the pending entry's offset) and asks the pane twice. The owner sees the answer to
 * the text he sent before the edit.
 *
 * Both halves are asserted, not just the silence. A gate moved above the `console.log` silences the hand-over and the
 * print together, so the contract "printed, never handed over" would read as satisfied while the owner's edit vanished
 * without a trace; the INBOUND line is the only place an edit is seen.
 */

import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { runTelegramInbound } from "../src/cli-telegram.ts";
import type { Pending } from "../src/messenger/room-state.ts";
import {
  CHAT,
  config,
  crashFails,
  handOver,
  noRunner,
  offsetSaved,
  OWNER,
  paneRuntime,
  paneSession,
  recorder,
  telegramEnv,
  TEST_TIMEOUT_MS,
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

/** Capture, one-shot run, restore, then the edit's own INBOUND line: the spy never outlives `run`. */
const printedEditLine = async (run: () => Promise<void>): Promise<string> => {
  const said: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
    said.push(String(line));
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  const printed = said.filter((l) => l.startsWith("INBOUND edit:"));
  expect(printed).toHaveLength(1);
  return printed[0] as string;
};

const oneShot =
  (stateDir: string, http: ReturnType<typeof recorder>["http"], sessionLog: string, delivered: string[]) =>
  async (): Promise<void> => {
    const { finished, settle } = crashFails();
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
    ).catch(settle);
    await Promise.race([offsetSaved(stateDir), finished]);
  };

type Seeded = readonly unknown[];

const waitFor = async (read: () => Pending[]): Promise<Pending[]> => {
  const until = Date.now() + TEST_TIMEOUT_MS;
  for (;;) {
    try {
      const items = read();
      if (items.length > 0) return items;
    } catch {}
    if (Date.now() > until) throw new Error("timed out waiting for the pending entry");
    await Bun.sleep(2);
  }
};

const started =
  (stateDir: string, http: ReturnType<typeof recorder>["http"], rts: ReturnType<typeof paneRuntime>) =>
  (): { finished: Promise<void>; settle: (e?: unknown) => void } => {
    const { finished, settle } = crashFails();
    void runTelegramInbound(
      {
        config: config(stateDir),
        http,
        clock: { now: () => Date.now(), sleep: async (ms) => void (await Bun.sleep(Math.min(ms, 5))) },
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
    return { finished, settle };
  };

const pendingAt = {
  message: (updateId: number, messageId: number, text: string): Seeded[number] => ({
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

test("an edit of a message already answered is printed and never handed over", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http } = recorder([edited(701, 300, "빌드 다시 돌려봐 (고침)")]);
    const line = await printedEditLine(oneShot(stateDir, http, sessionLog, delivered));

    expect(line).toContain(`INBOUND edit:topic ${CHAT} ${TOPIC}`);
    expect(line).toContain("mid=300");
    expect(delivered).toEqual([]);
  }));

test("an edit of a message still waiting for its answer is printed, handed nothing, and the message it corrects goes out", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const pendingFile = join(stateDir, "telegram-reply-pending.json");
    const delivered: string[] = [];
    const { http } = recorder([
      pendingAt.message(700, 300, "빌드 다시 돌려봐"),
      edited(702, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로"),
    ]);
    const { finished } = started(stateDir, http, paneRuntime(sessionLog, delivered))();

    const body = await handOver(delivered);
    expect(body).toContain("빌드 다시 돌려봐");
    const entries = await waitFor(() => JSON.parse(readFileSync(pendingFile, "utf8")) as Pending[]);
    expect(entries).toHaveLength(1);
    expect(delivered.filter((t) => t.includes("node 22"))).toEqual([]);
    await Promise.race([offsetSaved(stateDir), finished]);
  }));

test("a message and its edit in one batch hand the message over once and the edit never", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http } = recorder([
      pendingAt.message(721, 320, "빌드 다시 돌려봐"),
      edited(722, 320, "빌드 다시 돌려봐 — node 22 말고 20 으로"),
    ]);
    const { finished } = started(stateDir, http, paneRuntime(sessionLog, delivered))();

    const body = await handOver(delivered);
    expect(body).toContain("빌드 다시 돌려봐");
    expect(delivered.filter((t) => t.includes("node 22"))).toEqual([]);
    await Promise.race([offsetSaved(stateDir), finished]);
  }));

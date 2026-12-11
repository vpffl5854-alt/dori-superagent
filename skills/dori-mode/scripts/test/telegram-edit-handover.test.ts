import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { runTelegramInbound } from "../src/cli-telegram.ts";
import { sessionSize } from "../src/messenger/answer-log.ts";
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

const pendingEntry = (sessionLog: string, messageId: string, offset: number, text: string): Pending => ({
  channel: String(CHAT),
  messageId,
  sessionPath: sessionLog,
  offset,
  author: "지브",
  text,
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

const run = (
  stateDir: string,
  http: ReturnType<typeof recorder>["http"],
  rts: ReturnType<typeof paneRuntime>,
): void => {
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
  ).catch(() => {});
};

const pendingWrittenAtHandOver = (sessionLog: string, pendingFile: string, messageId: string, delivered: string[]) => {
  const plain = paneRuntime(sessionLog, delivered);
  const answer = plain.for().deliver;
  const seen = { at: 0, text: "" };
  const runtime = Object.assign({}, plain, {
    for: () =>
      Object.assign({}, plain.for(), {
        deliver: async (ref: unknown, text: string) => {
          seen.at = sessionSize(sessionLog);
          seen.text = text;
          writeFileSync(pendingFile, JSON.stringify([pendingEntry(sessionLog, messageId, seen.at, text)]));
          return answer(ref, text);
        },
      }),
  });
  return { runtime, seen };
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

test("an edit of a message still waiting for its answer is not handed over either", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http } = recorder([edited(702, 300, "빌드 다시 돌려봐 — node 22 말고 20 으로")]);
    const { runtime } = pendingWrittenAtHandOver(
      sessionLog,
      join(stateDir, "telegram-reply-pending.json"),
      "300",
      delivered,
    );
    run(stateDir, http, runtime);

    await offsetSaved(stateDir);
    expect(delivered.filter((t) => t.includes("빌드 다시 돌려봐"))).toEqual([]);
  }));

test("a message and its edit in one batch hand the message over once and the edit never", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const { http } = recorder([
      original(721, 320, "빌드 다시 돌려봐"),
      edited(722, 320, "빌드 다시 돌려봐 — node 22 말고 20 으로"),
    ]);
    const { runtime } = pendingWrittenAtHandOver(
      sessionLog,
      join(stateDir, "telegram-reply-pending.json"),
      "320",
      delivered,
    );
    run(stateDir, http, runtime);

    await offsetSaved(stateDir);
    expect(delivered.filter((t) => t.includes("node 22"))).toEqual([]);
  }));

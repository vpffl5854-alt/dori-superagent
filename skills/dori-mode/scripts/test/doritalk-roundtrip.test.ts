/**
 * 도리톡's round trip: a room post is handed to the room's pane, the pane answers in its log, and the answer is posted
 * back to that same bot's room by running `doritalk-say --as <bot> "<answer>"` — once, and nowhere else.
 */
import { expect, test } from "bun:test";
import { readFileSync, watch } from "node:fs";
import { join } from "node:path";

import { doritalkChannel } from "../src/messenger/doritalk-channel.ts";
import { startReplyLoop } from "../src/messenger/reply-loop.ts";
import type { Ran, Runner } from "../src/run.ts";
import { ANSWER, config, laneRuntime, sessionLogIn, withState } from "./channel-fakes.ts";

const BOT = "m_dori";
const SAY = "/usr/local/bin/doritalk-say";
const BOUND_MS = 10_000;

/** Every send attempt resolves its own promise, so a test can await the attempt itself instead of sleeping past it. */
const attempts = (code = 0) => {
  const calls: string[][] = [];
  const waiting: ((argv: readonly string[]) => void)[] = [];
  const seen = (n: number): Promise<readonly string[]> =>
    new Promise((resolve) => {
      if (calls.length > n) return resolve(calls[n] as string[]);
      waiting.push((argv) => resolve(argv));
    });
  const run: Runner = async (argv): Promise<Ran> => {
    calls.push([...argv]);
    waiting.shift()?.([...argv]);
    return code === 0 ? { code: 0, out: "도리톡에 올렸어요", err: "" } : { code, out: "", err: "hub 500" };
  };
  return { calls, seen, run };
};

/**
 * The loop rewrites the pending list from inside its own pass, after the send returns, so there is no promise to await
 * for that write. Watching the directory gives its real write event: the alternative — reading the file on a timer — is
 * the fixed-polling this repo forbids, and it only passes because the machine happened to be fast enough.
 */
const pendingEmptied = (stateDir: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const pending = join(stateDir, "doritalk-reply-pending.json");
    const empty = (): boolean => {
      try {
        return (JSON.parse(readFileSync(pending, "utf8")) as unknown[]).length === 0;
      } catch {
        return false;
      }
    };
    const finish = (): void => {
      clearTimeout(bound);
      watcher.close();
      resolve();
    };
    const bound = setTimeout(() => {
      watcher.close();
      reject(new Error("the pending list was never emptied"));
    }, BOUND_MS);
    const watcher = watch(stateDir, () => {
      if (empty()) finish();
    });
    if (empty()) finish();
  });

test("도리톡: a room post reaches the pane, and the answer is posted to that same bot's room, once", () =>
  withState(async (stateDir) => {
    const sessionLog = sessionLogIn(stateDir);
    const delivered: string[] = [];
    const { calls, seen, run } = attempts();
    const loop = startReplyLoop({
      channel: doritalkChannel({ say: SAY, run }),
      stateName: "doritalk",
      stateDir,
      config: config(stateDir),
      rts: laneRuntime(sessionLog, delivered),
      pollMs: 5,
    });
    try {
      expect(
        await loop.enqueue(
          { platform: "doritalk", room: BOT, messageId: "88", author: "지브", text: "빌드 다시 돌려봐" },
          sessionLog,
        ),
      ).toBe(true);
      await seen(0);
      await pendingEmptied(stateDir);
    } finally {
      loop.stop();
    }

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(`방=${BOT}`);
    expect(delivered[0]).toContain("msg=88");
    expect(calls).toEqual([[SAY, "--as", BOT, ANSWER]]);
  }));

test("도리톡: a failed post says so in the room, is logged, and is not retried", () =>
  withState(async (stateDir) => {
    const sessionLog = sessionLogIn(stateDir);
    const delivered: string[] = [];
    const { calls, seen, run } = attempts(1);
    const loop = startReplyLoop({
      channel: doritalkChannel({ say: SAY, run }),
      stateName: "doritalk",
      stateDir,
      config: config(stateDir),
      rts: laneRuntime(sessionLog, delivered),
      pollMs: 5,
    });
    try {
      expect(
        await loop.enqueue(
          { platform: "doritalk", room: BOT, messageId: "89", author: "지브", text: "빌드 다시 돌려봐" },
          sessionLog,
        ),
      ).toBe(true);
      await seen(0);
      await pendingEmptied(stateDir);
    } finally {
      loop.stop();
    }

    // A failed post is not retried: it may well have landed anyway, so a second attempt would put the answer in the
    // room twice. What must not happen is the silent drop this used to be — the room is told, the log records it.
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([SAY, "--as", BOT, ANSWER]);
    expect(calls[1]?.[3]).toContain("올리지 못했어요");
    expect(readFileSync(join(stateDir, "doritalk-replies.log"), "utf8")).toContain("post failed for 89");
  }));

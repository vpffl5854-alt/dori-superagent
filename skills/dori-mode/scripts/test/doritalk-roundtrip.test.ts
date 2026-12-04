/**
 * 도리톡's round trip: a room post is handed to the room's pane, the pane answers in its log, and the answer is posted
 * back to that same bot's room by running `doritalk-say --as <bot> "<answer>"` — once, and nowhere else.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { doritalkChannel } from "../src/messenger/doritalk-channel.ts";
import { startReplyLoop } from "../src/messenger/reply-loop.ts";
import type { Ran, Runner } from "../src/run.ts";
import { ANSWER, config, laneRuntime, sessionLogIn, withState } from "./channel-fakes.ts";

const BOT = "m_dori";
const SAY = "/usr/local/bin/doritalk-say";

/**
 * Waits for a condition the loop reaches on its own. Fixed sleeps race a machine under load; this returns as soon as the
 * state is there and fails with its own message if it never is.
 */
const until = async (what: string, ok: () => boolean, withinMs = 8_000): Promise<void> => {
  const deadline = Date.now() + withinMs;
  while (true) {
    try {
      if (ok()) return;
    } catch {
      // A file the loop has not written yet is simply not the state we are waiting for.
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(2);
  }
};

/** Every send attempt resolves its own promise, so a test can await the attempt instead of sleeping past it. */
const attempts = () => {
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
    return { code: 0, out: "도리톡에 올렸어요", err: "" };
  };
  return { calls, seen, run };
};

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
      await Promise.race([seen(0), Bun.sleep(8_000).then(() => Promise.reject(new Error("no post attempt")))]);
      await until("the post to be recorded", () =>
        readFileSync(join(stateDir, "doritalk-replies.log"), "utf8").includes("posted 1 message(s) for 88"),
      );
    } finally {
      loop.stop();
    }

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(`방=${BOT}`);
    expect(delivered[0]).toContain("msg=88");
    expect(calls).toEqual([[SAY, "--as", BOT, ANSWER]]);
  }));

test("도리톡: a failed post is logged and not retried, so the same answer never lands twice", () =>
  withState(async (stateDir) => {
    const sessionLog = sessionLogIn(stateDir);
    const delivered: string[] = [];
    const calls: string[][] = [];
    let attempt: () => void = () => {};
    const attempted = new Promise<void>((resolve) => {
      attempt = resolve;
    });
    const run: Runner = async (argv): Promise<Ran> => {
      calls.push([...argv]);
      attempt();
      return { code: 1, out: "", err: "hub 500" };
    };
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
      await Promise.race([attempted, Bun.sleep(8_000).then(() => Promise.reject(new Error("no post attempt")))]);
      await until("the failure to be recorded", () =>
        readFileSync(join(stateDir, "doritalk-replies.log"), "utf8").includes("post failed for 89"),
      );
    } finally {
      loop.stop();
    }

    expect(calls).toHaveLength(1);
    // A failed post is not retried: it may well have landed anyway, so a second attempt would put the answer in the
    // room twice. The loop records the failure and moves on.
    const pending = JSON.parse(readFileSync(join(stateDir, "doritalk-reply-pending.json"), "utf8")) as {
      messageId: string;
    }[];
    expect(pending).toEqual([]);
  }));

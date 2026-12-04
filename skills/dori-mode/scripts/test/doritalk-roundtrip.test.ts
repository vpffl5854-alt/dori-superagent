/**
 * 도리톡's round trip: a room post is handed to the room's pane, the pane answers in its log, and the answer is posted
 * back to that same bot's room by running `doritalk-say --as <bot> "<answer>"` — once, and nowhere else.
 */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DoriConfig, defaultConfig } from "../src/config.ts";
import { thisBootAtMs } from "../src/messenger/session-log.ts";
import { doritalkChannel } from "../src/messenger/doritalk-channel.ts";
import { startReplyLoop } from "../src/messenger/reply-loop.ts";
import type { ChosenRuntimes, Ran, Runner } from "../src/run.ts";

const BOT = "m_dori";
const ANSWER = "빌드는 node 22 로 올리면 다시 돈다. 로그의 ESM 경고는 원인이 아니다.";
const SAY = "/usr/local/bin/doritalk-say";
const LEAD = "t99";
const CWD = "/Users/jib/.dori-superagent";

const withState = async (run: (stateDir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "doritalk-roundtrip-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const assistant = (text: string) =>
  `${JSON.stringify({ message: { role: "assistant", content: [{ type: "text", text }] } })}\n`;

const paneSession = (sessionsDir: string): string => {
  const id = "01234567-89ab-cdef-0123-456789abcdef";
  const dir = join(sessionsDir, "--Users-jib-.dori-superagent--");
  mkdirSync(join(dir, "session-holders", id), { recursive: true });
  const path = join(dir, `2026-12-04T06-21-20-145Z_${id}.jsonl`);
  writeFileSync(path, "");
  writeFileSync(
    join(dir, "session-holders", id, "4242.json"),
    JSON.stringify({ pid: 4242, bootAtMs: thisBootAtMs(), cwd: CWD }),
  );
  return path;
};

const config = (stateDir: string): DoriConfig => ({
  ...defaultConfig(stateDir),
  stateDir,
  runtime: "hc",
  leadPane: `hc:${LEAD}`,
  sessionsDir: join(stateDir, "sessions"),
  defaultCwd: CWD,
});

/** The pane: idle until handed a message, then it writes its answer and goes back to idle. */
const paneRuntime = (sessionLog: string, delivered: string[]) => {
  let reads = 0;
  let started = false;
  return {
    for: () => ({
      list: async () => {
        if (!started) return [{ ref: { runtime: "hc", id: LEAD }, status: "idle" }];
        reads += 1;
        return [{ ref: { runtime: "hc", id: LEAD }, status: reads <= 3 ? "working" : "idle" }];
      },
      deliver: async (_ref: unknown, text: string) => {
        delivered.push(text);
        writeFileSync(sessionLog, assistant(ANSWER));
        started = true;
        reads = 0;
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

test("도리톡: a room post reaches the pane, and the answer is posted to that same bot's room, once", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const calls: string[][] = [];
    const run: Runner = async (argv): Promise<Ran> => {
      calls.push([...argv]);
      return { code: 0, out: "도리톡에 올렸어요", err: "" };
    };
    const loop = startReplyLoop({
      channel: doritalkChannel({ say: SAY, run }),
      stateName: "doritalk",
      stateDir,
      config: config(stateDir),
      rts: paneRuntime(sessionLog, delivered),
      pollMs: 5,
    });
    try {
      const sent = await loop.enqueue(
        { platform: "doritalk", room: BOT, messageId: "88", author: "지브", text: "빌드 다시 돌려봐" },
        sessionLog,
      );
      expect(sent).toBe(true);
      const deadline = Date.now() + 8_000;
      while (calls.length === 0 && Date.now() < deadline) await Bun.sleep(10);
      await Bun.sleep(200);
    } finally {
      loop.stop();
    }

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(`방=${BOT}`);
    expect(delivered[0]).toContain("msg=88");
    expect(calls).toEqual([[SAY, "--as", BOT, ANSWER]]);
  }));

test("도리톡: a failed post is not swallowed — the answer stays pending and no second post is invented", () =>
  withState(async (stateDir) => {
    const sessionLog = paneSession(join(stateDir, "sessions"));
    const delivered: string[] = [];
    const calls: string[][] = [];
    const run: Runner = async (argv): Promise<Ran> => {
      calls.push([...argv]);
      return { code: 1, out: "", err: "hub 500" };
    };
    const loop = startReplyLoop({
      channel: doritalkChannel({ say: SAY, run }),
      stateName: "doritalk",
      stateDir,
      config: config(stateDir),
      rts: paneRuntime(sessionLog, delivered),
      pollMs: 5,
    });
    try {
      expect(
        await loop.enqueue(
          { platform: "doritalk", room: BOT, messageId: "89", author: "지브", text: "빌드 다시 돌려봐" },
          sessionLog,
        ),
      ).toBe(true);
      const deadline = Date.now() + 8_000;
      while (calls.length === 0 && Date.now() < deadline) await Bun.sleep(10);
      await Bun.sleep(300);
    } finally {
      loop.stop();
    }
    const noted = await Bun.file(join(stateDir, "doritalk-replies.log")).text();
    expect(calls).toHaveLength(1);
    expect(noted).toContain("post failed for 89");
  }));

/**
 * One event, one WARN. A thrown hand-over and a refused hand-over are different events with different causes, and they used
 * to collapse into one `undefined`: the catch returned it and the refusal branch caught it too, so one exception printed
 * two lines and the second named a cause that had not happened.
 */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTelegramInbound } from "../src/cli-telegram.ts";
import { type DoriConfig, defaultConfig } from "../src/config.ts";
import type { Http, HttpRequest, HttpResponse } from "../src/messenger/http.ts";
import { thisBootAtMs } from "../src/messenger/session-log.ts";
import type { ChosenRuntimes, Ran, Runner } from "../src/run.ts";

const ok = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
const CWD = "/tmp/dori-test-workspace";
const CHAT = -1001234567890;
const OWNER = 1001;
const TOPIC = 12;

const withState = async (run: (stateDir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "tg-warn-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const config = (stateDir: string): DoriConfig => ({
  ...defaultConfig(stateDir),
  stateDir,
  runtime: "hc",
  leadPane: "hc:t99",
  sessionsDir: join(stateDir, "sessions"),
  defaultCwd: CWD,
});

const paneSession = (sessionsDir: string): string => {
  const id = "01234567-89ab-cdef-0123-456789abcdef";
  const dir = join(sessionsDir, "--tmp-dori-test-workspace--");
  mkdirSync(join(dir, "session-holders", id), { recursive: true });
  const path = join(dir, `2026-12-04T06-21-20-145Z_${id}.jsonl`);
  writeFileSync(path, "");
  writeFileSync(
    join(dir, "session-holders", id, "4242.json"),
    JSON.stringify({ pid: 4242, bootAtMs: thisBootAtMs(), cwd: CWD }),
  );
  return path;
};

const oneMessagePoller = () => {
  let polls = 0;
  const http: Http = async (req: HttpRequest) => {
    const method = req.url.split("/").pop() ?? "";
    if (method === "getUpdates") {
      polls += 1;
      if (polls > 1) return ok({ ok: true, result: [] });
      return ok({
        ok: true,
        result: [
          {
            update_id: 900,
            message: {
              message_id: 77,
              from: { id: OWNER, is_bot: false },
              chat: { id: CHAT, type: "supergroup" },
              is_topic_message: true,
              message_thread_id: TOPIC,
              text: "빌드 다시 돌려봐",
            },
          },
        ],
      });
    }
    return ok({ ok: true, result: true });
  };
  return http;
};

/** A pane that exists and is idle, so `handOver` runs; `deliver` decides what it does. */
const paneDelivering = (deliver: () => Promise<{ kind: string }>) =>
  ({
    for: () => ({
      list: async () => [{ ref: { runtime: "hc", id: "t99" }, status: "idle" as const }],
      deliver,
      probe: async () => ({
        status: "idle" as const,
        shellInFront: false,
        foreground: [{ name: "omo", argv: ["omo"], pid: 4242 }],
        cwd: CWD,
      }),
      read: async () => "",
    }),
  }) as unknown as ChosenRuntimes;

const noRunner: Runner = async (): Promise<Ran> => ({ code: 0, out: "", err: "" });

const runAndCapture = async (stateDir: string, rts: ChosenRuntimes): Promise<string[]> => {
  paneSession(join(stateDir, "sessions"));
  const said: string[] = [];
  const original = console.log;
  console.log = (line: string) => said.push(String(line));
  try {
    await runTelegramInbound(
      {
        config: config(stateDir),
        http: oneMessagePoller(),
        clock: { now: () => Date.now(), sleep: async (ms) => void (await Bun.sleep(Math.min(ms, 3))) },
        run: noRunner,
        env: {
          DORI_TELEGRAM_TOKEN: "t",
          DORI_TELEGRAM_OWNER_ID: String(OWNER),
          DORI_TELEGRAM_GROUP_ID: String(CHAT),
          DORI_TELEGRAM_TOPIC_ID: String(TOPIC),
        },
        rts,
        pollMs: 5,
        die: (m: string) => {
          throw new Error(m);
        },
      },
      0,
    );
  } finally {
    console.log = original;
  }
  return said.filter((l) => l.includes("WARN telegram 900"));
};

test("a thrown hand-over prints exactly one WARN, naming the failure", () =>
  withState(async (stateDir) => {
    const said = await runAndCapture(
      stateDir,
      paneDelivering(async () => {
        throw new Error("pane answered with EIO");
      }),
    );
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("hand-over failed");
    expect(said[0]).toContain("EIO");
  }));

test("a refused hand-over still prints its own single WARN", () =>
  withState(async (stateDir) => {
    const said = await runAndCapture(
      stateDir,
      paneDelivering(async () => ({ kind: "not-ready" })),
    );
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("was not handed over");
  }));

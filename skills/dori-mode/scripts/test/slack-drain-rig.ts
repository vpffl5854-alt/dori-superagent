/**
 * The slack drain's shared setup: the fake pane, the fake Slack, the clock, and one watched drain. Kept out of the
 * test files so neither has to import the other's tests to reach it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runSlackInbound } from "../src/cli-slack.ts";
import type { OwnerGate } from "../src/messenger/slack-identity.ts";
import { type DoriConfig, defaultConfig } from "../src/config.ts";
import type { Http, HttpRequest, HttpResponse } from "../src/messenger/http.ts";
import { thisBootAtMs } from "../src/messenger/session-log.ts";
import { sessionDirFor } from "../src/session-id.ts";
import type { ThreadLedger } from "../src/messenger/thread-ledger.ts";
import { ThreadLedger as Ledger } from "../src/messenger/thread-ledger.ts";

export { Ledger };
import type { ChosenRuntimes, Ran, Runner } from "../src/run.ts";

export const ok = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
const CWD = "/Users/example/.dori-superagent";
const LEAD = "t99";
const REPLY = { ts: "100.2", thread_ts: "100.1", user: "U0OWNER01", text: "빌드 다시 돌려봐" };

export const withState = async (run: (stateDir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "slack-drain-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const config = (stateDir: string): DoriConfig => ({
  ...defaultConfig(stateDir),
  stateDir,
  runtime: "hc",
  leadPane: `hc:${LEAD}`,
  sessionsDir: join(stateDir, "sessions"),
  defaultCwd: CWD,
});

export const paneSession = (sessionsDir: string): string => {
  const id = "01234567-89ab-cdef-0123-456789abcdef";
  const dir = sessionDirFor(sessionsDir, CWD);
  mkdirSync(join(dir, "session-holders", id), { recursive: true });
  const path = join(dir, `2026-12-04T06-21-20-145Z_${id}.jsonl`);
  writeFileSync(path, "");
  writeFileSync(
    join(dir, "session-holders", id, "4242.json"),
    JSON.stringify({ pid: 4242, bootAtMs: thisBootAtMs(), cwd: CWD }),
  );
  return path;
};

export const noRunner: Runner = async (): Promise<Ran> => ({ code: 0, out: "", err: "" });

export const watch = async (stateDir: string, opts: { readonly minutes: number; readonly gate: OwnerGate }) => {
  paneSession(join(stateDir, "sessions"));
  const run = { printed: [] as string[], logged: [] as string[], delivered: [] as string[], polls: [] as number[] };
  // Idle until the hand-over, working after: that flip is what sendVerified reads as delivered; it never answers.
  let handedOver = false;
  const rts = {
    for: () => ({
      list: async () => [
        { ref: { runtime: "hc", id: LEAD }, status: handedOver ? ("working" as const) : ("idle" as const) },
      ],
      deliver: async (_ref: unknown, text: string) => {
        run.delivered.push(text);
        handedOver = true;
        return { kind: "delivered" as const };
      },
      probe: async () => ({
        status: handedOver ? ("working" as const) : ("idle" as const),
        shellInFront: false,
        foreground: [{ name: "omo", argv: ["omo"], pid: 4242 }],
        cwd: CWD,
      }),
      read: async () => "",
    }),
  } as unknown as ChosenRuntimes;
  let ticks = 0;
  let first = true;
  const http: Http = async (req: HttpRequest) => {
    const method = req.url.split("/").pop() ?? "";
    if (method === "auth.test") return ok({ ok: true, user_id: "U_BOT" });
    if (method === "bots.info") return ok({ ok: true, bot: { app_id: "A" } });
    if (method === "subscriptions.thread.getView") {
      const threads = first ? [{ root_msg: { channel: "C1" }, unread_replies: [REPLY] }] : [];
      first = false;
      return ok({ ok: true, threads });
    }
    if (method === "client.counts")
      return ok({ ok: true, channels: [{ id: "C1", has_unreads: true, mention_count: 3 }] });
    return ok({ ok: true, messages: [] });
  };
  let stop: () => void = () => {};
  const until = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const clock = {
    now: () => ticks,
    sleep: async (ms: number) => {
      if (ms >= 60_000) return stop();
      ticks += Math.max(1, ms);
      run.polls.push(ms);
      await Bun.sleep(0);
    },
  };
  const die = (m: string) => {
    throw new Error(m);
  };
  await runSlackInbound(
    {
      config: config(stateDir),
      auth: { token: "t" },
      clock,
      run: noRunner,
      http,
      ledger: new Ledger(join(stateDir, "slack-threads.json")) as ThreadLedger,
      rts,
      pollMs: 2,
      until,
      ownerGate: opts.gate,
      log: (line) => run.logged.push(line),
      print: (line) => run.printed.push(line),
      env: {},
      die,
    },
    opts.minutes,
  );
  return run;
};

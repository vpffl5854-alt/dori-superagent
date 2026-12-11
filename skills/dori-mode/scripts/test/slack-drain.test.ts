/**
 * The drain must not turn the watcher into one poll per 20 minutes: in loop mode an entry the pane never answers is
 * waited on by its own pass only, and the next pass polls again. Without clearing the owed set, that one entry kept
 * every later pass blocked for the whole one-shot bound.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";

import { runSlackInbound } from "../src/cli-slack.ts";
import type { Http, HttpRequest } from "../src/messenger/http.ts";
import { ownerFrom } from "../src/messenger/slack-identity.ts";
import type { ThreadLedger } from "../src/messenger/thread-ledger.ts";
import { ThreadLedger as Ledger } from "../src/messenger/thread-ledger.ts";
import type { ChosenRuntimes } from "../src/run.ts";
import { config, noRunner, ok, paneSession, withState } from "./slack-drain-rig.ts";

/** A pane that takes the message but never writes an answer, so its pending entry stays. */
const silentPane = {
  for: () => ({
    list: async () => [{ ref: { runtime: "hc", id: "t99" }, status: "idle" as const }],
    deliver: async () => ({ kind: "delivered" as const }),
    probe: async () => ({
      status: "idle" as const,
      shellInFront: false,
      foreground: [{ name: "omo", argv: ["omo"], pid: 4242 }],
      cwd: "/Users/example/.dori-superagent",
    }),
    read: async () => "",
  }),
} as unknown as ChosenRuntimes;

test("an answer the pane never posts does not keep every later pass blocked", () =>
  withState(async (stateDir) => {
    paneSession(join(stateDir, "sessions"));
    let polls = 0;
    const http: Http = async (req: HttpRequest) => {
      const method = req.url.split("/").pop() ?? "";
      if (method === "auth.test") return ok({ ok: true, user_id: "U_BOT" });
      if (method === "bots.info") return ok({ ok: true, bot: { app_id: "A" } });
      if (method === "subscriptions.thread.getView") {
        polls += 1;
        if (polls > 1) return ok({ ok: true, threads: [] });
        return ok({
          ok: true,
          threads: [
            {
              root_msg: { channel: "C1" },
              unread_replies: [{ ts: "100.2", thread_ts: "100.1", user: "U0OWNER01", text: "빌드 다시 돌려봐" }],
            },
          ],
        });
      }
      return ok({ ok: true, messages: [] });
    };
    const waited: number[] = [];
    let ticks = 0;
    // The watcher runs forever by design. It is ended through the `until` hook, which the loop races against its
    // inter-pass wait, so `replies.stop()` runs on the way out and nothing is still polling after the test.
    let stopWatcher: () => void = () => {};
    const until = new Promise<void>((resolve) => {
      stopWatcher = resolve;
    });
    let waits = 0;
    const clock = {
      now: () => ticks,
      sleep: async (ms: number) => {
        if (ms >= 60_000) {
          // The inter-pass wait: real time here, so the loop cannot spin, and the watcher is stopped once enough passes
          // have run. Stopping is the test's decision, not an exception escaping the loop.
          if (++waits > 3) {
            stopWatcher();
            return;
          }
          await Bun.sleep(2);
          return;
        }
        ticks += Math.max(1, ms);
        waited.push(ms);
        await Bun.sleep(0);
      },
    };
    const running = runSlackInbound(
      {
        config: config(stateDir),
        auth: { token: "t" },
        clock,
        run: noRunner,
        http,
        ledger: new Ledger(join(stateDir, "slack-threads.json")) as ThreadLedger,
        rts: silentPane,
        pollMs: 2,
        until,
        ownerGate: ownerFrom("U0OWNER01"),
        env: {},
        die: (m: string) => {
          throw new Error(m);
        },
      },
      1,
    ).catch((e: unknown) => {
      if (e !== undefined) throw e;
    });
    await running;

    expect(polls).toBeGreaterThanOrEqual(2);
    // The drain's own waits are one poll interval each; the minute-long sleep is the loop's idle wait between passes.
    expect(waited.filter((ms) => ms <= 2).length).toBeGreaterThan(0);
    expect(waited.every((ms) => ms <= 2 || ms === 60_000)).toBe(true);
  }));

/**
 * `dori inbound slack`: the poll, and what happens to what it returns. Hand-overs run one at a time, because `handOff`
 * types into a single pane and the pending list is read-modify-written; two at once can lose a message from that list
 * or land in the pane's draft. A message the reply loop will answer is logged to the room's file (as Discord does), not
 * printed as `INBOUND`, so the documented monitor does not also wake the lead for a question it will answer anyway.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";

import type { DoriConfig } from "./config.ts";
import { forPane } from "./messenger/channel.ts";
import { type Http, fetchHttp } from "./messenger/http.ts";
import { sessionPathForPaneWhenReady } from "./messenger/pane.ts";
import { startReplyLoop } from "./messenger/reply-loop.ts";
import { note, pendingPath, readPending } from "./messenger/room-state.ts";
import { Slack, type SlackAuth } from "./messenger/slack.ts";
import { slackChannel } from "./messenger/slack-channel.ts";
import { slackIdentity } from "./messenger/slack-identity.ts";
import { type Inbound, pollSlackInbound } from "./messenger/slack-inbound.ts";
import type { ThreadLedger } from "./messenger/thread-ledger.ts";
import { adaptSlack } from "./messenger/unified.ts";
import { routerOptionsFromEnv, routeTag } from "./router.ts";
import type { Clock, Runner } from "./run.ts";
import { runtimesOf } from "./run.ts";

const DRAIN_MS = 20 * 60 * 1000;

export type SlackInboundDeps = {
  readonly config: DoriConfig;
  readonly auth: SlackAuth;
  readonly clock: Clock;
  readonly run: Runner;
  readonly http?: Http;
  readonly ledger: ThreadLedger;
  readonly rts?: ReturnType<typeof runtimesOf>;
  readonly pollMs?: number;
  readonly log?: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly die: (message: string) => never;
};

const idOf = (i: Inbound): string => i.ts || `${i.channel}:${i.threadTs ?? "-"}`;

const handOver = async (
  deps: SlackInboundDeps,
  replies: ReturnType<typeof startReplyLoop>,
  i: Inbound,
  rts: ReturnType<typeof runtimesOf>,
): Promise<string | undefined> => {
  const sessionLog = await sessionPathForPaneWhenReady(deps.config, rts);
  if (!sessionLog) {
    note(deps.config.stateDir, `no session log for the room's pane; ${i.channel}/${i.ts} not handed over`, "slack");
    return undefined;
  }
  const messageId = idOf(i);
  const taken = await replies.enqueue(
    {
      platform: "slack",
      room: i.channel,
      messageId,
      ...(i.threadTs === undefined ? {} : { thread: i.threadTs }),
      author: i.user ?? "",
      text: forPane(i.text ?? ""),
    },
    sessionLog,
  );
  if (!taken) {
    note(deps.config.stateDir, `the lane did not take ${messageId}; not handed over`, "slack");
    return undefined;
  }
  return messageId;
};

/**
 * `owed` is cleared before the wait: an id left unanswered by one pass would otherwise be pending forever, and every
 * later pass would block for the whole bound — a watcher that never polls again. Only this pass's ids are waited on, so
 * a stale entry from an earlier run is not its to answer either.
 */
const drain = async (deps: SlackInboundDeps, owed: Set<string>, boundMs: number): Promise<void> => {
  if (owed.size === 0) return;
  const started = deps.clock.now();
  const path = pendingPath(deps.config.stateDir, "slack");
  const mine = new Set(owed);
  owed.clear();
  while (deps.clock.now() - started < boundMs) {
    if (!readPending(path).some((p) => mine.has(p.messageId))) return;
    await deps.clock.sleep(deps.pollMs ?? 500);
  }
};

export const runSlackInbound = async (deps: SlackInboundDeps, minutes: number): Promise<void> => {
  const { config, clock, die: dieOf, env } = deps;
  const log = deps.log ?? ((line: string) => console.log(line));
  const slack = new Slack(deps.http ?? fetchHttp, clock, deps.auth, undefined, deps.ledger);
  const rts = deps.rts ?? runtimesOf({ run: deps.run, clock, config });
  const told = new Set<string>();
  const warn = (message: string) => {
    if (!told.has(message)) console.log(`WARN ${message}`.slice(0, 300));
    told.add(message);
  };
  let self: Awaited<ReturnType<typeof slackIdentity>>;
  try {
    self = await slackIdentity(slack, warn);
  } catch (e) {
    const why = String((e as Error).message ?? e);
    warn(why);
    return dieOf(`slack identity could not be read: ${why}`);
  }
  const replies = startReplyLoop({
    channel: slackChannel(slack),
    stateName: "slack",
    stateDir: config.stateDir,
    config,
    rts,
    ...(deps.pollMs === undefined ? {} : { pollMs: deps.pollMs }),
  });
  console.log("INBOUND_READY slack");

  let chain: Promise<void> = Promise.resolve();
  const owed = new Set<string>();
  // The drain waits only while this pass's answers could still be posted: a loop pass a couple of poll periods, a
  // one-shot pass its full bound. A watcher that spent longer would stop polling.
  const bound = minutes > 0 ? (deps.pollMs ?? 500) * 2 : DRAIN_MS;
  do {
    for (const i of await pollSlackInbound(slack, deps.ledger, { ...self, warn })) {
      log(
        `INBOUND ${i.source} ${i.channel} ${i.threadTs ?? "-"} ${i.ts || "-"} ${i.user ?? "-"} ${JSON.stringify((i.text ?? "").slice(0, 200))}${i.source === "unread" ? "" : routeTag(adaptSlack(i).message, routerOptionsFromEnv(env))}`,
      );
      if (i.source === "unread") continue;
      chain = chain.then(async () => {
        const taken = await handOver(deps, replies, i, rts).catch((e) => {
          note(config.stateDir, `hand-over failed: ${String(e)}`, "slack");
          return undefined;
        });
        if (taken !== undefined) owed.add(taken);
      });
    }
    await chain;
    await drain(deps, owed, bound);
    if (minutes > 0) await clock.sleep(minutes * 60_000);
  } while (minutes > 0);
  replies.stop();
};

export const slackInboundLog =
  (config: DoriConfig): ((line: string) => void) =>
  (line: string) => {
    try {
      appendFileSync(join(config.stateDir, "..", "logs", "slack-inbound.log"), `${line}\n`);
    } catch {}
  };

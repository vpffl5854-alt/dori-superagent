/**
 * `dori inbound slack`: the poll, and what happens to what it returns. Slack's poll can only report a message; the
 * answer has to go back into the channel (and thread) it came from, so each message is offered to the shared reply loop
 * and its answer is posted there.
 */
import type { DoriConfig } from "./config.ts";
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
  /** The pane's runtime; the real registry unless a test names its own. */
  readonly rts?: ReturnType<typeof runtimesOf>;
  readonly pollMs?: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Reports a configuration problem the way the CLI does: one line, then exit. */
  readonly die: (message: string) => never;
};

/** One message offered to the pane once its own log is known; a lookup that fails is noted, never thrown. */
const handOver = async (
  deps: SlackInboundDeps,
  replies: ReturnType<typeof startReplyLoop>,
  i: Inbound,
  rts: ReturnType<typeof runtimesOf>,
): Promise<void> => {
  const sessionLog = await sessionPathForPaneWhenReady(deps.config, rts);
  if (!sessionLog) {
    note(deps.config.stateDir, `no session log for the room's pane; ${i.channel}/${i.ts} not handed over`, "slack");
    return;
  }
  await replies.enqueue(
    {
      platform: "slack",
      room: i.channel,
      messageId: i.ts || `${i.channel}:${i.threadTs ?? "-"}`,
      ...(i.threadTs === undefined ? {} : { thread: i.threadTs }),
      author: i.user ?? "",
      text: i.text ?? "",
    },
    sessionLog,
  );
};

/** Waits until nothing is waiting for an answer, or the wait runs out. */
const drain = async (stateDir: string, pollMs: number): Promise<void> => {
  const started = Date.now();
  while (Date.now() - started < DRAIN_MS) {
    if (readPending(pendingPath(stateDir, "slack")).length === 0) return;
    await Bun.sleep(pollMs);
  }
};

export const runSlackInbound = async (deps: SlackInboundDeps, minutes: number): Promise<void> => {
  const { config, clock, die: dieOf, env } = deps;
  const slack = new Slack(deps.http ?? fetchHttp, clock, deps.auth, undefined, deps.ledger);
  const rts = deps.rts ?? runtimesOf({ run: deps.run, clock, config });
  const told = new Set<string>();
  const warn = (message: string) => {
    if (!told.has(message)) console.log(`WARN ${message}`.slice(0, 300));
    told.add(message);
  };
  const self = await slackIdentity(slack, warn);
  const replies = startReplyLoop({
    channel: slackChannel(slack),
    stateName: "slack",
    stateDir: config.stateDir,
    config,
    rts,
    ...(deps.pollMs === undefined ? {} : { pollMs: deps.pollMs }),
  });
  console.log("INBOUND_READY slack");
  const started = Date.now();
  const deadline = minutes > 0 ? Number.POSITIVE_INFINITY : started;
  do {
    const handOvers: Promise<void>[] = [];
    for (const i of await pollSlackInbound(slack, deps.ledger, { ...self, warn })) {
      console.log(
        `INBOUND ${i.source} ${i.channel} ${i.threadTs ?? "-"} ${i.ts || "-"} ${i.user ?? "-"} ${JSON.stringify((i.text ?? "").slice(0, 200))}${i.source === "unread" ? "" : routeTag(adaptSlack(i).message, routerOptionsFromEnv(env))}`,
      );
      // An unread count is not a message: there is no id to answer, only a count to read.
      if (i.source === "unread") continue;
      handOvers.push(
        handOver(deps, replies, i, rts).catch((e) => note(config.stateDir, `hand-over failed: ${String(e)}`, "slack")),
      );
    }
    await Promise.all(handOvers);
    await drain(config.stateDir, deps.pollMs ?? 500);
    if (minutes > 0) await clock.sleep(minutes * 60_000);
  } while (minutes <= 0 ? Date.now() <= deadline : true);
  replies.stop();
  if (self === undefined) dieOf("slack identity could not be read");
};

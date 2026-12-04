/**
 * `dori inbound slack`: the poll, and what happens to what it returns. Hand-overs run one at a time, because `handOff`
 * types into a single pane and the pending list is read-modify-written; two at once can lose a message from that list
 * or land in the pane's draft. Slack's poll reports only that a message exists, so each is offered to the shared reply
 * loop and its answer is posted back into the channel (and thread) it came from.
 */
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
  /** The pane's runtime; the real registry unless a test names its own. */
  readonly rts?: ReturnType<typeof runtimesOf>;
  readonly pollMs?: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Reports a configuration problem the way the CLI does: one line, then exit. */
  readonly die: (message: string) => never;
};

/** The id an answer is filed under: the reply's ts, or a stable stand-in for a line that carries none. */
const idOf = (i: Inbound): string => i.ts || `${i.channel}:${i.threadTs ?? "-"}`;

/** One message offered to the pane; the id it was filed under, so a one-shot pass waits only for its own answers. */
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

/** Waits for the answers this pass is owed, by the message ids it enqueued, or until the wait runs out. */
const drain = async (stateDir: string, pollMs: number, owed: ReadonlySet<string>): Promise<void> => {
  const started = Date.now();
  const path = pendingPath(stateDir, "slack");
  while (Date.now() - started < DRAIN_MS) {
    if (!readPending(path).some((p) => owed.has(p.messageId))) return;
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
  const self = await slackIdentity(slack, warn).catch(() => undefined);
  if (self === undefined) return dieOf("slack identity could not be read (auth.test failed)");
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
  do {
    for (const i of await pollSlackInbound(slack, deps.ledger, { ...self, warn })) {
      console.log(
        `INBOUND ${i.source} ${i.channel} ${i.threadTs ?? "-"} ${i.ts || "-"} ${i.user ?? "-"} ${JSON.stringify((i.text ?? "").slice(0, 200))}${i.source === "unread" ? "" : routeTag(adaptSlack(i).message, routerOptionsFromEnv(env))}`,
      );
      // An unread count is not a message: there is no id to answer, only a count to read.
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
    await drain(config.stateDir, deps.pollMs ?? 500, owed);
    if (minutes > 0) await clock.sleep(minutes * 60_000);
  } while (minutes > 0);
  replies.stop();
};

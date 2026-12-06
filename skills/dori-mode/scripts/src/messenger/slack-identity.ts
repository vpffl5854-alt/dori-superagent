import { MessengerError } from "./http.ts";
import type { Slack } from "./slack.ts";

export type SlackIdentity = {
  readonly selfUserId: string;
  readonly selfBotId?: string;
  readonly selfAppId?: string;
};

type MessageIdentity = {
  readonly user?: string;
  readonly bot_id?: string;
  readonly app_id?: string;
  readonly bot_profile?: { readonly app_id?: string };
  readonly subtype?: string;
};

/** Accept people and other agents; exclude this identity and non-message events. */
export const fromOtherSlackIdentity = (m: MessageIdentity, self: SlackIdentity): boolean =>
  !!m.user &&
  m.user !== self.selfUserId &&
  (m.subtype === undefined || ["bot_message", "thread_broadcast", "file_share", "me_message"].includes(m.subtype)) &&
  !(self.selfBotId && m.bot_id === self.selfBotId) &&
  !(self.selfAppId && (m.app_id === self.selfAppId || m.bot_profile?.app_id === self.selfAppId));

/**
 * Slack object ids, by the prefix Slack gives them. A user id starts `U`, or `W` on Enterprise Grid where the same person is
 * one member across the organisation; a bot account's messages can carry its `B…` id in the sender field too. `A` (app) and
 * `T` (workspace/team) are object ids that never arrive as a message's sender, so as an owner id they can match nobody. Every
 * Slack id also carries at least one digit, which keeps an uppercased word (`OWNER`) out of this table.
 *
 * Only prefixes proven never to be a sender are refused: an unproven one (`E…` and friends) keeps the old warn-and-run path
 * rather than risking a startup refusal on a configuration that does work.
 */
const slackIdShape = /^[A-Z][A-Z0-9]*\d[A-Z0-9]*$/;
const senderPrefixes: ReadonlySet<string> = new Set(["U", "W", "B"]);
const neverSenderPrefixes: ReadonlySet<string> = new Set(["A", "T"]);

/**
 * Why this id can never be the owner, said once at startup. Its prefix never rides in a message's sender field, so the gate
 * would hold back every message and the room would stop answering with no visible cause. Refusing to start is louder than a
 * warning that can scroll past, and it cannot be mistaken for a receiver that is simply quiet.
 */
export const ownerIdRefusal = (prefix: string): string =>
  `DORI_SLACK_OWNER_ID starts with ${prefix}: that is not a member id. Set it to your own user id (U…, or W… on Enterprise Grid) — ${prefix}… ids never arrive as a message's sender, so the receiver refuses to start`.slice(
    0,
    300,
  );

/**
 * The owner's Slack member id, or a refusal. A member id is `U…`, `W…` on Enterprise Grid, or the `B…` id a bot account's
 * messages carry; whitespace from a copied `.env` line is trimmed rather than silently dropping every message.
 *
 * Two refusals, told apart by the tag. An id whose prefix is never a sender (`A…` app, `T…` workspace/team) is tagged
 * `not-user-id` so the caller refuses to start: accepting it would run a receiver that matches nobody, which is the silent
 * failure this type exists to prevent. Anything else that is not a Slack id at all, or not a prefix proven to be one (a
 * pasted token, a placeholder, `E…`), is tagged `refuse`: one warning, receiver keeps running, takes nothing, and the value
 * is never echoed — a mistyped token must not reach the lead pane's transcript, and the operator can paste the right id in
 * and restart.
 *
 * A `W…` value is explicitly *not* refused by shape: Enterprise Grid issues member ids with that prefix.
 *
 * The gate is a union rather than a bag of optional flags so a caller cannot read `ownerId` and miss the refusal: every
 * consumer has to name the case it handles.
 */
export type OwnerGate =
  | { readonly kind: "owner"; readonly ownerId: string }
  | { readonly kind: "refuse"; readonly why: "unset" | "malformed" }
  | { readonly kind: "not-user-id"; readonly prefix: string };

export const ownerFrom = (raw: string | undefined): OwnerGate => {
  const id = raw?.trim() ?? "";
  if (id === "") {
    console.log(
      "WARN DORI_SLACK_OWNER_ID is not set: refusing every Slack message (set it to your U… id to receive them)".slice(
        0,
        300,
      ),
    );
    return { kind: "refuse", why: "unset" };
  }
  const prefix = id.charAt(0);
  if (slackIdShape.test(id) && senderPrefixes.has(prefix)) return { kind: "owner", ownerId: id };
  // Shaped like a Slack id, of an object kind no message's sender field ever holds: the caller refuses to start.
  if (slackIdShape.test(id) && neverSenderPrefixes.has(prefix)) return { kind: "not-user-id", prefix };
  console.log(
    `WARN DORI_SLACK_OWNER_ID does not look like a Slack user id (U…): refusing every message (value not shown, ${id.length} chars)`.slice(
      0,
      300,
    ),
  );
  return { kind: "refuse", why: "malformed" };
};

/** auth.test identifies the bot; bots.info optionally adds self-app exclusion. */
export const slackIdentity = async (slack: Slack, warn: (message: string) => void): Promise<SlackIdentity> => {
  const auth = await slack.call("auth.test", {});
  const selfUserId = auth["user_id"];
  if (typeof selfUserId !== "string" || !selfUserId) throw new MessengerError("slack auth.test: no user_id", 200);
  const selfBotId = auth["bot_id"];
  if (typeof selfBotId !== "string" || !selfBotId) return { selfUserId };
  let info: Record<string, unknown>;
  try {
    info = await slack.call("bots.info", { bot: selfBotId });
  } catch (e) {
    if (!(e instanceof MessengerError) || e.code !== "missing_scope") throw e;
    warn("slack bots.info: users:read missing; continuing with self user and bot exclusion, without app ID exclusion");
    return { selfUserId, selfBotId };
  }
  const bot = info["bot"];
  if (typeof bot !== "object" || bot === null || !("app_id" in bot) || typeof bot.app_id !== "string" || !bot.app_id)
    throw new MessengerError("slack bots.info: no app_id", 200);
  return { selfUserId, selfBotId, selfAppId: bot.app_id };
};

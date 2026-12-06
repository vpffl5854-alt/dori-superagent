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
 * Why a non-user id cannot be the owner, said once at startup. Message events and `auth.test` carry member ids (`U…`), so
 * a workspace (`W…`), app (`A…`) or other id matches nobody: the gate would hold back every message and the room would
 * stop answering with no visible cause. Refusing to start is louder than a warning that can scroll past, and it cannot
 * be mistaken for a receiver that is simply quiet.
 */
export const ownerIdRefusal = (): string =>
  "DORI_SLACK_OWNER_ID is not a Slack user id: set it to your own member id (U…) — a workspace (W…) or app (A…) id matches no message, so the receiver refuses to start".slice(
    0,
    300,
  );

/**
 * The owner's Slack member id, or a refusal. A member id is `U…`; whitespace from a copied `.env` line is trimmed rather
 * than silently dropping every message.
 *
 * `refuseAll` is the fail-closed half. Returning `{}` for a malformed id used to open the gate instead of closing it —
 * `ownerId === undefined` means "no filter", so a typo handed every member's message to an agent that holds tools while
 * the warning claimed the opposite. A receiver that keeps running but takes nothing lets the operator paste the id in
 * later and start working without a restart, and until then it is inert; Telegram's receiver instead dies at startup,
 * which is that receiver's older contract. The value is never echoed: a mispasted token would land in the lead pane's
 * transcript.
 *
 * A Slack id that is not a user id (`W…` workspace, `A…` app, …) is refused and tagged: `runSlackInbound` reads the tag
 * and refuses to start with one line, because such a value looks valid, matches no message, and would otherwise leave a
 * receiver that silently takes nothing. A string that is not a Slack id at all (a pasted token) keeps the quiet
 * fail-closed path, where the value is never echoed.
 */
export type OwnerGate = { readonly ownerId?: string; readonly notUserId?: true; readonly refuseAll?: true };

export const ownerFrom = (raw: string | undefined): OwnerGate => {
  const id = raw?.trim() ?? "";
  if (id === "") {
    console.log(
      "WARN DORI_SLACK_OWNER_ID is not set: refusing every Slack message (set it to your U… id to receive them)".slice(
        0,
        300,
      ),
    );
    return { refuseAll: true };
  }
  if (/^U[A-Z0-9]+$/.test(id)) return { ownerId: id };
  // A Slack id that is not a user id: tagged so the caller refuses to start instead of running a receiver that takes
  // nothing for a reason nobody can see in the log.
  if (/^[A-Z][A-Z0-9]+$/.test(id)) return { refuseAll: true, notUserId: true };
  console.log(
    `WARN DORI_SLACK_OWNER_ID does not look like a Slack user id (U…): refusing every message (value not shown, ${id.length} chars)`.slice(
      0,
      300,
    ),
  );
  return { refuseAll: true };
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

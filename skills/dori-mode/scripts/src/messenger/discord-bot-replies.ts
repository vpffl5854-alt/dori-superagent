/**
 * A bot's post that called Dori, answered in the room: the lead pane is for the human, and a bot that mentions Dori
 * or replies to Dori's own post gets its answer where it asked, without spending a lead turn.
 *
 * Room talk, including a reply to someone else, is offered too (owner 2026-12-26); only a post that mentions
 * someone else without being a reply is left to them. It is offered, and the answerer says nothing when it has nothing
 * to add. A bot that answers every post gets answered by every other bot that does the same, and the room loops
 * (2026-11-17, 상디), so a channel has a budget for all its bots together. A person's post renews it: without that
 * the count only grew, and from 2026-11-17 on Dori never answered a bot again. The other ceilings are in
 * `discord-bot-guard.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Discord } from "./discord.ts";
import { blocked, gapLeft, recordAnswer, repeats } from "./discord-bot-guard.ts";
import type { Inbound } from "./discord-gateway.ts";
import { splitForLimit } from "./channel.ts";
import { MAX_DISCORD_CHARS } from "./discord-channel.ts";

/** The name Dori answers to when a bot calls it in the room. */
export const DORI_NAME = "dori";

/** A mention row counts as Dori when its name or id says so: the bot's username is "Dori Dori", and a mention row
 * carries either the username or the numeric id, so a plain equality against "dori" misses both. */
export const isDoriMention = (mention: { readonly id?: string; readonly username?: string } | string): boolean => {
  const id = typeof mention === "string" ? mention : (mention.username ?? mention.id ?? "");
  const lowered = id.toLowerCase();
  return lowered === DORI_NAME || lowered === "dori dori" || lowered === "1560538193735188561";
};

/**
 * A person's post addressed to someone else: it mentions only others, or replies to someone else's post, and does not
 * call Dori by mention, id or name. The owner's ledger (2026-11-29): when 지브 gives another bot an order, Dori stays out.
 */
export const addressedElsewhere = (i: Pick<Inbound, "author" | "text" | "mentions" | "replyToAuthor">): boolean => {
  const callsDori =
    (i.mentions?.some(isDoriMention) ?? false) ||
    /<@!?1560538193735188561>/.test(i.text) ||
    i.text.toLowerCase().includes(`@${DORI_NAME}`) ||
    i.text.includes("도리");
  if (callsDori) return false;
  const mentionsOthers = (i.mentions ?? []).some((m) => !isDoriMention(m));
  const repliesToOther =
    i.replyToAuthor !== undefined && i.replyToAuthor !== i.author && !isDoriMention(i.replyToAuthor);
  return mentionsOthers || repliesToOther;
};

/**
 * Whether a person's post stays out of the lane. The owner's mention of or reply to someone else is an order to them.
 * Anyone else's reply is still room talk Dori may join (지브 2026-12-26); their mention of someone else is not.
 * Without a configured owner every addressed post stays out, as before.
 */
export const keptFromLane = (
  i: Pick<Inbound, "author" | "text" | "mentions" | "replyToAuthor">,
  owner: string | undefined,
): boolean => addressedElsewhere(i) && (owner === undefined || i.author === owner || i.replyToAuthor === undefined);

/** How many bot posts in one channel are answered, all bots together, between two posts by a person. */
export const BOT_REPLY_BUDGET = 8;

/** The answer that has no content, which the room must never receive. */
export const EMPTY_BOT_REPLY = /^\s*>\s[^\n]*\n+\s*\S+\s*말에 답한다\.?\s*$/;

/** Lines that are the lane's own bookkeeping, not an answer: they describe the lane's waiting state instead of
 * replying to the message. The room saw one of these verbatim (2026-11-21 14:59, "(봇 리액션이라 답·메모 없이 대기)"),
 * which read as the lane calling a person a bot. Any parenthesised self-note or a bare waiting line is dropped. */
export const INTERNAL_NOTE =
  /^\s*\(?[^()\n]{0,40}(봇 리액션|답·메모 없이|메모 없이 대기|대기 중|조용히 기다|원문은 위 세션기록)[^()\n]{0,40}\)?\s*[.。]?\s*$/;

/** True when `text` is something a person would read: not blank, not the quote-only "말에 답한다" line, and not one of
 * the lane's own bookkeeping notes. */
export const hasContent = (text: string): boolean =>
  text.trim() !== "" &&
  !EMPTY_BOT_REPLY.test(text) &&
  !text.split("\n").every((l) => l.trim() === "" || INTERNAL_NOTE.test(l));

/** A bot's notice that it put an emoji on a post ("👆 Instinct reacted: ..."): not talk, so there is nothing to answer. */
export const isReactionNotice = (text: string): boolean => /^\s*👆\s*[^\n:]{1,40}\breacted:/i.test(text);

/**
 * Why this bot post deserves an answer, or null when it is bot-to-bot chatter that only gets logged.
 * `selfId` is Dori's own Discord user id, so a reply to Dori's post is recognised by id, not by name.
 */
export const botCall = (
  inbound: Pick<Inbound, "author" | "text" | "mentions" | "replyToAuthor">,
  selfId: string,
): string | null => {
  if (isReactionNotice(inbound.text)) return null;
  const named = inbound.mentions?.some(isDoriMention) ?? false;
  const called =
    named ||
    inbound.text.toLowerCase().includes(`@${DORI_NAME}`) ||
    // A raw id mention (`<@1560538193735188561>`) carries no `@dori` text, so match the id form too.
    /<@!?1560538193735188561>/.test(inbound.text);
  const replied =
    selfId !== "" && (inbound.replyToAuthor === selfId || inbound.replyToAuthor?.toLowerCase() === DORI_NAME);
  if (replied) return `replied to ${DORI_NAME}`;
  if (called) return `called ${DORI_NAME}`;
  // A mention of someone else is theirs to answer. A reply may be joined when there is something to say; Discord lists
  // the replied-to author among the mentions, so a reply is told apart by its reply target.
  if (inbound.replyToAuthor === undefined && addressedElsewhere(inbound)) return null;
  // Any other bot post is still offered to the answerer: a person reads the room and speaks when there is something to
  // add or push back on, and says nothing when there is not. `hasContent` below drops an empty answer.
  return "room talk";
};

/** Per channel and per bot, so a restart does not reset the count and two bots cannot spend each other's. */
type BotBudget = Readonly<Record<string, Readonly<Record<string, number>>>>;

const readBudget = (path: string): BotBudget => {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, Record<string, number>> = {};
    for (const [channel, bots] of Object.entries(parsed as Record<string, unknown>)) {
      if (!bots || typeof bots !== "object" || Array.isArray(bots)) continue;
      const kept: Record<string, number> = {};
      for (const [bot, count] of Object.entries(bots as Record<string, unknown>)) {
        if (typeof count === "number" && Number.isFinite(count)) kept[bot] = count;
      }
      out[channel] = kept;
    }
    return out;
  } catch {
    return {};
  }
};

const writeBudget = (path: string, budget: BotBudget): void => {
  try {
    writeFileSync(path, JSON.stringify(budget, null, 1));
  } catch {}
};

/** A person spoke in the channel: every bot's budget there starts over. */
export const renewBotBudget = (stateDir: string, channel: string): void => {
  const path = join(stateDir, "discord-bot-replies.json");
  const counts = readBudget(path);
  if (!counts[channel]) return;
  writeBudget(path, Object.fromEntries(Object.entries(counts).filter(([id]) => id !== channel)));
};

/**
 * Answers a bot post that called Dori in the room, as a reply to it, with `answer`'s text. The text is the lead's
 * answer when it has one; a quote-only line is never posted. One answer spends one of that bot's budget for the
 * channel, and a failed post spends nothing.
 */
export const botAnswerer = (deps: {
  readonly discord: Discord;
  readonly stateDir: string;
  readonly selfId: string;
  readonly note: (line: string) => void;
  readonly answer: (inbound: Inbound) => Promise<string | undefined>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<unknown>;
}): ((inbound: Inbound) => Promise<boolean>) => {
  const path = join(deps.stateDir, "discord-bot-replies.json");
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const one = async (inbound: Inbound): Promise<boolean> => {
    const why = botCall(inbound, deps.selfId);
    if (!why) {
      deps.note(`bot ${inbound.author} in ${inbound.channel} left alone: bot-to-bot chatter, nothing posted`);
      return false;
    }
    const spent = Object.values(readBudget(path)[inbound.channel] ?? {}).reduce((sum, n) => sum + n, 0);
    const refused = spent >= BOT_REPLY_BUDGET ? "the budget is spent" : blocked(deps.stateDir, inbound.channel, now());
    if (refused) {
      deps.note(`bot ${inbound.author} in ${inbound.channel} ${why}, but ${refused}: nothing posted`);
      return false;
    }
    let text: string | undefined;
    try {
      text = await deps.answer(inbound);
    } catch (e) {
      deps.note(`bot answer failed for ${inbound.messageId}: ${(e as Error).message}`);
      return false;
    }
    if (text === undefined || !hasContent(text)) {
      deps.note(
        `bot ${inbound.author} in ${inbound.channel} ${why}, but there was no answer with content: nothing posted`,
      );
      return false;
    }
    const gap = gapLeft(deps.stateDir, now());
    if (gap > 0) await sleep(gap);
    const late = repeats(deps.stateDir, text)
      ? "the answer repeats a recent one"
      : blocked(deps.stateDir, inbound.channel, now());
    if (late) {
      deps.note(`bot ${inbound.author} in ${inbound.channel} ${why}, but ${late}: nothing posted`);
      return false;
    }
    try {
      const ids: string[] = [];
      for (const [index, part] of splitForLimit(text, MAX_DISCORD_CHARS).entries()) {
        ids.push(await deps.discord.send(inbound.channel, part, index === 0 ? inbound.messageId : undefined));
      }
      const counts = readBudget(path);
      const own = counts[inbound.channel]?.[inbound.author] ?? 0;
      writeBudget(path, { ...counts, [inbound.channel]: { ...counts[inbound.channel], [inbound.author]: own + 1 } });
      recordAnswer(deps.stateDir, text, now());
      deps.note(`answered bot ${inbound.author} in ${inbound.channel} ${why}: ${ids.join(",")}`);
      return true;
    } catch (e) {
      deps.note(`bot answer failed for ${inbound.messageId}: ${(e as Error).message}`);
      return false;
    }
  };
  // One bot post at a time: two waiting on the same pane would both read the same answer and post it twice.
  let queue: Promise<unknown> = Promise.resolve();
  return (inbound) => {
    const turn = queue.then(() => one(inbound));
    queue = turn.catch(() => false);
    return turn;
  };
};

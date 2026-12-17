/**
 * dori briefing-press go|hold|drop <id>: a backlog button pressed somewhere other than 도리방 (the 도리톡 briefing card),
 * taken the same way as a 도리방 press (dorichat-press.ts): the backlog change, the decided record the next briefing
 * reads, and the one lead line for a yes. Prints `BRIEFING_PRESS <action> <id> ok=<bool>` and the owner's answer.
 */
import type { Command } from "./cli-context.ts";
import { die } from "./cli-context.ts";
import { decidedPath, harnessOf, readDecided } from "./cli-dorichat.ts";
import { pressAnswer } from "./dorichat.ts";
import type { Action } from "./dorichat.ts";
import { press } from "./dorichat-press.ts";

const ID = /^[A-Za-z0-9._-]+$/;
const ACTIONS: readonly Action[] = ["go", "hold", "drop"];

const briefingPress: Command = async ({ positionals, config }) => {
  const [action, id] = positionals;
  if (!ACTIONS.includes(action as Action) || !id || !ID.test(id)) die("usage: dori briefing-press go|hold|drop <id>");
  const p = { action: action as Action, id: id as string };
  const ok = await press(
    {
      config,
      harness: harnessOf(config),
      decidedPath: decidedPath(config),
      read: () => readDecided(config),
      log: console.log,
    },
    p,
  );
  console.log(`BRIEFING_PRESS ${p.action} ${p.id} ok=${ok}`);
  console.log(pressAnswer(p, ok));
  if (!ok) process.exitCode = 1;
};

export const briefingPressCommands: Readonly<Record<string, Command>> = { "briefing-press": briefingPress };

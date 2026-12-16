/** dori mac …: 맥손 컴퓨터 유즈, which lives in its own repository now (macson.ts finds it); here only the hand-off. */
import { type Command, die } from "./cli-context.ts";
import { openMacson } from "./macson.ts";

const mac: Command = async ({ positionals, opt, values, config }) => {
  const m = await openMacson(config);
  if ("why" in m) return die(`MAC_MISSING ${m.why}`);
  await m.api.cli(m.host, { positionals, opt, values });
};

export const macCommands: Readonly<Record<string, Command>> = { mac };

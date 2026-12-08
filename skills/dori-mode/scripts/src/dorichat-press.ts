/** A backlog button in 도리방: what it sets in the backlog, what is recorded, and the one lead line that starts it. */
import { writeFileSync } from "node:fs";
import type { DoriConfig } from "./config.ts";
import { leadText, type Press, pressAnswer } from "./dorichat.ts";
import { run } from "./run.ts";

type Deps = {
  config: DoriConfig;
  harness: readonly string[];
  decidedPath: string;
  read: () => Record<string, string>;
  log: (line: string) => void;
};

const hx = (h: readonly string[], argv: readonly string[]): Promise<boolean> =>
  run([...h, ...argv], { timeoutMs: 60_000 }).then((r) => r.code === 0);

const act = (h: readonly string[], p: Press): Promise<boolean> =>
  p.action === "go"
    ? hx(h, ["backlog", "approve", p.id])
    : p.action === "drop"
      ? hx(h, ["backlog", "drop", p.id, "--text", "도리방 버튼으로 버림"])
      : Promise.resolve(true);

/** A press that fails answers the same way it always has; a lead line that fails is logged and retried on the next tap. */
export const press = async (d: Deps, p: Press): Promise<boolean> => {
  const decided = d.read();
  const before = decided[p.id];
  const s0 = await act(d.harness, p).catch((e) => {
    d.log(`DORICHAT_REPRESS ${p.id} ${e}`);
    return false;
  });
  if (!s0) return false;
  const after = { ...decided, [p.id]: p.action };
  writeFileSync(d.decidedPath, JSON.stringify(after));
  // The lead hears the first yes once; a repeat only asks again when the earlier line never landed.
  if (p.action === "go" && !before?.endsWith("+lead")) {
    const told = await hx(d.harness, ["send", "lead", "--text", leadText(p) ?? ""]);
    if (!told) d.log(`DORICHAT_TELL_FAILED ${p.id}`);
    writeFileSync(d.decidedPath, JSON.stringify({ ...d.read(), [p.id]: told ? "go+lead" : "go" }));
  }
  return true;
};

export const pressReply = (p: Press, ok: boolean): string => pressAnswer(p, ok);

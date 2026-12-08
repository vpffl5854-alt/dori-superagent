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
  const ok = await act(d.harness, p).catch((e) => {
    d.log(`DORICHAT_REPRESS ${p.id} ${e}`);
    return false;
  });
  if (p.action !== "go") {
    // The last answer wins; a failed status leaves the earlier answer as it was.
    writeFileSync(d.decidedPath, JSON.stringify(ok ? { ...decided, [p.id]: p.action } : decided));
    return ok;
  }
  // An approval is recorded once the status is set, and the lead's line is retried on the next tap until it lands.
  if (ok) writeFileSync(d.decidedPath, JSON.stringify({ ...decided, [p.id]: "go" }));
  if (ok && !before?.endsWith("+lead")) {
    const told = await hx(d.harness, ["send", "lead", "--text", leadText(p) ?? ""]);
    if (!told) d.log(`DORICHAT_TELL_FAILED ${p.id}`);
    const at = d.read();
    writeFileSync(d.decidedPath, JSON.stringify({ ...at, [p.id]: told ? "go+lead" : "go" }));
  }
  return ok;
};

export const pressReply = (p: Press, ok: boolean): string => pressAnswer(p, ok);

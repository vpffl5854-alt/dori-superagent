/** What the morning briefing asks about the backlog: only the questions the owner has not answered in 도리방 yet. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

type Row = { id: string; b: { status?: string; title?: string; decision?: string } };

const items = (home: string): Row[] => {
  const dir = join(home, "backlog");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      try {
        return [{ id: basename(f, ".json"), b: JSON.parse(readFileSync(join(dir, f), "utf8")) }];
      } catch {
        return [];
      }
    });
};

/** The press record: which IDs the owner answered with a button, and with what (cli-dorichat.ts). */
const pressed = (stateDir: string): Record<string, string> => {
  try {
    const d = JSON.parse(readFileSync(join(stateDir, "dorichat-decided.json"), "utf8"));
    return Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  } catch {
    return {};
  }
};
const agreed = (record: Record<string, string>, id: string): boolean => record[id] === "go";

/** A backlog id from dorichat-decided.json; anything else could never be a button (dorichat.ts ID). */
const DECIDED_ID = /^[A-Za-z0-9._-]+$/;
/** A button label: the issue number when the title has one ("#49082"), else the id. */
const buttonLabel = (o: { id: string; title: string }): string => /#\d+/.exec(o.title)?.[0] ?? o.id;

/** One item waiting for the owner's yes, as 도리방's buttons need it (dorichat.ts Approval). */
export type Pending = { readonly id: string; readonly label: string };

/**
 * The items still waiting for the owner's yes. An open id the owner pressed on is not asked again whatever its backlog
 * status says: the press survives a drop, a merge or a reopen, and the pressing was the answer.
 */
export const pendingBacklog = (home: string, stateDir: string): Pending[] => {
  const record = pressed(stateDir);
  return items(home)
    .filter(({ id, b }) => b.status === "open" && !record[id] && DECIDED_ID.test(id))
    .map(({ id, b }) => ({ id, label: buttonLabel({ id, title: b.title ?? "" }) }));
};

/** The question under a pending button, when the briefing should say which one ("hunt-bun-1: oven-sh/bun#1"). */
export const pendingQuestion = (home: string, id: string): string | undefined =>
  items(home).find((i) => i.id === id)?.b.decision;

/**
 * Started on the owner's yes but not yet a lane: the loop marks a pressed item approved (src/backlog.ts
 * backlogApprove) and opens it when a lane is free, so these are said in one line instead of asked again. A press
 * lands before the loop rewrites the status, so an open item pressed on counts too; one whose backlog file is gone is
 * listed by id. A hold is the owner's answer to wait and is not a yes.
 */
export const approvedItems = (home: string, stateDir: string): string[] => {
  const record = pressed(stateDir);
  const rows = items(home);
  const inBacklog = new Set(rows.map((r) => r.id));
  const waiting = new Map(
    rows
      .filter(({ id, b }) => b.status === "approved" || (b.status === "open" && agreed(record, id)))
      .map(({ id, b }) => [id, b.title ?? id]),
  );
  for (const id of Object.keys(record))
    if (agreed(record, id) && DECIDED_ID.test(id) && !inBacklog.has(id)) waiting.set(id, id);
  return [...waiting.values()];
};

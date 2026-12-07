/** What the morning briefing asks about the backlog: only the questions the owner has not answered in 도리방 yet. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const items = (home: string): { id: string; b: { status?: string; title?: string; decision?: string } }[] => {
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

/** The press record: which IDs the owner already answered with a button (cli-dorichat.ts decides, not decides again). */
const pressed = (stateDir: string): Set<string> => {
  try {
    return new Set(Object.keys(JSON.parse(readFileSync(join(stateDir, "dorichat-decided.json"), "utf8"))));
  } catch {
    return new Set();
  }
};

/** A backlog id from dorichat-decided.json; anything else could never be a button (dorichat.ts ID). */
const DECIDED_ID = /^[A-Za-z0-9._-]+$/;
/** A button label: the issue number when the title has one ("#49082"), else the id. */
const buttonLabel = (o: { id: string; title: string }): string => /#\d+/.exec(o.title)?.[0] ?? o.id;

/** One item waiting for the owner's yes, as 도리방's buttons need it (dorichat.ts Approval). */
export type Pending = { readonly id: string; readonly label: string };

/**
 * The items still waiting for the owner's yes. An id in dorichat-decided.json is not asked again whatever its backlog
 * status says: the press survives a drop, a merge or a reopen, and the pressing was the answer.
 */
export const pendingBacklog = (home: string, stateDir: string): Pending[] => {
  const asked = pressed(stateDir);
  return items(home)
    .filter(({ id, b }) => b.status === "open" && !asked.has(id) && DECIDED_ID.test(id))
    .map(({ id, b }) => ({ id, label: buttonLabel({ id, title: b.title ?? "" }) }));
};

/** The question under a pending button, when the briefing should say which one ("hunt-bun-1: oven-sh/bun#1"). */
export const pendingQuestion = (home: string, id: string): string | undefined =>
  items(home).find((i) => i.id === id)?.b.decision;

/**
 * Approved and not started: the loop marks a pressed item approved (src/backlog.ts backlogApprove) and opens it as a
 * lane when there is a free lane; the briefing lists these instead of asking again. A press lands before the loop
 * rewrites the status, so an open item already pressed on counts too; one whose backlog file is gone is listed by id.
 */
export const approvedItems = (home: string, stateDir: string): string[] => {
  const asked = pressed(stateDir);
  const inBacklog = new Set(items(home).map((i) => i.id));
  const waiting = items(home)
    .filter(({ id, b }) => b.status === "approved" || b.status === "running" || (b.status === "open" && asked.has(id)))
    .map(({ id, b }) => b.title ?? id);
  return [...new Set([...[...asked].filter((id) => DECIDED_ID.test(id) && !inBacklog.has(id)), ...waiting])];
};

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

export type Pending = { readonly id: string; readonly label: string; readonly question?: string };

/**
 * The items still waiting for the owner's yes: open and unanswered. An id the owner already pressed on is the answer,
 * even where the backlog still says open (the press survives a drop, a merge or a reopen); a decide/drop answer replaces
 * it, so an item the owner changed their mind about is asked again. A hold is a pause, not a yes.
 */
export const pendingBacklog = (home: string, stateDir: string): Pending[] => {
  const record = pressed(stateDir);
  // Sorted by id like approvedItems: the button keyboard and the waiting section read the same twice in a row.
  return items(home)
    .filter(({ id, b }) => b.status === "open" && !record[id] && DECIDED_ID.test(id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, b }) => ({
      id,
      label: buttonLabel({ id, title: b.title ?? "" }),
      ...(b.decision ? { question: b.decision } : {}),
    }));
};

/**
 * Waiting to start, by id so one item is never counted twice: approved in the backlog, a pressed open item the loop has
 * not rewritten yet, and a pressed id whose file is gone only while no lane has claimed it (a lane's item is running).
 */
export const approvedItems = (home: string, stateDir: string, lanes: readonly string[] = []): string[] => {
  const record = pressed(stateDir);
  const rows = items(home);
  const inBacklog = new Set(rows.map((r) => r.id));
  const waiting = new Map(
    rows
      .filter(({ id, b }) => b.status === "approved" || (b.status === "open" && agreed(record, id)))
      .map(({ id, b }) => [id, b.title ?? id]),
  );
  for (const id of Object.keys(record))
    if (agreed(record, id) && DECIDED_ID.test(id) && !inBacklog.has(id) && !lanes.includes(id)) waiting.set(id, id);
  // Directory order is the filesystem's. The one line the owner reads must not change between two runs (2026-12-10:
  // the briefing test failed on hunt-bun-1 and fix-a swapping places). The names are what are shown, so they are the
  // sort key — by id would order by something the owner never sees — with the id breaking ties.
  return [...waiting.entries()]
    .sort(([idA, nameA], [idB, nameB]) => nameA.localeCompare(nameB) || idA.localeCompare(idB))
    .map(([, name]) => name);
};

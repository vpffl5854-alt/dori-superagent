import type { Engine, Reply } from "./mac-engine.ts";

/**
 * Pressing one control when a plain AXPress will not take. Finder's sidebar device row lists only AXOpen on its cell
 * (2026-12-11), so the ladder tries the control's own advertised actions: AXPress, then AXOpen, then AXConfirm, and
 * moves on only after AXError(-25206) "no such action" or a AXError(-25204) "cannot complete" the engine marks as
 * not delivered and safe to retry. Anything else ends the press. AXConfirm is a Return and never goes to an input (a
 * text field, a term field, a combo box), since that would send what the field holds, the owner's own draft included;
 * AXPick is never tried, since it picks one of a list's items the step did not name. A ref the window does not know, or
 * a press that landed on nothing, gets up to two more readings: the caller's again() finds the same control in a fresh
 * reading. A reading is taken only for an AXConfirm, a fresh one, or a control no role query answered for.
 */

export type Press = { readonly reply: Reply; readonly action: string };
export type Replay = Press & { readonly tried: readonly string[]; readonly reread?: boolean };
export type Node = {
  readonly ref: string;
  readonly role: string;
  readonly actions?: readonly string[] | null;
  readonly title?: string | null;
  readonly value?: string | null;
  readonly description?: string | null;
};

export const AX_ACTIONS = ["AXPress", "AXOpen", "AXConfirm"] as const;
export const AX_ERROR = /AXError\((-?\d+)\)/;
const SEVERAL_WINDOWS = /several windows|is one of \d+ windows/i;
const READINGS = 3;
const NOTHING = { code: -1, message: "nothing to press" };

export const notDone = (r: Reply): boolean => {
  if (!r.error) return false;
  const d = r.error.data as { code?: string; disposition?: { delivery?: string; retry?: string } } | undefined;
  if (d?.code === "StopPathUnavailable") return false;
  return (
    AX_ERROR.exec(r.error.message)?.[1] === "-25204" &&
    d?.disposition?.delivery === "not_delivered" &&
    d.disposition.retry === "safe"
  );
};

/** The engine held the input back for the owner: nothing reached the screen, so the caller waits and tries again. */
export const owned = (r: Reply): boolean => {
  const d = r.error?.data as { code?: string; disposition?: { delivery?: string; retry?: string } } | undefined;
  return (
    d?.code === "Suspended" || (d?.disposition?.delivery === "not_delivered" && d.disposition.retry === "after_user")
  );
};

/** -25206 kAXErrorActionUnsupported: this control has no such action; the next advertised one is not a second attempt. */
export const unsupported = (r: Reply): boolean => (r.error ? AX_ERROR.exec(r.error.message)?.[1] === "-25206" : false);

export const guardUnchanged = (r: Reply, action: string): boolean =>
  action === "AXConfirm" || (r.error ? SEVERAL_WINDOWS.test(r.error.message) : false);

export const SETTLE_MS = 1_200;

/** AXOpen is only tried where opening is the press (the Finder sidebar: a volume, a device); a file row would run its
 * file. Everywhere else the ladder stops at AXPress/AXConfirm, and an open-only control is left for the owner's call. */
const LADDER = (a: readonly string[], open: boolean): string[] =>
  AX_ACTIONS.filter((x) => a.includes(x) && (x !== "AXOpen" || open));

export const textSnapshot = async (e: Engine, windowId: string): Promise<string> =>
  ((await e.call("ax.snapshot", { target: windowId, opts: { all: true, maxNodes: 3000 } })).result as { text?: string })
    ?.text ?? "";

export const nodeOf = async (e: Engine, ref: string): Promise<Node | undefined> => {
  const r = await e.call("ax.node", { ref });
  return r.error ? undefined : (r.result as Node | undefined);
};

/** Whether a node's role is an input: a Return (AXConfirm) there would send what the field holds. */
export const INPUT_ROLE = /^(?:ax)?(?:text ?field|text ?area|search ?field|combo ?box|secure ?text ?field)$/i;

/** The steps 맥손 may try on a control: what it advertises, in the ladder's order, without AXPick. */
export const pressable = (node: Node, open = true): string[] => LADDER(node.actions ?? [], open);

/** The input refs in one role query round, or undefined when the engine answers none of them. */
const roles = async (e: Engine, windowId: string): Promise<string[] | undefined> => {
  const names = ["textfield", "textarea", "combobox", "searchfield"];
  const all = await Promise.all(names.map((role) => e.call("ax.query", { target: windowId, query: { role } })));
  const answered = all.some((q) => !q.error && Array.isArray(q.result) && (q.result as Node[]).length > 0);
  return answered
    ? all.flatMap((q) => (q.error || !Array.isArray(q.result) ? [] : (q.result as Node[]).map((n) => n.ref)))
    : undefined;
};

/** A control by ref, or by its name in a fresh reading when the window no longer knows the ref. */
const refOf = async (e: Engine, windowId: string, ref: string, name?: string): Promise<string | undefined> => {
  if ((await nodeOf(e, ref)) || !name || !windowId) return ref;
  const found = refsNamed(await textSnapshot(e, windowId), name);
  return found.length === 1 ? found[0] : undefined;
};

/**
 * The words under a ref in a reading: the ref's own name, or the first named child (a Finder row names itself in a cell).
 * The same reading gives back the ref that owns a name: the control itself, or the row of a named cell (whose own cell
 * is what takes AXOpen). For a name both forms count: the title form `- button "X" [ref=e1]` and the value form
 * `- cell [ref=e2]: "X"`.
 */
export const childNameIn = (snapshot: string, ref: string): string | undefined => {
  const lines = snapshot.split("\n");
  const at = lines.findIndex((l) => l.includes("[ref=" + ref + "]"));
  if (at < 0) return undefined;
  const indent = (/^\s*/.exec(lines[at] ?? "")?.[0] ?? "").length;
  for (const line of lines.slice(at + 1)) {
    if ((/^\s*/.exec(line)?.[0] ?? "").length <= indent) break;
    const named = /^\s*- [a-z]+ "([^"]+)" \[ref=e\d+\]/.exec(line);
    if (named?.[1]) return named[1];
    const value = /^\s*- [a-z]+ [^\n]*?: "([^"]+)"/.exec(line);
    if (value?.[1]) return value[1];
  }
  return undefined;
};

/**
 * Every control a reading names, in order: the title form (`- button "X" [ref=eN]`) and the value form
 * (`- cell [ref=eN]: "X"`) - the latter as the cell itself first, then the row that owns it, since a Finder row lists
 * no action while its cell is what takes AXOpen.
 */
export const refsNamed = (snapshot: string, name: string): string[] => {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = snapshot.split("\n");
  const out: string[] = [];
  const title = new RegExp('^\\s*- [a-z]+ "' + n + '" \\[ref=(e\\d+)\\]');
  const value = new RegExp(': "' + n + '"$');
  lines.forEach((line, i) => {
    const t = title.exec(line);
    if (t?.[1]) {
      out.push(t[1]);
      return;
    }
    if (!value.test(line.trim())) return;
    const cell = /\[ref=(e\d+)\]/.exec(line)?.[1];
    if (cell) out.push(cell);
    const indent = (/^\s*/.exec(line)?.[0] ?? "").length;
    const owner = lines
      .slice(0, i)
      .map((l) => ({ indent: (/^\s*/.exec(l)?.[0] ?? "").length, ref: /^\s*- [a-z]+ \[ref=(e\d+)\]/.exec(l)?.[1] }))
      .filter((x) => x.ref && x.indent < indent)
      .at(-1)?.ref;
    if (owner) out.push(owner);
  });
  return [...new Set(out)];
};

/**
 * Presses a control's ref with the ladder: the control's own AX actions in the ladder's order (AXPress, AXOpen,
 * AXConfirm), the next one only after -25206 or a -25204 the engine calls safe, AXConfirm never on an input. A ref the
 * window no longer knows, or a press that landed on nothing, reads the window again (again()) and finds the control by
 * name, up to two more readings. A control the engine answers for with nothing on the ladder still gets AXPress.
 */
export const pressRef = async (
  e: Engine,
  windowId: string,
  ref: string,
  settle: () => Promise<void>,
  listAgain?: (read: () => Promise<string>, name?: string) => Promise<string[]>,
  name?: string,
  open = true,
): Promise<Replay> => {
  const tried = new Set<string>();
  let inputs: string[] | undefined | null = null;
  const confirmOk = async (node?: Node): Promise<boolean> => {
    if (node && INPUT_ROLE.test(node.role)) return false;
    if (inputs === null) inputs = await roles(e, windowId);
    if (inputs) return !inputs.includes(at);
    return !new RegExp(`^\\s*- (?:text ?field|text ?area|search ?field|combo ?box)\\b[^\\n]*\\[ref=${at}\\]`, "m").test(
      await textSnapshot(e, windowId),
    );
  };
  let at: string = (await refOf(e, windowId, ref, name)) ?? ref;
  let node = await nodeOf(e, at);
  let last: Reply = { error: NOTHING };
  let reFound = false;
  for (let readings = 1; readings <= READINGS; readings++) {
    // A ref the window never knew is pressed once by that ref alone and its answer decides; a control with nothing on
    // the ladder still gets AXPress; otherwise its advertised actions, in the ladder's order.
    const options: string[] = node ? (pressable(node, open).length ? pressable(node, open) : ["AXPress"]) : ["AXPress"];
    for (const next of options) {
      if (next === "AXConfirm" && !(await confirmOk(node))) continue;
      const r = await e.call("ax.perform", { ref: at, action: next });
      tried.add(next);
      if (!r.error) {
        if (next === "AXOpen" || (r.result as { openedSurfaces?: unknown[] } | null)?.openedSurfaces?.length)
          await settle();
        return { reply: r, action: next, tried: [...tried] };
      }
      last = r;
      // A press on a ref the window did not know that comes back "not found" or "invalid element" (-25202) is the
      // stale-ref case: the fresh reading below looks for the control by name instead of stopping here.
      const stale = (!node || !pressable(node, open).length) && /-25202\b/.test(r.error?.message ?? "");
      if (stale) break;
      if (owned(r) || guardUnchanged(r, next) || !(unsupported(r) || notDone(r)))
        return { reply: r, action: next, tried: [...tried] };
      if (next === options.at(-1)) break;
    }
    let found: string | undefined;
    const list = (await listAgain?.(() => textSnapshot(e, windowId), name)) ?? [];
    for (const candidate of list) {
      if (candidate === at) continue;
      if ((await nodeOf(e, candidate))?.actions?.length) {
        found = candidate;
        break;
      }
    }
    if (!found && list.length === 1) found = list[0];
    if (!found || found === at) break;
    at = found;
    node = await nodeOf(e, at);
    reFound = reFound || Boolean(node);
  }
  return { reply: last, action: [...tried].at(-1) ?? "AXPress", tried: [...tried], reread: reFound };
};

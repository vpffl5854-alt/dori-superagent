import type { Engine, Reply } from "./mac-engine.ts";
import { findRef } from "./mac.ts";

export type Press = { readonly reply: Reply; readonly action: string };
export type Node = {
  readonly ref: string;
  readonly role: string;
  readonly actions?: readonly string[] | null;
  readonly title?: string | null;
  readonly value?: string | null;
  readonly description?: string | null;
};

export const AX_ACTIONS = ["AXPress", "AXOpen", "AXConfirm"] as const;
const SEVERAL_WINDOWS = /several windows|is one of \d+ windows/i;
/** kAXErrorActionUnsupported after AXOpen: this control takes no AXOpen either. */
const NO_OPEN = /'AXOpen' failed/;
export const INPUT_ROLES = /^(textfield|textarea|combobox|searchfield|securetextfield)$/i;
const READINGS = 3;
const NOTHING = { code: -1, message: "nothing to press" };

export const notDone = (r: Reply): boolean => {
  if (!r.error) return false;
  const d = r.error.data as { code?: string; disposition?: { delivery?: string } } | undefined;
  if (d?.disposition?.delivery && d.disposition.delivery !== "not_delivered") return false;
  if (d?.code === "StopPathUnavailable") return false;
  return /-25204\b/.test(`${r.error.message} ${JSON.stringify(d ?? {})}`);
};

/** -25206 kAXErrorActionUnsupported: this control has no such action; the next one is not a second attempt. */
const unsupported = (r: Reply): boolean => {
  const e = r.error;
  return e ? /-25206\b/.test(`${e.message} ${JSON.stringify(e.data ?? {})}`) : false;
};

export const guardUnchanged = (r: Reply, action: string): boolean =>
  action === "AXConfirm" || (r.error ? SEVERAL_WINDOWS.test(r.error.message) : false);

export const SETTLE_MS = 1_200;

export const textSnapshot = async (e: Engine, windowId: string): Promise<string> =>
  ((await e.call("ax.snapshot", { target: windowId, opts: { all: true, maxNodes: 3000 } })).result as { text?: string })
    ?.text ?? "";

export const nodeOf = async (e: Engine, ref: string): Promise<Node | undefined> => {
  const r = await e.call("ax.node", { ref });
  return r.error ? undefined : (r.result as Node | undefined);
};

export const childrenOf = async (e: Engine, ref: string): Promise<Node[]> => {
  const r = await e.call("ax.children", { ref });
  return r.error || !Array.isArray(r.result) ? [] : (r.result as Node[]);
};

export const nameIn = async (e: Engine, node: Node): Promise<string | undefined> => {
  const own = [node.title, node.value, node.description].map((s) => (s ?? "").trim()).find(Boolean);
  if (own) return own;
  for (const child of await childrenOf(e, node.ref)) {
    const named = await nameIn(e, child);
    if (named) return named;
  }
  return undefined;
};

/** What the engine answers for a control; one it does not know (a window that answers only by ref) takes AXPress. */
const advertised = (node: Node | undefined, input: boolean): Node =>
  node?.actions?.length ? node : { ref: node?.ref ?? "", role: input ? "textfield" : "button", actions: ["AXPress"] };

/** Inputs, by role: from the role query where the engine answers one, else from the reading's text field, term
 * field and combo box. */
const inputRefs = async (e: Engine, windowId: string): Promise<Set<string>> => {
  const roles = ["textfield", "textarea", "combobox", "searchfield"];
  const all = await Promise.all(roles.map((role) => e.call("ax.query", { target: windowId, query: { role } })));
  if (all.some((r) => !r.error && Array.isArray(r.result)))
    return new Set(
      all.flatMap((r) => (r.error || !Array.isArray(r.result) ? [] : (r.result as Node[]).map((n) => n.ref))),
    );
  const snap = await textSnapshot(e, windowId);
  return new Set(
    [...snap.matchAll(/^\s*- (?:textfield|searchfield|combobox)\b[^[]*\[ref=(e\d+)\]/gm)].map((m) => m[1] ?? ""),
  );
};

/** The actions 맥손 may try on a control: the ones it advertises, minus the send guard. AXConfirm is a Return, so it is
 * never sent to an input (a text field, a term field, a combo box); AXPick is not in the list at all, since it picks one
 * of a list's items that the step did not name. */
export const pressable = (node: Node, input = false): string[] =>
  AX_ACTIONS.filter((a) => node.actions?.includes(a) && !(a === "AXConfirm" && (input || INPUT_ROLES.test(node.role))));

const refOf = async (e: Engine, windowId: string, ref: string, name?: string): Promise<string | undefined> => {
  if ((await nodeOf(e, ref)) || !name || !windowId) return ref;
  return findRef(await textSnapshot(e, windowId), name);
};

/** The first way that lands on this reading, or nothing (every way was refused with nothing done). */
const attempt = async (
  e: Engine,
  at: string,
  actions: readonly string[],
  settle: () => Promise<void>,
): Promise<Press | undefined> => {
  for (const action of actions) {
    const r: Reply = await e.call("ax.perform", { ref: at, action });
    if (!r.error) {
      if (action === "AXOpen" || (r.result as { openedSurfaces?: unknown[] } | null)?.openedSurfaces?.length)
        await settle();
      return { reply: r, action };
    }
    const nextWay = notDone(r) || (unsupported(r) && !NO_OPEN.test(r.error.message));
    if (guardUnchanged(r, action) || !nextWay) return { reply: r, action };
  }
  return undefined;
};

export const pressRef = async (
  e: Engine,
  windowId: string,
  ref: string,
  settle: () => Promise<void>,
  again?: (ref: string) => Promise<string | undefined>,
  action?: string,
  name?: string,
): Promise<Press> => {
  let at: string = action ? ref : ((await refOf(e, windowId, ref, name)) ?? ref);
  for (let readings = 1; ; readings++) {
    const node = await nodeOf(e, at);
    const inputs = await inputRefs(e, windowId);
    const actions: string[] = action ? [action] : pressable(advertised(node, inputs.has(at)), inputs.has(at));
    const p = await attempt(e, at, actions, settle);
    if (p) return p;
    const next = readings < READINGS ? await again?.(at) : undefined;
    if (!next || next === at) return { reply: { error: NOTHING }, action: "AXPress" };
    at = next;
  }
};

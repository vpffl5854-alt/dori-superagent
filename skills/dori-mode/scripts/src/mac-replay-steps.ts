/**
 * Running a learned recipe step by step through the same judgement the head's actions go through (mac-acts.ts doAct):
 * a dangerous press, menu or chord is held for the owner's 진행, a send chord may only send the task's own text, and a
 * permission prompt is the owner's. No model is asked here, and no step decides for itself.
 */
import { doAct } from "./mac-acts.ts";
import { actLine } from "./mac-brain.ts";
import type { Engine } from "./mac-engine.ts";
import { findWindow, isConsentApp, type MacTask, parseStep, shownValues, type Win } from "./mac.ts";
import { photo, type RunOpts } from "./mac-run.ts";

export type ReplayDeps = RunOpts & {
  readonly hold: (task: MacTask) => Promise<void>;
  readonly autoSend?: boolean;
  readonly settingsFree?: boolean;
  readonly openApp: (app: string, url?: string) => Promise<void>;
};

/** What a replayed recipe came to; `heldFor` is the step waiting for the owner's 진행. */
export type Replayed = {
  readonly ok: boolean;
  readonly shown: readonly string[];
  readonly history: { act: string; result: string }[];
  readonly heldFor?: string;
  readonly before?: Uint8Array<ArrayBuffer>;
  readonly after?: Uint8Array<ArrayBuffer>;
};

/** The act for one recipe step, the same shape the head answers with. */
export const actFor = (
  app: string,
  step: string,
):
  | { do: "press"; app: string; step: string }
  | { do: "menu"; app: string; path: string[] }
  | { do: "key"; app: string; keys: string[] } => {
  const st = parseStep(step);
  if (st.kind === "menu") return { do: "menu", app, path: st.path };
  if (st.kind === "key") return { do: "key", app, keys: st.keys };
  return { do: "press", app, step: st.name };
};

export const replaySteps = async (e: Engine, recipe: MacTask, d: ReplayDeps): Promise<Replayed> => {
  const all = async (): Promise<Win[]> => ((await e.call("windows")).result as Win[] | undefined) ?? [];
  let before: Uint8Array<ArrayBuffer> | undefined;
  const history: { act: string; result: string }[] = [];
  for (const step of recipe.steps) {
    if (d.stopped()) return { ok: false, shown: [], history: [...history, { act: "멈춤", result: "도리방 멈춰" }] };
    let list = await all();
    if (!findWindow(list, recipe.app)) {
      await d.openApp(recipe.app);
      await d.sleep(1_500);
      list = await all();
    }
    const w = findWindow(list, recipe.app);
    if (!w) return { ok: false, shown: [], history: [...history, { act: "레시피", result: "앱 창을 못 찾았어요" }] };
    if (!before && d.photos) before = await photo(e, w.id);
    if (isConsentApp(w.app)) return { ok: false, shown: [], history, heldFor: `${w.app} 권한 창` };
    const snap = (
      (await e.call("ax.snapshot", { target: w.id, opts: { all: true, maxNodes: 3000 } })).result as {
        text?: string;
      }
    )?.text;
    const act = actFor(recipe.app, step);
    const r = await doAct(e, act, { ...d, wins: list, shown: w, snapshot: snap ?? "", windows: all });
    history.push({ act: actLine(act), result: r.result });
    if (r.end) {
      const held = r.end.held;
      if (held) await d.hold({ app: recipe.app, steps: [step] });
      return { ok: false, shown: [], history, ...(held ? { heldFor: step } : {}), ...(before ? { before } : {}) };
    }
    if (!r.ok) return { ok: false, shown: [], history, ...(before ? { before } : {}) };
  }
  const w = findWindow(await all(), recipe.app);
  const after = d.photos && w ? await photo(e, w.id) : undefined;
  const last = w
    ? ((
        (await e.call("ax.snapshot", { target: w.id, opts: { all: true, maxNodes: 3000 } })).result as { text?: string }
      )?.text ?? "")
    : "";
  return { ok: true, shown: shownValues(last), history, ...(before ? { before } : {}), ...(after ? { after } : {}) };
};

/** A recipe as a report reads it: "계산기: 6 → menu 보기>기본 → key cmd+1". */
export const replayLine = (recipe: MacTask): string =>
  `${recipe.app}: ${recipe.steps.map((s) => (parseStep(s).kind === "press" ? s : s.replace(/^(menu|key):/, "$1 "))).join(" → ")}`;

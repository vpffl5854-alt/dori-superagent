import type { Engine, Reply } from "./mac-engine.ts";
import { owned, pressRef, refsNamed, SETTLE_MS, unsupported } from "./mac-ax.ts";
import { findRef, findWindow, type MacTask, parseStep, shownValues, showsValue, type Win } from "./mac.ts";
import {
  axOffScreenDenied,
  closesWindow,
  foregroundRetry,
  FRONT_NEEDED_NOTE,
  frameRef,
  needsFront,
  outsideEveryWindow,
  SEVERAL_WINDOWS_NOTE,
  severalWindows,
} from "./mac-frame.ts";

/**
 * One Mac task on the engine: find the app's window, wait while the owner is using that app (its window is the
 * front one), photo before, press each step by its accessibility name (the control's own AX actions, in the ladder's
 * order: AXPress, AXOpen, AXConfirm - mac-ax.ts), check the expected value, photo after. The stop switch is read
 * before every step.
 */
export type RunOpts = {
  readonly stopped: () => boolean;
  readonly sleep: (ms: number) => Promise<void>;
  /** How long one wait for the owner lasts, and how many waits a task may spend before it gives up. */
  readonly waitMs: number;
  readonly maxWaits: number;
  readonly photos: boolean;
  /** How long since the owner last touched the keyboard or mouse; unset, the owner counts as always there. */
  readonly ownerIdleMs?: () => number;
  /**
   * This session's live foreground control grant (`control.state`): only then may a refused chord or menu be retried
   * with `foreground`, which raises the target window for a moment and puts the front one back (mac-frame.ts).
   */
  readonly foregroundGrant?: () => Promise<boolean>;
};

const settle =
  (o: Pick<RunOpts, "sleep">): (() => Promise<void>) =>
  () =>
    o.sleep(SETTLE_MS);

/** An app can put itself in front (TextEdit's open panel does): the owner is using it only with recent input. */
export const OWNER_IDLE_MS = 60_000;
export const ownerUsing = (w: Win | undefined, o: Pick<RunOpts, "ownerIdleMs">): boolean =>
  Boolean(w?.focused) && (o.ownerIdleMs?.() ?? 0) < OWNER_IDLE_MS;

export type RunResult = {
  readonly ok: boolean;
  readonly shown: string[];
  readonly note: string;
  readonly before?: Uint8Array<ArrayBuffer>;
  readonly after?: Uint8Array<ArrayBuffer>;
  /** How many times the task waited for the owner. */
  readonly waited: number;
};

const snapshotOf = async (e: Engine, target: string): Promise<string> =>
  ((await e.call("ax.snapshot", { target, opts: { all: true, maxNodes: 3000 } })).result as { text?: string })?.text ??
  "";

export const photo = async (e: Engine, target: string): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const r = (await e.call("capture", { target, caps: { maxWidth: 900, maxBytes: 2_000_000 } })).result as
    | { data?: string | null }
    | undefined;
  return r?.data ? new Uint8Array(Buffer.from(r.data, "base64")) : undefined;
};

/** Why the engine refused a step that is not the owner's, in words the owner can act on. */
const refused = (r: Reply): string =>
  (r.error?.data as { reason?: string } | undefined)?.reason === "occluded"
    ? "다른 것에 가려졌다며 엔진이 안 눌렀어요. 같은 걸 다시 누르지 말고 앱의 검색·단축키로 가세요"
    : (r.error?.message ?? "");

/** A press that died on macOS's accessibility permission: another ref or a menu will not change that, the owner can. */
export const AX_PERMISSION_NOTE =
  "macOS의 손쉬운 사용 권한을 확인해 달라고 (이 앱은 맥손에게 권한이 없으면 누를 수 없어요)";

export const runTask = async (e: Engine, t: MacTask, o: RunOpts): Promise<RunResult> => {
  let waited = 0;
  let before: Uint8Array<ArrayBuffer> | undefined;
  const done = async (ok: boolean, note: string, shown: string[] = [], target?: string): Promise<RunResult> => {
    const after = o.photos && target ? await photo(e, target) : undefined;
    return { ok, note, shown, waited, ...(before ? { before } : {}), ...(after ? { after } : {}) };
  };
  const windowNow = async (): Promise<Win | undefined> =>
    findWindow(((await e.call("windows")).result as Win[] | undefined) ?? [], t.app, t.window);
  /** Waits while the owner's front window is the target's; false once the waits are spent. */
  const ownerAway = async (): Promise<boolean> => {
    for (;;) {
      const w = await windowNow();
      if (!ownerUsing(w, o)) return true;
      if (waited >= o.maxWaits) return false;
      waited++;
      await o.sleep(o.waitMs);
    }
  };
  let w = await windowNow();
  if (!w)
    return done(
      false,
      `${t.app} 창을 못 찾았어요 (열린 창이 하나도 없으면 단축키·메뉴도 못 보내요: 앱을 다시 열고, 열기 창이 뜨면 그 안의 버튼을 쓰세요)`,
    );
  if (!(await ownerAway())) return done(false, `지브가 ${t.app}을(를) 쓰는 중이라 멈췄어요`, [], w.id);
  if (o.photos) before = await photo(e, w.id);
  for (const step of t.steps) {
    if (o.stopped()) return done(false, `도리방 "멈춰"로 멈췄어요 (${step} 전에)`, [], w.id);
    if (!(await ownerAway())) return done(false, `지브가 ${t.app}을(를) 쓰는 중이라 멈췄어요`, [], w.id);
    // A menu or shortcut may have opened a new window of the app: each step works in the app's current window.
    w = (await windowNow()) ?? w;
    const st = parseStep(step);
    const stale = st.kind === "press" ? await snapshotOf(e, w.id) : "";
    const ref = st.kind === "press" ? (findRef(stale, step) ?? (await frameRef(e, w.id, step))) : undefined;
    if (st.kind === "press" && !ref) return done(false, `"${step}" 버튼을 못 찾았어요`, [], w.id);
    // A press by name: a fresh reading may have the same control under another ref (Finder rebuilds its sidebar).
    const name = st.kind === "press" && !/^e\d+$/.test(step) ? step : undefined;
    const listNamed = async (read: () => Promise<string>): Promise<string[]> => {
      const snap = await read();
      return name ? refsNamed(snap, name) : [];
    };
    let tried: readonly string[] = [];
    for (;;) {
      let r: Reply;
      if (st.kind === "menu") r = await e.call("menus.select", { windowId: w.id, path: st.path });
      else if (st.kind === "key") r = await e.call("keyChord", { target: w.id, keys: st.keys });
      else {
        const pressed = await pressRef(e, w.id, ref ?? "", settle(o), listNamed, name, /finder/i.test(t.app));
        tried = pressed.tried;
        r = pressed.reply;
        // With the owner's grant a refused press is tried once in front, where the engine raises the window and
        // engages the app on the way; without it a -25206 is read as AX not permitted (mac-frame.ts), not as a control
        // action the engine can try again.
        if (r.error && axOffScreenDenied(r, false) && (await o.foregroundGrant?.()))
          r = await e.call("ax.perform", { ref, action: "AXPress", deliveryMode: "foreground" });
        if (r.error && axOffScreenDenied(r, false))
          return done(false, `"${step}" 못 눌렀어요: ${AX_PERMISSION_NOTE}`, [], w.id);
      }
      if (!r.error) break;
      // Safari > 설정… and 보기 > 개발자용 > … go through the Mac's own menu bar, and cmd+, opens Preferences: with
      // another window of the app behind the owner's front app the engine sends neither (BackgroundUnavailable),
      // or refuses the raise (ControlRequired; tested 2026-12-08). With the foreground grant it raises the target
      // window for this one step and puts the front window back.
      let raised = false;
      if (
        (severalWindows(r) || needsFront(r)) &&
        !outsideEveryWindow(st) &&
        st.kind !== "press" &&
        foregroundRetry(st)
      ) {
        raised = (await o.foregroundGrant?.()) ?? false;
        if (raised) {
          const f =
            st.kind === "menu"
              ? await e.call("menus.select", { windowId: w.id, path: st.path, deliveryMode: "foreground" })
              : await e.call("keyChord", { target: w.id, keys: st.keys, deliveryMode: "foreground" });
          if (!f.error) break;
          if (severalWindows(f)) return done(false, `"${step}" 못 했어요: ${SEVERAL_WINDOWS_NOTE}`, [], w.id);
          if (!owned(f) || waited >= o.maxWaits) return done(false, `"${step}" 못 했어요: ${refused(f)}`, [], w.id);
          waited++;
          await o.sleep(o.waitMs);
          continue;
        }
      }
      if (severalWindows(r)) {
        // The window's own close button lands where a chord or a menu cannot (see mac-frame.ts).
        const close = closesWindow(st) ? await frameRef(e, w.id, "창 닫기") : undefined;
        if (close && !(await pressRef(e, w.id, close, settle(o))).reply.error) break;
        return done(false, `"${step}" 못 했어요: ${SEVERAL_WINDOWS_NOTE}`, [], w.id);
      }
      if (needsFront(r)) return done(false, `"${step}" 못 했어요: ${FRONT_NEEDED_NOTE}`, [], w.id);
      // A press that no advertised action of the control could carry is not a wait for the owner: the next try is the
      // same. A -25206 of the last action also lands here: every retry the control and a fresh reading allowed failed.
      if (st.kind === "press" && !unsupported(r) && !owned(r)) {
        const why =
          tried.length > 0 && /AXError\(-?\d+\)/.test(r.error?.message ?? "")
            ? `AX 누르기가 안 먹어요(시도: ${tried.join(", ")}) - ${AX_PERMISSION_NOTE}`
            : refused(r);
        return done(false, `"${step}" 못 했어요: ${why}`, [], w.id);
      }
      if (!owned(r) || waited >= o.maxWaits) return done(false, `"${step}" 못 했어요: ${refused(r)}`, [], w.id);
      waited++;
      await o.sleep(o.waitMs);
    }
    // A menu or a shortcut can open a window or a sheet: the next step reads the screen after it has settled.
    if (st.kind !== "press") await o.sleep(Math.min(o.waitMs, 800));
  }
  const after = await snapshotOf(e, w.id);
  const ok = t.expect === undefined || showsValue(after, t.expect);
  return done(ok, ok ? "" : "결과가 기대와 달라요", shownValues(after), w.id);
};

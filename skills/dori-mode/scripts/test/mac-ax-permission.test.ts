import { expect, test } from "bun:test";

import { type ActResult, doAct } from "../src/mac-acts.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import { outsideEveryWindow } from "../src/mac-frame.ts";
import type { Win } from "../src/mac.ts";
import { type RunOpts, runTask } from "../src/mac-run.ts";

/**
 * What a press the Mac would not take tells the owner. AXError(-25211, kAXErrorAPIDisabled) is the permission, and only
 * it earns the permission note; AXError(-25206, kAXErrorActionUnsupported) says the control has no such action, so the
 * answer names the actions it does offer (mac-ax.ts already reads it so). 맥손 2026-12-11 pressed "e343" three times
 * on -25206.
 */
const WIN: Win = { id: "16", app: "Finder", title: "새삥", focused: false };
const VIEW = '- row "새삥" [ref=e343]\n  - cell [ref=e344]';
const AX_NOTE = "macOS의 손쉬운 사용 권한을 확인해 달라고";
const UNSUPPORTED = "액션 미지원";
const refusing = (code: number, cellActions: string[] = ["AXOpen"]) => {
  const pressed: string[] = [];
  const e: Engine = {
    call: (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
      if (method === "windows") return Promise.resolve({ result: [WIN] });
      if (method === "ax.snapshot") return Promise.resolve({ result: { text: VIEW } });
      if (method === "ax.node")
        return Promise.resolve({ result: { ref: String(params["ref"]), role: "cell", actions: cellActions } });
      if (method === "ax.query") return Promise.resolve({ result: [] });
      if (method === "ax.perform") {
        pressed.push(`${params["ref"]}/${params["action"]}${params["deliveryMode"] ? "-front" : ""}`);
        return Promise.resolve({ error: { code, message: `AX action failed (AXError(${code}))` } });
      }
      return Promise.resolve({ result: {} });
    },
    close: async () => undefined,
  };
  return { engine: e, pressed };
};
const opts = (over: Partial<RunOpts> = {}): RunOpts => ({
  stopped: () => false,
  sleep: async () => undefined,
  waitMs: 1,
  maxWaits: 3,
  photos: false,
  ...over,
});
const act = (engine: Engine, step: string): Promise<ActResult> =>
  doAct(
    engine,
    { do: "press", app: "Finder", step },
    {
      openApp: async () => undefined,
      hold: async () => undefined,
      wins: [WIN],
      shown: WIN,
      snapshot: VIEW,
      windows: async () => [],
      stopped: () => false,
      sleep: async () => undefined,
      waitMs: 1,
      maxWaits: 3,
      photos: false,
    },
  );

// -25206 does not say the Mac withheld a permission: it says the control has no such action. The owner hears which
// actions it does offer, and the same ref is not pressed again.
test("actions the control does not support (-25206) get no permission note, and the same ref is not pressed again", async () => {
  const cases: [(() => Promise<boolean>) | undefined, string[]][] = [
    [async () => false, ["e343/AXOpen"]],
    [async () => true, ["e343/AXOpen"]],
    [undefined, ["e343/AXOpen"]],
  ];
  for (const [grant, presses] of cases) {
    const { engine, pressed } = refusing(-25206);
    const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts(grant ? { foregroundGrant: grant } : {}));
    expect(r.ok).toBe(false);
    expect(pressed).toEqual(presses);
    expect(r.note).toContain(UNSUPPORTED);
    expect(r.note).not.toContain(AX_NOTE);
  }
});

// A granted press that died on the permission is tried once in front; without a grant (or never asked) it is not.
test("a press refused for lack of permission (-25211) is tried in front once, then says the permission", async () => {
  const cases: [(() => Promise<boolean>) | undefined, string[]][] = [
    [async () => false, ["e343/AXOpen"]],
    [async () => true, ["e343/AXOpen", "e343/AXPress-front"]],
    [undefined, ["e343/AXOpen"]],
  ];
  for (const [grant, presses] of cases) {
    const { engine, pressed } = refusing(-25211);
    const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts(grant ? { foregroundGrant: grant } : {}));
    expect(r.ok).toBe(false);
    expect(pressed).toEqual(presses);
    expect(r.note).toContain(AX_NOTE);
  }
});

// A -25204 (cannot complete, not retryable) is neither: no permission note, no note about unsupported actions.
test("a press refused as cannot complete (-25204) carries neither note", async () => {
  const { engine } = refusing(-25204);
  const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts());
  expect(r.ok).toBe(false);
  expect(r.note).not.toContain(AX_NOTE);
  expect(r.note).not.toContain(UNSUPPORTED);
});

// #83's retry keeps working: a device row opens by AXOpen, so the owner hears it was pressed, never any note.
test("a ladder that lands (AXOpen) never reaches a note", async () => {
  const pressed: string[] = [];
  const engine: Engine = {
    call: (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
      if (method === "windows") return Promise.resolve({ result: [WIN] });
      if (method === "ax.snapshot") return Promise.resolve({ result: { text: VIEW } });
      if (method === "ax.node")
        return Promise.resolve({ result: { ref: String(params["ref"]), role: "cell", actions: ["AXOpen"] } });
      if (method === "ax.query") return Promise.resolve({ result: [] });
      if (method === "ax.perform") {
        pressed.push(`${params["ref"]}/${params["action"]}`);
        return params["action"] === "AXOpen"
          ? Promise.resolve({ result: { openedSurfaces: ["window"] } })
          : Promise.resolve({ error: { code: -25206, message: "AXError(-25206)" } });
      }
      return Promise.resolve({ result: {} });
    },
    close: async () => undefined,
  };
  const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts());
  expect(r.ok).toBe(true);
  expect(pressed).toEqual(["e343/AXOpen"]);
});

// A press by ref (a control without a name) went around runTask and reported the raw AX error (맥손 2026-12-11).
test("a press by ref that dies on the permission says so in words, not the raw AX error", async () => {
  const r = await act(refusing(-25211).engine, "e343");
  expect(r.ok).toBe(false);
  expect(r.result).toContain(AX_NOTE);
});

test("the grant raise is skipped for the window's own frame buttons, and only for them", () => {
  expect(outsideEveryWindow({ kind: "press", name: "창 최소화" })).toBe(true);
  expect(outsideEveryWindow({ kind: "press", name: "새삥" })).toBe(false);
  expect(outsideEveryWindow({ kind: "key", keys: ["cmd", "w"] })).toBe(false);
});

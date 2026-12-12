import { expect, test } from "bun:test";

import { type ActResult, doAct } from "../src/mac-acts.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import { outsideEveryWindow } from "../src/mac-frame.ts";
import type { Win } from "../src/mac.ts";
import { type RunOpts, runTask } from "../src/mac-run.ts";

/**
 * Finder's sidebar device row: its cell lists only AXOpen (2026-12-11). Every action the press may try dies with
 * AXError(-25206) - here the one the engine gives when macOS never lets the press through - so once the ladder and its
 * rereading have failed, the owner hears that the Mac must grant access, and the same ref is not pressed again
 * (맥손 2026-12-11: "e343" 못 눌렀어요, three times in a row).
 */
const WIN: Win = { id: "16", app: "Finder", title: "새삥", focused: false };
const VIEW = '- row "새삥" [ref=e343]\n  - cell [ref=e344]';
const AX_NOTE = "macOS의 손쉬운 사용 권한을 확인해 달라고";
const noAxPermission = (cellActions: string[] = ["AXOpen"]) => {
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
        return Promise.resolve({ error: { code: -25206, message: "AXError(-25206)" } });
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

// A granted press is tried once in front after the ladder; without a grant (or never asked) nothing is pressed again.
test("a press whose AX actions all die on the permission is not pressed again by the same ref", async () => {
  const cases: [(() => Promise<boolean>) | undefined, string[]][] = [
    [async () => false, ["e343/AXOpen"]],
    [async () => true, ["e343/AXOpen", "e343/AXPress-front"]],
    [undefined, ["e343/AXOpen"]],
  ];
  for (const [grant, presses] of cases) {
    const { engine, pressed } = noAxPermission();
    const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts(grant ? { foregroundGrant: grant } : {}));
    expect(r.ok).toBe(false);
    expect(pressed).toEqual(presses);
    expect(r.note).toContain(AX_NOTE);
  }
});

// The permission note only comes after every retry: a control no action reached at all (a named row without actions).
test("every action of the control failing ends on the permission note, with no press by the ref alone", async () => {
  const { engine, pressed } = noAxPermission([]);
  const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts({ foregroundGrant: async () => true }));
  expect(r.ok).toBe(false);
  expect(pressed).toEqual(["e343/AXPress", "e343/AXPress-front"]);
  expect(r.note).toContain(AX_NOTE);
});

// #83's retry keeps working: a device row opens by AXOpen, so the owner hears it was pressed, never the permission note.
test("a reasoning ladder that lands (AXOpen) never reaches the permission note", async () => {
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

// A press by ref (a control without a name) was answered with the raw AX error (맥손 2026-12-11).
test("a press by ref that dies on the permission says so in words, not the raw AX error", async () => {
  const r = await act(noAxPermission().engine, "e343");
  expect(r.ok).toBe(false);
  expect(r.result).toContain(AX_NOTE);
});

test("the grant raise is skipped for the window's own frame buttons, and only for them", () => {
  expect(outsideEveryWindow({ kind: "press", name: "창 최소화" })).toBe(true);
  expect(outsideEveryWindow({ kind: "press", name: "새삥" })).toBe(false);
  expect(outsideEveryWindow({ kind: "key", keys: ["cmd", "w"] })).toBe(false);
});

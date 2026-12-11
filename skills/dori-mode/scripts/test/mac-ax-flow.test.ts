import { expect, test } from "bun:test";

import { doAct } from "../src/mac-acts.ts";
import type { Engine } from "../src/mac-engine.ts";
import { type RunOpts, runTask } from "../src/mac-run.ts";

const opts = (over: Partial<RunOpts> = {}): RunOpts => ({
  stopped: () => false,
  sleep: async () => undefined,
  waitMs: 1,
  maxWaits: 3,
  photos: false,
  ...over,
});

test("a runTask press by name rereads the window and finds the control under another ref", async () => {
  let snaps = 0;
  const tried: string[] = [];
  const engine: Engine = {
    call: async (method, params = {}) => {
      if (method === "windows") return { result: [{ id: "9", app: "Finder", title: "", focused: false }] };
      if (method === "menus.items") return { result: [] };
      if (method === "ax.snapshot") {
        snaps++;
        // The model's runTask reading is taken once before the press; the press then finds the control again.
        return { result: { text: `- button "새삥" [ref=${snaps < 2 ? "e12" : "e99"}]` } };
      }
      if (method === "ax.node")
        return String(params["ref"]) === "e12"
          ? { result: { ref: "e12", role: "cell", actions: ["AXOpen"] } }
          : { error: { code: -32001, message: "no node" } };
      if (method === "ax.query") return { result: [] };
      if (method === "ax.children") return { result: [] };
      if (method === "ax.perform") {
        tried.push(`${String(params["ref"])}/${String(params["action"])}`);
        if (String(params["ref"]) === "e99") return { result: {} };
        return {
          error: {
            code: -32005,
            message: `AX action '${String(params["action"])}' failed (AXError(-25204))`,
            data: { disposition: { delivery: "not_delivered", retry: "safe" } },
          },
        };
      }
      return { result: {} };
    },
    close: async () => undefined,
  };
  const r = await runTask(engine, { app: "Finder", steps: ["새삥"] }, opts());
  expect(r.note.trim()).toBe("");
  expect(r.ok).toBe(true);
  expect(tried).toEqual(["e12/AXOpen", "e99/AXPress"]);
});

test("doAct by ref whose row lost its ref finds the row again from an identically shaped reading", async () => {
  const reading = '- row [ref=e51]\n  - cell [ref=e52]: "새삥"';
  const tried: string[] = [];
  const engine: Engine = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "ax.node")
        return String(params["ref"]) === "e51"
          ? { result: { ref: "e51", role: "row" } }
          : String(params["ref"]) === "e52"
            ? { result: { ref: "e52", role: "cell", actions: ["AXOpen"] } }
            : { error: { code: -32001, message: "the ref is gone" } };
      if (method === "ax.snapshot") return { result: { text: reading } };
      if (method === "ax.query") return { result: [] };
      if (method === "ax.children") return { result: [] };
      if (method === "ax.perform") {
        tried.push(String(params["ref"]) + "/" + String(params["action"]));
        return String(params["ref"]) === "e51"
          ? { result: {} }
          : { error: { code: -32005, message: "AX action failed (AXError(-25202))", data: { code: "AxStaleRef" } } };
      }
      return { result: {} };
    },
    close: async () => undefined,
  } as Engine;
  const shown = { id: "77", app: "Finder", title: "최근 항목", focused: false };
  const r = await doAct(
    engine,
    { do: "press", app: "Finder", step: "e340" },
    {
      ...opts(),
      openApp: async () => undefined,
      hold: async () => undefined,
      wins: [shown],
      shown,
      snapshot: '- row [ref=e340]\n  - cell [ref=e341]: "새삥"',
      windows: async () => [shown],
    },
  );
  expect(r.result).toBe("눌렀음");
  expect(tried).toEqual(["e340/AXPress", "e51/AXPress"]);
});

test("doAct by ref does not swap a live ref for a name, and holds words that pay or delete", async () => {
  const tried: string[] = [];
  const held: string[] = [];
  const engine: Engine = {
    call: async (method, params = {}) => {
      if (method === "ax.node") return { result: { ref: String(params["ref"]), role: "button", actions: ["AXPress"] } };
      if (method === "ax.perform") {
        tried.push(String(params["ref"]) + "/" + String(params["action"]));
        return { result: {} };
      }
      return { result: {} };
    },
    close: async () => undefined,
  };
  const shown = { id: "77", app: "Finder", title: "", focused: false };
  const r = await doAct(
    engine,
    { do: "press", app: "Finder", step: "e10" },
    {
      ...opts(),
      openApp: async () => undefined,
      hold: async (t) => void held.push(t.steps.join(",")),
      wins: [shown],
      shown,
      snapshot: '- button "삭제" [ref=e10]',
      windows: async () => [shown],
    },
  );
  expect(r.result).toBe("승인 대기");
  expect(held).toEqual(["삭제"]);
  expect(tried).toEqual([]);
});

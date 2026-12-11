import { expect, test } from "bun:test";

import { AX_ACTIONS, notDone, pressable, pressRef } from "../src/mac-ax.ts";
import { sendOnly, sendsField } from "../src/mac.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";

const axError = (action: string, code: number): Reply => ({
  error: {
    code: -32005,
    message: `AX action '${action}' failed (AXError(${code}))`,
    data: { code: "AxActionFailed", disposition: { delivery: "not_delivered", retry: "safe" } },
  },
});
const cannotComplete = (action: string): Reply => axError(action, -25204);
const unsupported = (action: string): Reply => axError(action, -25206);
const landed = (opened = false): Reply => ({ result: { openedSurfaces: opened ? ["window"] : [] } });
type N = { ref: string; role: string; actions?: string[] | null; title?: string | null; description?: string | null };

const fake = (nodes: Record<string, N>, perform?: (ref: string, action: string) => Reply) => {
  const tried: string[] = [];
  const settled: number[] = [];
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
    if (method === "ax.node")
      return nodes[String(params["ref"])]
        ? { result: nodes[String(params["ref"])] }
        : { error: { code: -32001, message: "no node" } };
    if (method === "ax.children") return { result: [] };
    if (method === "ax.query") return { result: [] };
    if (method === "ax.perform") {
      tried.push(`${String(params["ref"])}/${String(params["action"])}`);
      return perform?.(String(params["ref"]), String(params["action"])) ?? landed();
    }
    return { result: {} };
  };
  const engine: Engine = { call, close: async () => undefined };
  return { engine, tried, settled, settle: async () => void settled.push(1) };
};

const DEVICE: N = { ref: "e340", role: "cell", actions: ["AXOpen"] };

test("a device row: AXOpen lands after AXPress says the control has no AXPress (-25206)", async () => {
  const f = fake({ e340: DEVICE }, (_ref, action) => (action === "AXOpen" ? landed(true) : unsupported(action)));
  const p = await pressRef(f.engine, "9", "e340", f.settle);
  expect(p.reply.error).toBeUndefined();
  expect(p.action).toBe("AXOpen");
  expect(f.tried).toEqual(["e340/AXOpen"]);
  expect(f.settled).toHaveLength(1);
});

test("AXConfirm for a text field is never sent, even when the field advertises it: no draft of the owner's goes out", async () => {
  expect(sendsField("key:return")).toBe(true);
  expect(sendOnly("보내기")).toBe(true);
  const field: N = { ref: "e5", role: "textfield", actions: ["AXPress", "AXConfirm", "AXConfirm"] };
  expect(pressable(field)).toEqual(["AXPress"]);
  for (const role of ["textarea", "securetextfield", "combobox", "searchfield"]) {
    expect(pressable({ ref: "e6", role, actions: ["AXPress", "AXConfirm", "AXOpen"] })).toEqual(["AXPress", "AXOpen"]);
  }
  const f = fake({ e5: field }, (_ref, action) => cannotComplete(action));
  const p = await pressRef(f.engine, "9", "e5", f.settle);
  expect(p.action).toBe("AXPress");
  expect(f.tried).toEqual(["e5/AXPress"]);
});

test("AXConfirm travels with AXPress on a control that is not an input; AXPick is never tried", async () => {
  expect(pressable({ ...DEVICE, actions: ["AXOpen", "AXConfirm", "AXPick"] })).toEqual(["AXOpen", "AXConfirm"]);
  expect(pressable({ ref: "e8", role: "button", actions: ["AXPress", "AXConfirm", "AXPick"] })).toEqual([
    "AXPress",
    "AXConfirm",
  ]);
  expect(pressable({ ref: "e2", role: "textfield", actions: ["AXPress", "AXConfirm"] })).toEqual(["AXPress"]);
  expect(pressable({ ref: "e3", role: "button", actions: ["AXPress", "AXConfirm"] }, true)).toEqual(["AXPress"]);
  expect(AX_ACTIONS).not.toContain("AXPick");
});

test("only -25204 is tried again; -25206 moves past the action it names, another refusal ends the press", async () => {
  expect(notDone(cannotComplete("AXOpen"))).toBe(true);
  expect(notDone(unsupported("AXOpen"))).toBe(false);
  const f = fake({ e7: { ref: "e7", role: "cell", actions: ["AXOpen", "AXConfirm"] } }, (_r, a) =>
    a === "AXOpen" ? unsupported(a) : landed(),
  );
  expect((await pressRef(f.engine, "9", "e7", f.settle)).action).toBe("AXOpen");
  expect(f.tried).toEqual(["e7/AXOpen"]);
  const unsure: Reply = {
    error: {
      code: -32010,
      message: "input may have gone through",
      data: { code: "DeliveryUncertain", disposition: { delivery: "delivery_uncertain", retry: "unsafe" } },
    },
  };
  const u = fake({ e2: { ref: "e2", role: "button", actions: ["AXPress", "AXOpen"] } }, () => unsure);
  expect((await pressRef(u.engine, "9", "e2", u.settle)).reply).toEqual(unsure);
  expect(u.tried).toEqual(["e2/AXPress"]);
});

const f0 = (): N => ({ ref: "e34", role: "cell", actions: ["AXOpen"] });
const f9 = (): N => ({ ref: "e399", role: "cell", actions: ["AXOpen"] });
test("when no action lands, the control is found again by name and the ladder runs on the new reading", async () => {
  const f = fake({ e34: f0(), e399: f9() }, (_r, a) => (a === "AXOpen" ? cannotComplete(a) : landed()));
  let calls = 0;
  const p = await pressRef(f.engine, "9", "e34", f.settle, async () => (++calls === 1 ? "e399" : undefined));
  expect(calls).toBeGreaterThanOrEqual(1);
  expect(p.reply.error?.message).toBe("nothing to press");
  expect(f.tried).toEqual(["e34/AXOpen", "e399/AXOpen"]);
});

test("only a control the engine answers for with actions goes up the ladder", async () => {
  const f = fake({ e5: { ref: "e5", role: "cell", actions: null } }, (_r, a) =>
    a === "AXPress" ? landed() : unsupported(a),
  );
  await pressRef(f.engine, "9", "e5", f.settle);
  expect(f.tried).toEqual(["e5/AXPress"]);
  const g = fake({ e6: { ref: "e6", role: "cell", actions: ["AXPress"] } }, (_r, a) =>
    a === "AXPress" ? landed() : unsupported(a),
  );
  expect((await pressRef(g.engine, "9", "e6", g.settle)).reply.error).toBeUndefined();
});

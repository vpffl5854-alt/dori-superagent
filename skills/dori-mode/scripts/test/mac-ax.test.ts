import { expect, test } from "bun:test";

import { AX_ACTIONS, notDone, pressable, pressRef, unsupported } from "../src/mac-ax.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";

const axError = (action: string, code: number, data: Record<string, unknown> = {}): Reply => ({
  error: { code: -32005, message: `AX action '${action}' failed (AXError(${code}))`, data },
});
const noAction = (action: string): Reply => axError(action, -25206, { code: "AxActionFailed" });
const cannotComplete = (action: string): Reply => axError(action, -25204, { code: "AxActionFailed" });
const cannotCompleteSafe = (action: string): Reply =>
  axError(action, -25204, { code: "AxActionFailed", disposition: { delivery: "not_delivered", retry: "safe" } });
const landed = (opened = false): Reply => ({ result: { openedSurfaces: opened ? ["window"] : [] } });
type N = { ref: string; role: string; actions?: string[] | null; title?: string | null; description?: string | null };

const fake = (nodes: Record<string, N>, perform?: (ref: string, action: string) => Reply, reading = "") => {
  const tried: string[] = [];
  const settled: number[] = [];
  const queried: string[] = [];
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
    if (method === "ax.snapshot") return { result: { text: reading } };
    if (method === "ax.node")
      return nodes[String(params["ref"])]
        ? { result: nodes[String(params["ref"])] }
        : { error: { code: -32001, message: "no node" } };
    if (method === "ax.children") return { result: [] };
    if (method === "ax.query") {
      queried.push(String((params["query"] as { role?: string } | undefined)?.role));
      return { result: [] };
    }
    if (method === "ax.perform") {
      tried.push(`${String(params["ref"])}/${String(params["action"])}`);
      return perform?.(String(params["ref"]), String(params["action"])) ?? landed();
    }
    return { result: {} };
  };
  const engine: Engine = { call, close: async () => undefined };
  return { engine, tried, settled, queried, settle: async () => void settled.push(1) };
};

const DEVICE: N = { ref: "e340", role: "cell", actions: ["AXOpen"] };

test("a device row: AXOpen lands after AXPress says the control has no AXPress (-25206)", async () => {
  const f = fake({ e340: DEVICE }, (_ref, action) => (action === "AXOpen" ? landed(true) : noAction(action)));
  const p = await pressRef(f.engine, "w", "e340", f.settle);
  expect(p.reply.error).toBeUndefined();
  expect(p.action).toBe("AXOpen");
  expect(p.tried).toEqual(["AXOpen"]);
  expect(f.settled).toHaveLength(1);
});

test("the ladder's order is kept even when the control lists its actions in another order", async () => {
  const reversed: N = { ref: "e1", role: "cell", actions: ["AXConfirm", "AXPress", "AXOpen"] };
  expect(pressable(reversed)).toEqual(["AXPress", "AXOpen", "AXConfirm"]);
  const f = fake({ e1: reversed }, (_r, a) => (a === "AXPress" ? landed() : noAction(a)));
  const p = await pressRef(f.engine, "w", "e1", f.settle);
  expect(p.action).toBe("AXPress");
  expect(f.tried).toEqual(["e1/AXPress"]);
});

test("a bare -25204 is not repeated: the press stops there and reports the action it sent", async () => {
  expect(notDone(cannotComplete("AXOpen"))).toBe(false);
  expect(notDone(cannotCompleteSafe("AXOpen"))).toBe(true);
  expect(unsupported(noAction("AXOpen"))).toBe(true);
  const f = fake({ e7: { ref: "e7", role: "cell", actions: ["AXOpen", "AXConfirm"] } }, (_r, a) => cannotComplete(a));
  const p = await pressRef(f.engine, "w", "e7", f.settle);
  expect(p.action).toBe("AXOpen");
  expect(p.tried).toEqual(["AXOpen"]);
  const safe = fake({ e7: { ref: "e7", role: "cell", actions: ["AXOpen", "AXConfirm"] } }, (_r, a) =>
    a === "AXOpen" ? cannotCompleteSafe(a) : landed(),
  );
  expect((await pressRef(safe.engine, "w", "e7", safe.settle)).action).toBe("AXConfirm");
  expect(safe.tried).toEqual(["e7/AXOpen", "e7/AXConfirm"]);
});

test("AXConfirm is never sent to a text field: its role alone stops the ladder there", async () => {
  const field: N = { ref: "e5", role: "textfield", actions: ["AXPress", "AXConfirm"] };
  const f = fake({ e5: field }, (_r, a) => noAction(a));
  await pressRef(f.engine, "w", "e5", f.settle);
  expect(f.tried).toEqual(["e5/AXPress"]);
  const shownText = fake(
    { e6: { ref: "e6", role: "cell", actions: ["AXPress", "AXConfirm"] } },
    (_r, a) => noAction(a),
    '- textfield "메시지" [ref=e6]',
  );
  await pressRef(shownText.engine, "w", "e6", shownText.settle);
  expect(shownText.tried).toEqual(["e6/AXPress"]);
});

test("AXConfirm travels with AXPress on a control that is not an input; AXPick is never on the ladder", async () => {
  expect(pressable({ ...DEVICE, actions: ["AXOpen", "AXConfirm", "AXPick"] })).toEqual(["AXOpen", "AXConfirm"]);
  expect(pressable({ ref: "e8", role: "button", actions: ["AXPress", "AXConfirm", "AXPick"] })).toEqual([
    "AXPress",
    "AXConfirm",
  ]);
  expect(AX_ACTIONS).not.toContain("AXPick");
});

test("a delivery that may have gone through ends the press at once", async () => {
  const unsure: Reply = {
    error: {
      code: -32010,
      message: "input may have gone through",
      data: { code: "DeliveryUncertain", disposition: { delivery: "delivery_uncertain", retry: "unsafe" } },
    },
  };
  const f = fake({ e2: { ref: "e2", role: "button", actions: ["AXPress", "AXOpen"] } }, () => unsure);
  expect((await pressRef(f.engine, "w", "e2", f.settle)).reply).toEqual(unsure);
  expect(f.tried).toEqual(["e2/AXPress"]);
});

test("when no action lands, the caller's again() finds the same control in a fresh reading", async () => {
  const f = fake(
    {
      e34: { ref: "e34", role: "cell", actions: ["AXOpen"] },
      e399: { ref: "e399", role: "cell", actions: ["AXOpen"] },
    },
    (_r, a) => (a === "AXOpen" ? cannotCompleteSafe(a) : landed()),
  );
  let calls = 0;
  const p = await pressRef(f.engine, "w", "e34", f.settle, async (read) => {
    expect(await read()).toBe("");
    return ++calls === 1 ? "e399" : undefined;
  });
  expect(p.reply.error?.message).toContain("AXError(-25204)");
  expect(f.tried).toEqual(["e34/AXOpen", "e399/AXOpen"]);
});

test("a control the engine answers for with nothing on the ladder still gets AXPress", async () => {
  const f = fake({ e5: { ref: "e5", role: "cell", actions: ["AXShowMenu"] } }, (_r, a) =>
    a === "AXPress" ? landed() : noAction(a),
  );
  expect((await pressRef(f.engine, "w", "e5", f.settle)).action).toBe("AXPress");
  expect(f.tried).toEqual(["e5/AXPress"]);
});

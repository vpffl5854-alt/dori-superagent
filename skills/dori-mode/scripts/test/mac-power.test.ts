import { describe, expect, test } from "bun:test";
import { type PowerDeps, power, powerOk } from "../src/mac-power.ts";

const deps = (codes: Record<string, number>, pw?: string, stopAfter = Infinity) => {
  const calls: string[] = [];
  const records: string[] = [];
  let checks = 0;
  const asked: string[] = [];
  const sudoed: { pw: string; argv: readonly string[] }[] = [];
  const d: PowerDeps = {
    run: async (argv) => {
      calls.push(argv.join(" "));
      const key = Object.keys(codes).find((k) => argv.join(" ").includes(k));
      const code = (key && codes[key]) || 0;
      return { code, out: "", err: code ? "refused" : "" };
    },
    askPassword: async (why) => {
      asked.push(why);
      return pw;
    },
    sudo: async (p, argv) => {
      sudoed.push({ pw: p, argv });
      return { code: 0, err: "" };
    },
    stopped: () => ++checks > stopAfter,
    record: (line) => records.push(line),
  };
  return { d, calls, asked, sudoed, records };
};

describe("mac power", () => {
  test("shutdown goes through System Events first and asks nothing when it works", async () => {
    const t = deps({});
    expect(await power("shutdown", t.d)).toBe("MAC_SHUTDOWN_NOW system-events");
    expect(t.calls).toEqual(['osascript -e tell application "System Events" to shut down']);
    expect(t.asked).toEqual([]);
  });

  test("restart uses the restart verb", async () => {
    const t = deps({});
    expect(await power("restart", t.d)).toBe("MAC_RESTART_NOW system-events");
    expect(t.calls[0]).toContain('"System Events" to restart');
  });

  test("System Events refused and no sudo ticket: asks 🔐 and pipes the password into sudo", async () => {
    const t = deps({ "System Events": 1, "sudo -n": 1 }, "pw1");
    expect(await power("restart", t.d)).toBe("MAC_RESTART_NOW sudo");
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toContain("재부팅");
    expect(t.sudoed).toEqual([{ pw: "pw1", argv: ["shutdown", "-r", "now"] }]);
    expect(t.calls.join("\n")).not.toContain("pw1");
  });

  test("a passwordless sudo ticket is used before asking", async () => {
    const t = deps({ "System Events": 1 });
    expect(await power("shutdown", t.d)).toBe("MAC_SHUTDOWN_NOW sudo-n");
    expect(t.asked).toEqual([]);
  });

  test("no password in time: nothing runs", async () => {
    const t = deps({ "System Events": 1, "sudo -n": 1 });
    expect(await power("shutdown", t.d)).toBe("MAC_SHUTDOWN_NO_PASSWORD");
    expect(t.sudoed).toEqual([]);
  });

  test("sleep and usage", async () => {
    expect(await power("sleep", deps({}).d)).toBe("MAC_SLEEP_NOW");
    expect(await power("nap", deps({}).d)).toContain("usage");
  });

  test("the owner's 멈춰 before anything runs: nothing runs, and it is recorded", async () => {
    const t = deps({}, undefined, 0);
    expect(await power("shutdown", t.d)).toBe("MAC_SHUTDOWN_STOPPED");
    expect(t.calls).toEqual([]);
    expect(t.records[0]).toContain("MAC_SHUTDOWN_STOPPED");
  });

  test("멈춰 while the 🔐 password was awaited: sudo never runs", async () => {
    const t = deps({ "System Events": 1, "sudo -n": 1 }, "pw1", 3);
    expect(await power("restart", t.d)).toBe("MAC_RESTART_STOPPED");
    expect(t.asked).toHaveLength(1);
    expect(t.sudoed).toEqual([]);
  });

  test("a failed sleep leaves a receipt", async () => {
    const t = deps({ pmset: 1 });
    expect(await power("sleep", t.d)).toContain("MAC_SLEEP_FAILED rc=1");
    expect(t.records).toHaveLength(1);
    expect(t.records[0]).toContain("MAC_SLEEP_FAILED");
  });

  test("only a power-off that went out counts as success for the exit code", () => {
    for (const ok of ["MAC_SHUTDOWN_NOW system-events", "MAC_RESTART_NOW sudo", "MAC_SLEEP_NOW"])
      expect(powerOk(ok)).toBe(true);
    for (const bad of [
      "MAC_RESTART_STOPPED",
      "MAC_SHUTDOWN_NO_PASSWORD",
      "MAC_RESTART_SUDO_FAILED rc=1 x",
      "MAC_SLEEP_FAILED rc=1",
      "usage: dori-skill mac power sleep|restart|shutdown",
    ])
      expect(powerOk(bad)).toBe(false);
  });
});

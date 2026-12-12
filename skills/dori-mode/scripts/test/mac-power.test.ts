import { describe, expect, test } from "bun:test";
import { isPowerJob, type PowerDeps, power, powerOk, powerSay } from "../src/mac-power.ts";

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

  test("a receipt that cannot be written does not undo a power-off that went out", async () => {
    const t = deps({});
    const d = {
      ...t.d,
      record: () => {
        throw new Error("disk full");
      },
    };
    expect(await power("shutdown", d)).toBe("MAC_SHUTDOWN_NOW system-events");
  });

  test("sudo's own words stay out of the result line", async () => {
    const t = deps({ "System Events": 1, "sudo -n": 1 }, "pw1");
    const d = { ...t.d, sudo: async () => ({ code: 1, err: "Sorry, try again. pw-ish text" }) };
    expect(await power("restart", d)).toBe("MAC_RESTART_SUDO_FAILED rc=1");
  });

  test("a queued job is told apart, and 도리방 hears only what did not go out", () => {
    expect(isPowerJob({ id: "1", goal: "mac power shutdown", send: true, power: "shutdown" })).toBe(true);
    expect(isPowerJob({ id: "1", goal: "계산기 열어", send: true })).toBe(false);
    expect(powerSay("MAC_SHUTDOWN_NOW system-events")).toBeUndefined();
    expect(powerSay("MAC_SHUTDOWN_STOPPED")).toBe("멈춰서 맥을 안 껐어요");
    expect(powerSay("MAC_RESTART_NO_PASSWORD")).toBe("암호가 안 와서 맥을 안 껐어요");
    expect(powerSay("MAC_SLEEP_FAILED rc=1")).toContain("못 껐어요");
  });
});

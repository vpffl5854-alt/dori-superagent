/** restartAll against a fake launchctl and a fake 맥손 tab: what is left out, what is stuck, and when 맥손 is left alone. */
import { expect, test } from "bun:test";
import { join } from "node:path";

import { defaultConfig } from "../src/config.ts";
import { type RestartIo, restartAll } from "../src/deploy-restart.ts";
import type { Ran } from "../src/run.ts";

const ok = (out = ""): Ran => ({ code: 0, out, err: "" });
const no = (code = 1): Ran => ({ code, out: "", err: "" });

/** A Mac: `labels` maps a service to "ok" (restarts, keeps running), "gone" (113), "off" (disabled) or "dies". */
const mac = (o: {
  keepAlive?: string;
  noPlist?: boolean;
  labels: Record<string, string>;
  tab?: "up" | "bare" | "none";
  busy?: boolean;
  hand?: "ok" | "off";
  comesBack?: boolean;
  backAfterMs?: number;
  survives?: boolean;
  kickMs?: number;
  /** What `tab.close` + `tab.new` do: bring the tab back on a new pid, or fail the way the app does when it cannot. */
  reopen?: "ok" | "fail";
}) => {
  const ran: string[][] = [];
  let tab = o.tab !== "none";
  let serving = o.tab === "up";
  let pid = 100;
  let tabsOpened = 0;
  let loopRuns = 0;
  let stale: boolean | undefined;
  let clock = 0;
  const kicks: number[] = [];
  const io: RestartIo = {
    run: async (argv) => {
      ran.push([...argv]);
      const [cmd, sub] = argv;
      const label = (argv.at(-1) ?? "").split("/").pop() ?? "";
      if (cmd === "launchctl" && sub === "print-disabled")
        return ok(`"com.dori.off" => disabled${o.hand === "off" ? '\n"com.dori.mac-hand" => disabled' : ""}`);
      if (cmd === "launchctl" && sub === "kickstart" && label === "com.dori.mac-hand") {
        kicks.push(clock);
        clock += o.kickMs ?? 0;
        // A restart is a new pid; a serve that "survives" keeps the old one, so the old-pid check still sees it.
        if (o.comesBack !== false && clock >= (o.backAfterMs ?? 0) && !o.survives) {
          tab = true;
          pid++;
        }
        return ok();
      }
      if (cmd === "launchctl" && sub === "kickstart")
        return ["ok", "dies", "loops"].includes(o.labels[label] ?? "") ? ok() : no(5);
      if (cmd === "launchctl" && sub === "print" && label === "com.dori.mac-hand") return ok("state = not running");
      if (cmd === "launchctl" && sub === "print")
        return o.labels[label] === "gone"
          ? no(113)
          : o.labels[label] === "ok"
            ? ok("state = running\nruns = 3")
            : o.labels[label] === "loops"
              ? ok(`state = running\nruns = ${++loopRuns}`)
              : ok("state = not running");
      if (cmd === "plutil" && argv.includes("-lint")) return o.noPlist ? no() : ok();
      if (cmd === "plutil") return argv.includes("raw") ? ok(o.keepAlive ?? "true") : ok();
      if (cmd === "pgrep") return tab && serving ? ok(String(pid)) : no();
      if (cmd === "pkill") {
        if (o.survives) return ok();
        tab = false;
        serving = false;
        return ok();
      }
      return ok();
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    macTab: async () => {
      if (o.reopen === "fail") throw new Error("herdr-app tab.new: no 슈퍼도리 space");
      tab = true;
      serving = true;
      pid++;
      tabsOpened++;
    },
    macWorking: () => o.busy === true,
    macTabs: async () => (tab ? [{ id: "tb", name: "맥손" }] : []),
    macStale: (s) => {
      stale = s;
    },
  };
  return { io, ran, kicks, stale: () => stale, macTabs: () => tabsOpened };
};

const cfg = defaultConfig("/tmp/dori-test-home");

test("a service this Mac lacks or the owner disabled is left out; one that does not stay up is stuck", async () => {
  const m = mac({
    labels: { "com.dori.a": "ok", "com.dori.gone": "gone", "com.dori.off": "off", "com.dori.dies": "dies" },
  });
  expect(await restartAll(cfg, ["com.dori.a", "com.dori.gone", "com.dori.off", "com.dori.dies"], m.io)).toEqual([
    "com.dori.dies",
  ]);
});

test("a 맥손 tab that is up is stopped and brought back on the new code", async () => {
  const m = mac({ labels: {}, tab: "up" });
  expect(await restartAll(cfg, [], m.io)).toEqual([]);
  expect(m.ran.some((a) => a[0] === "pkill")).toBe(false);
  expect(m.stale()).toBe(false);
});

test("a 맥손 tab running a job is never killed: it stays on the old code and is marked so", async () => {
  const m = mac({ labels: {}, tab: "up", busy: true });
  expect(await restartAll(cfg, [], m.io)).toEqual([]);
  expect(m.ran.some((a) => a[0] === "pkill")).toBe(false);
  expect(m.stale()).toBe(true);
});

// mac-hand is a 300 s one-shot, so its "print" is non-zero most of the time; that must not skip the tab reopen.
// With the tab reopened the restart stands on the tab alone; only a reopen that fails leaves it stuck.
test("a 맥손 tab is reopened even with mac-hand off, and the stale mark cleared", async () => {
  const m = mac({ labels: {}, tab: "up", hand: "off" });
  expect(await restartAll(cfg, [], m.io)).toEqual([]);
  expect(m.macTabs()).toBe(1);
  expect(m.ran.some((a) => a[0] === "pkill")).toBe(false);
  expect(m.stale()).toBe(false);
});

test("a 맥손 tab that does not come back is stuck, with the app's reason", async () => {
  // With this PR the tab is closed and reopened directly; a tab that does not answer comes from that reopen failing, and
  // the app's own words are what the stuck line carries. Reopening is attempted first: a tab this closes is needed to
  // start the serve the fallback would otherwise bring (upstream #50).
  const m = mac({ labels: {}, tab: "up", reopen: "fail", survives: true });
  expect(await restartAll(cfg, [], m.io)).toEqual([
    "mac serve (맥손 탭: 옛 serve 가 안 꺼짐): herdr-app tab.new: no 슈퍼도리 space",
  ]);
  expect(m.ran.some((a) => a[0] === "launchctl" && a[1] === "kickstart")).toBe(true);
});

test("an old serve that outlives the stop is named alongside the reopen that failed", async () => {
  // The app's reason would be lost in a bare "opt serve" line, so restartMac's own diagnosis (old serve alive / no new
  // serve) comes first and the reason follows it.
  const m = mac({ labels: {}, tab: "up", survives: true, reopen: "fail", comesBack: false });
  expect(await restartAll(cfg, [], m.io)).toEqual([
    "mac serve (맥손 탭: 옛 serve 가 안 꺼짐): herdr-app tab.new: no 슈퍼도리 space",
  ]);
  expect(m.stale()).toBe(true);
});

test("a restarted serve is seen through its own pids, and the suite holds no real HOME path of its own", () => {
  // The 2026-12-07 fake pgrep left a grandchild holding stdout open, so run()'s Response(p.stdout) never ended and the
  // new-pid loop hung. restartMac now waits on the pid list only; the fake keeps a grandchild running here and the
  // restart still answers, and no spawn may name the real HOME's herdr-app (that closed a live tab on 2026-12-07).
  const real = join(process.env["HOME"] ?? "", ".local/bin/herdr-app");
  const m = mac({ labels: {}, tab: "up" });
  return restartAll(cfg, [], m.io).then(() => {
    expect(m.ran.map((a) => a.join(" ")).some((s) => s.includes(real))).toBe(false);
    expect(m.ran.some((a) => a[0] === "pgrep")).toBe(true);
    expect(m.stale()).toBe(false);
  });
});

test("a 맥손 tab that needs a new tab (back only after 150s) still comes back: kickstart every 30s, up to 4 minutes", async () => {
  const m = mac({ labels: {}, tab: "up", backAfterMs: 150_000 });
  expect(await restartAll(cfg, [], m.io)).toEqual([]);
  expect(m.stale()).toBe(false);
  const gaps = m.kicks.slice(1).map((t, i) => t - (m.kicks[i] ?? 0));
  expect(gaps.every((g) => g === 30_000)).toBe(true);
});

test("a 맥손 tab that never comes back is given up after 4 minutes of wall-clock time, even if launchctl itself is slow to answer", async () => {
  // The reopen fails and the old serve outlives the stop, so mac-hand's kickstarts are the fallback this test measures.
  const m = mac({ labels: {}, tab: "up", reopen: "fail", survives: true, kickMs: 20_000 });
  expect(await restartAll(cfg, [], m.io)).toEqual([
    "mac serve (맥손 탭: 옛 serve 가 안 꺼짐): herdr-app tab.new: no 슈퍼도리 space",
  ]);
  const gaps = m.kicks.slice(1).map((t, i) => t - (m.kicks[i] ?? 0));
  // Dropping the closed tab and kicking again is mac-hand's road, so at most one kickstart per 30 s of wall-clock time.
  expect(gaps.every((g) => g >= 30_000)).toBe(true);
});

// What mac-hand answers when the tab's shell is still there (logs/mac-hand.log, 852aa25 deploy): it types into a tab
// that already exists, so it can never start a new serve, however many times it is kicked. The tab exists and no serve
// runs (tab: "bare"), so the restart must reopen through macTab, never kickstart mac-hand.
test("a 맥손 tab left as a bare shell is reopened through macTab, not answered by mac-hand", async () => {
  const m = mac({ labels: {}, tab: "bare" });
  expect(await restartAll(cfg, [], m.io)).toEqual([]);
  expect(m.macTabs()).toBe(1);
  expect(m.ran.some((a) => a[0] === "pkill")).toBe(false);
  expect(m.ran.some((a) => a[0] === "launchctl" && a[1] === "kickstart")).toBe(false);
});

test("no 맥손 tab on this Mac: nothing to restart, nothing stuck", async () => {
  const m = mac({ labels: {}, tab: "none" });
  expect(await restartAll(cfg, [], m.io)).toEqual([]);
  expect(m.stale()).toBe(false);
});

test("an interval job (KeepAlive false) that ran and exited after the restart is not stuck", async () => {
  const m = mac({ labels: { "com.dori.dies": "dies" }, keepAlive: "false" });
  expect(await restartAll(cfg, ["com.dori.dies"], m.io)).toEqual([]);
});

test("a service that keeps restarting on the new code (crash loop) is stuck, not up", async () => {
  const m = mac({ labels: { "com.dori.loops": "loops" } });
  expect(await restartAll(cfg, ["com.dori.loops"], m.io)).toEqual(["com.dori.loops (계속 다시 켜짐)"]);
});

test("a service whose plist cannot be read must still be seen running", async () => {
  const m = mac({ labels: { "com.dori.dies": "dies" }, noPlist: true });
  expect(await restartAll(cfg, ["com.dori.dies"], m.io)).toEqual(["com.dori.dies"]);
});

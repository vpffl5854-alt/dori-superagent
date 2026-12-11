/**
 * The real 맥손-tab restart against stub `herdr-app`/`launchctl`/`pgrep`/`pkill` on PATH and a temp HOME, so the app's
 * argv (space id, `--argv`) and restartMac's no-serve branch are driven as they run, not mirrored by a fake.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultConfig } from "../src/config.ts";
import { macStalePath, type RestartIo } from "../src/deploy-restart.ts";
import { restartAll } from "../src/deploy-restart.ts";
import { MAC_SPACE, macTab, macTabs, serveArgs, tabNewArgs } from "../src/mac-tab.ts";
import { run } from "../src/run.ts";

const SPACE_ID = "sp1dori";
const roots: string[] = [];
const saved = { HOME: process.env["HOME"], PATH: process.env["PATH"], NODE_ENV: process.env["NODE_ENV"] };
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// restartMac's waits are real seconds on the Mac (20 x 500 ms, then 9 x 10 s). The stubs answer instantly, so the waits
// are not what these cases test: the rig injects a sleep that returns, the same seam launchctl and the app come through.
// The clock the rig sleeps on: fake milliseconds, so a 90 s kickstart wait is instant and still measured.
let clock = 0;
const rigIo = (closeTries = 20): RestartIo => ({
  run: (argv, opts) => run(argv, { ...opts, env: process.env }),
  sleep: async (ms) => {
    clock += ms;
  },
  now: () => clock,
  macWorking: () => false,
  macTabs: () => macTabs(MAC_SPACE),
  macTab: () => macTab(async () => undefined, closeTries),
  macStale: (stale) =>
    stale ? writeFileSync(macStalePath(cfg), new Date().toISOString()) : rmSync(macStalePath(cfg), { force: true }),
});

/** A HOME with a stub Herdr and the launchd/pgrep tools under it; `state` says how many 맥손 tabs exist and serve. */
const fakeMac = (o: { tabs: number; closeRemoves: number }) => {
  const home = mkdtempSync(join(tmpdir(), "dori-machome-"));
  roots.push(home);
  const bin = join(home, "bin");
  const stateDir = join(home, "state");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  mkdirSync(bin);
  mkdirSync(stateDir);
  mkdirSync(join(home, "dori-superagent", "skills", "dori-mode", "scripts", "src"), { recursive: true });
  const state = join(stateDir, "herdr.json");
  const calls = join(stateDir, "calls.log");
  writeFileSync(state, JSON.stringify({ tabs: o.tabs, closeRemoves: o.closeRemoves }));
  writeFileSync(calls, "");
  writeFileSync(
    join(home, ".local", "bin", "herdr-app"),
    `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const [, , command, ...rest] = process.argv;
const at = (flag) => { const i = rest.indexOf(flag); return i === -1 ? undefined : rest[i + 1]; };
appendFileSync(${JSON.stringify(calls)}, JSON.stringify([command, ...rest]) + "\\n");
const s = JSON.parse(readFileSync(${JSON.stringify(state)}, "utf8"));
if (command === "ls") {
  const tabs = Array.from({ length: s.tabs }, (_, i) => ({ id: "tb1mac" + i, name: "맥손", terminals: [{ terminal: "t15" }] }));
  console.log(JSON.stringify({ spaces: [{ id: ${JSON.stringify(SPACE_ID)}, name: "슈퍼도리", tabs }] }));
} else if (command === "do" && rest[0] === "tab.close") {
  s.tabs = Math.max(0, s.tabs - s.closeRemoves);
} else if (command === "do" && rest[0] === "tab.new") {
  s.tabs += 1;
  s.opened = { space: at("--space"), name: at("--name"), folder: at("--folder"), argv: at("--argv") };
}
writeFileSync(${JSON.stringify(state)}, JSON.stringify(s));
`,
  );
  chmodSync(join(home, ".local", "bin", "herdr-app"), 0o755);
  const tool = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  tool("launchctl", 'case "$1" in print-disabled) exit 0 ;; *) exit 0 ;; esac');
  // Answers only for the stub app's own tab, so a real `mac serve` (or this test's argv, which contains the pattern) is
  // never seen: pgrep must not report the runner as the serve.
  tool("pgrep", `if grep -q '"opened"' ${JSON.stringify(state)}; then echo 4242; exit 0; fi; exit 1`);
  tool("pkill", "exit 0");
  // The serve is started with `hc send` into the new page, as ops/host/mac-hand does; the stub records the text.
  tool("hc", `printf '%s\\n' "$*" >> ${JSON.stringify(join(stateDir, "hc.log"))}`);
  // startServe looks for hc at $HOME/.local/bin/hc, the same place ops/host/mac-hand does.
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(join(home, ".local", "bin", "hc"), readFileSync(join(bin, "hc")));
  chmodSync(join(home, ".local", "bin", "hc"), 0o755);
  for (const name of ["launchctl", "pgrep", "pkill", "hc"]) expect(existsSync(join(bin, name))).toBe(true);
  process.env["HOME"] = home;
  process.env["PATH"] = `${bin}:/usr/bin:/bin`;
  // The guard that refuses a real home is exercised here for real: the rig runs as the test runner does.
  process.env["NODE_ENV"] = "test";
  const read = () => JSON.parse(readFileSync(state, "utf8")) as { tabs: number; opened?: Record<string, string> };
  const log = () =>
    readFileSync(calls, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as string[]);
  const restorePath = () => {
    if (saved.PATH === undefined) delete process.env["PATH"];
    else process.env["PATH"] = saved.PATH;
  };
  return { home, read, log, restorePath };
};

const cfg = defaultConfig(join(mkdtempSync(join(tmpdir(), "dori-herdr-state-")), "state"));

// M1: the 852aa25 deploy left a bare-shell 맥손 tab and no serve; skipping on "no serve" dropped the stale mark and
// never reopened the tab, so 맥손 머리 then found no tab at all. A tab present means it is reopened.
test("a 맥손 tab with no serve is closed and reopened on the new code, and the stale mark is cleared", async () => {
  const m = fakeMac({ tabs: 1, closeRemoves: 1 });
  try {
    expect(await restartAll(cfg, [], rigIo())).toEqual([]);
  } finally {
    m.restorePath();
  }
  const opened = m.read().opened;
  expect(opened).toBeDefined();
  // M2: the app is handed the space id (not the name) and the serve as argv, never a bare --task shell.
  expect(opened?.["space"]).toBe(SPACE_ID);
  expect(opened?.["name"]).toBe("맥손");
  expect(opened?.["folder"]).toBe(join(m.home, ".dori-superagent"));
  // HIGH (2026-12-10): no agent argv, and the serve is started in the page; a shell page alone serves nothing.
  expect(opened?.["argv"]).toBeUndefined();
  // The app's terminal id is checked first; `send` types into a t<digits> terminal and nothing else (2026-12-10 review).
  expect(readFileSync(join(m.home, "state", "hc.log"), "utf8").trim()).toBe("send -- t15 dori-skill mac serve");
  expect(m.read().tabs).toBe(1);
  expect(existsSync(join(cfg.stateDir, "mac", "stale"))).toBe(false);
  expect(m.log().some((a) => a[0] === "pkill")).toBe(false);
});

// LOW: a tab that survives a few close tries is still reopened (later tries can close it), and the new page answers.
test("a 맥손 tab that survives its first close tries is still reopened instead of being given up", async () => {
  const m = fakeMac({ tabs: 1, closeRemoves: 1 });
  try {
    expect(await restartAll(cfg, [], rigIo(3))).toEqual([]);
  } finally {
    m.restorePath();
  }
  expect(m.read().opened).toBeDefined();
  expect(m.read().tabs).toBe(1);
  expect(existsSync(join(cfg.stateDir, "mac", "stale"))).toBe(false);
});

test("with the app unreachable the 맥손 check is skipped and said, not counted as a failure", async () => {
  const m = fakeMac({ tabs: 1, closeRemoves: 1 });
  // No herdr-app under this HOME: the app is closed, so nothing can be reopened and nothing was proven either way.
  rmSync(join(m.home, ".local", "bin", "herdr-app"), { force: true });
  const skipped: string[] = [];
  const io = { ...rigIo(), macTabs: () => macTabs(MAC_SPACE), macTab: () => macTab(async () => undefined, 2) };
  try {
    expect(await restartAll(cfg, [], io, [], skipped)).toEqual([]);
    // Skipped, not passed: the stale mark stays, so 맥손 머리 does not run on code the restart never proved (2026-12-10).
    expect(existsSync(join(cfg.stateDir, "mac", "stale"))).toBe(true);
  } finally {
    m.restorePath();
  }
  expect(skipped.length).toBe(1);
});

test("the page the serve is typed into gets only SHELL variables, never the deploy's secrets", () => {
  const plan = serveArgs("t15", {
    HOME: "/h",
    PATH: "/bin",
    DORI_SLACK_TOKEN: "x",
    DORI_VAULT: "y",
    HC_TERMINAL_ID: "t1",
  });
  if ("refused" in plan) throw new Error(plan.refused);
  expect(Object.keys(plan.env).sort()).toEqual(["HOME", "PATH"]);
});

// The serve start's argv and environment are built as data, so the review's two rules are asserted without a real
// spawn: only a t<digits> terminal is typed into a shell, and the deploy's own Herdr terminal never goes along.
test("the serve start types into a t<digits> terminal only, after '--', without the deploy's Herdr terminal", () => {
  const env = { HOME: "/h", PATH: "/bin", HC_TERMINAL_ID: "t1", HC_SCOPE: "s" };
  const ok = serveArgs("t15", env);
  // The page's shell is not a login shell, so the tool dirs are put on PATH here; without them the serve dies with
  // "command not found" while the restart reports success (2026-12-10 review).
  expect(ok).toEqual({
    argv: ["/h/.local/bin/hc", "send", "--", "t15", "dori-skill mac serve"],
    env: { HOME: "/h", PATH: "/h/.bun/bin:/h/.local/bin:/bin" },
  });
  // A shell fragment, an empty name, a leading letter and a trailing newline all fail the same plain shape.
  for (const bad of ["; rm -rf /", "$(id)", "", "x1", "t1\n"]) {
    expect("refused" in serveArgs(bad, env)).toBe(true);
  }
});

test("no 맥손 tab and no serve: nothing to restart, nothing stuck", async () => {
  const m = fakeMac({ tabs: 0, closeRemoves: 0 });
  try {
    expect(await restartAll(cfg, [], rigIo())).toEqual([]);
  } finally {
    m.restorePath();
  }
  expect(m.read().opened).toBeUndefined();
  // The tab list is read once (to know there is no tab); nothing else is asked of the app.
  expect(m.log()).toEqual([["ls"]]);
});

test("tab.new args carry the resolved space id and the folder; the serve is started in the page, not as an agent argv", () => {
  const args = tabNewArgs(SPACE_ID, "/h/.dori-superagent");
  expect(args[args.indexOf("--space") + 1]).toBe(SPACE_ID);
  expect(args[args.indexOf("--name") + 1]).toBe("맥손");
  expect(args[args.indexOf("--folder") + 1]).toBe("/h/.dori-superagent");
  // `argv` names an agent and `task` its first message; a shell page would serve nothing (2026-12-10 review, HIGH).
  expect(args).not.toContain("--argv");
  expect(args).not.toContain("--task");
});

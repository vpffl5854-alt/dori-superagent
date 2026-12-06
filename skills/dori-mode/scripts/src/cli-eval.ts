/**
 * dori eval [--only A,B]: run the live scenarios now and print one line each (exit 1 on any fail).
 * dori deploy [--force] [--no-eval]: take the deploy branch into the live checkout only if the scenarios pass, else put
 * the previous commit back (deploy-gate.ts). The restarted services come from `liveEval.restart` in the config.
 */
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sendCmd } from "./browser-bridge.ts";
import { type Command, die } from "./cli-context.ts";
import type { DoriConfig } from "./config.ts";
import { deploy } from "./deploy-gate.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { type EvalDeps, evalLine, evalSettings, runEval, waitFor } from "./live-eval.ts";
import { SCENARIOS, SHARES_SAFARI } from "./live-eval-scenarios.ts";
import { cfgOf } from "./fixer-places.ts";
import { enqueue, isStopped, macDir, newId } from "./mac-jobs.ts";
import { run } from "./run.ts";
import { takeLock } from "../../../../src/inbox-lock.ts";

type DeployConfig = {
  /** Default: the fixer's `live`/`remote`/`branch` (`fixer-places.ts`), so both name the same checkout. */
  readonly liveRepo?: string;
  readonly deployBranch?: string;
  readonly liveEval?: { readonly remote?: string; readonly restart?: readonly string[]; readonly settleMs?: number };
};

/** Long-running services that load the live code once at start, so they must be restarted to run the new code. */
const RESTART = [
  "com.dori.superagent-discord",
  "com.dori.superagent-bridge",
  "com.dori.dorichat",
  "com.dori.browser-bridge",
  "com.dori.duty",
  "com.dori.watchdog",
  "com.dori.er",
];

/** The 맥손 job's reply hook: it is handed `… [--photo F] "<text>"`, and the last argument (the answer) lands in `out`. */
export const replyInto = (out: string): string[] => ["/bin/bash", "-c", 'printf "%s" "${@: -1}" > "$0"', out];

/** One label after `kickstart -k`: restarted, left out (this Mac lacks it or the owner disabled it), or stuck. */
export const classifyRestart = (
  label: string,
  kickCode: number,
  printCode: number,
  disabledList: string,
): "restarted" | "left-out" | "stuck" => {
  if (kickCode === 0) return "restarted";
  if (printCode === 113) return "left-out";
  return new RegExp(`"${label.replace(/\./g, "\\.")}" => (true|disabled)`).test(disabledList) ? "left-out" : "stuck";
};

const stateIn = (config: DoriConfig) => {
  const dir = join(config.stateDir, "eval");
  mkdirSync(dir, { recursive: true });
  return {
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined),
    // The kept Discord webhook is a credential: owner-only, like the other tokens.
    write: (name: string, v: string) => writeFileSync(join(dir, name), v, { mode: 0o600 }),
  };
};

const realDeps = (config: DoriConfig): EvalDeps => {
  const state = stateIn(config);
  const deps: EvalDeps = {
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }),
    now: () => Date.now(),
    sleep: (ms) => Bun.sleep(ms),
    secret: async (name) => {
      if (name.startsWith("env:")) return process.env[name.slice(4)] || undefined;
      if (!name.startsWith("keychain:"))
        return existsSync(name) ? readFileSync(name, "utf8").trim() || undefined : undefined;
      const r = await run(["security", "find-generic-password", "-s", name.slice(9), "-w"], { timeoutMs: 10_000 });
      return r.code === 0 && r.out ? r.out : undefined;
    },
    browser: (op, args) => sendCmd(config, { op: op as never, args }),
    macJob: async (goal, budgetMs) => {
      const id = newId();
      const out = join(config.stateDir, "eval", `mac-${id}.txt`);
      // The answer comes back through the job's own reply hook: the last argument it is handed is the answer text.
      enqueue(config, { id, goal, send: false, reply: replyInto(out) });
      const text = await waitFor(deps, budgetMs, 5_000, async () =>
        existsSync(out) ? readFileSync(out, "utf8") : undefined,
      );
      rmSync(out, { force: true });
      return text;
    },
    forgetBotBudget: (channel, author) => {
      const path = join(config.stateDir, "discord-bot-replies.json");
      try {
        const counts = JSON.parse(readFileSync(path, "utf8")) as Record<string, Record<string, number>>;
        if (counts[channel]?.[author] === undefined) return;
        delete counts[channel][author];
        writeFileSync(path, JSON.stringify(counts, null, 1));
      } catch {
        // no budget file yet: nothing to clear
      }
    },
    macBlocked: async () => {
      if (isStopped(config)) return "멈춤 스위치가 켜져 있어요(dori-skill mac resume)";
      if (macWorking(config)) return "맥손이 다른 일을 하는 중이에요";
      const queued = readdirSync(macDir(config, "queue")).filter((f) => f.endsWith(".json")).length;
      if (queued) return `맥손 줄에 다른 일이 ${queued}개 있어요`;
      const serving = await run(["pgrep", "-f", "mac serve"], { timeoutMs: 10_000 });
      return serving.code === 0 ? undefined : "맥손 탭(mac serve)이 안 떠 있어요";
    },
    state,
  };
  return deps;
};

const tell = async (config: DoriConfig, text: string): Promise<void> => {
  const bot = dorichatBot(config);
  console.log(text);
  if (bot?.cfg.chatId) await bot.tg.send({ chatId: bot.cfg.chatId }, `[회귀 시험] ${text}`).catch(() => undefined);
};

const pick = (only: string | undefined) => {
  if (!only) return SCENARIOS;
  const names = only
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
  if (!names.length) die("--only needs scenario names");
  const bad = names.filter((n) => !Object.hasOwn(SCENARIOS, n));
  if (bad.length) die(`unknown scenario ${bad.join(", ")} (have: ${Object.keys(SCENARIOS).join(", ")})`);
  return Object.fromEntries(names.map((n) => [n, SCENARIOS[n] as (typeof SCENARIOS)[string]]));
};

const evalCmd: Command = async ({ opt, config }) => {
  const results = await runEval(realDeps(config), evalSettings(config), pick(opt("only")), SHARES_SAFARI);
  for (const r of results) console.log(evalLine(r));
  // Same rule as the deploy gate: a fail, or nothing that passed, is not a green check.
  if (!results.some((r) => r.status === "pass")) console.log("통과한 시험이 하나도 없어요(확인 못 함)");
  if (results.some((r) => r.status === "fail") || !results.some((r) => r.status === "pass")) process.exitCode = 1;
};

/** True while `mac serve` runs a job: its marker names the serving pid, and that pid is still alive. */
const macWorking = (config: DoriConfig): boolean => {
  try {
    const pid = Number(readFileSync(macDir(config, "working"), "utf8").split(" ")[0]);
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const keptAlive = async (label: string): Promise<boolean> => {
  const plist = join(process.env["HOME"] ?? "", "Library/LaunchAgents", `${label}.plist`);
  return (await run(["plutil", "-extract", "KeepAlive", "xml1", "-o", "-", plist], { timeoutMs: 10_000 })).code === 0;
};

const alive = async (target: string): Promise<boolean> => {
  const p = await run(["launchctl", "print", target], { timeoutMs: 10_000 });
  return p.code === 0 && /state = running/.test(p.out);
};

/**
 * Restarts each service and checks it is running again; one this Mac does not have (launchctl 113) is left out, not
 * counted as failed. A service the gate restarted that is not up afterwards is a failure.
 */
const restartAll = async (config: DoriConfig, labels: readonly string[]): Promise<string[]> => {
  const uid = process.getuid?.() ?? 501;
  const stuck: string[] = [];
  const restarted: string[] = [];
  const disabled = (await run(["launchctl", "print-disabled", `gui/${uid}`], { timeoutMs: 10_000 })).out;
  for (const label of labels) {
    const target = `gui/${uid}/${label}`;
    const k = await run(["launchctl", "kickstart", "-k", target], { timeoutMs: 30_000 });
    const printed = k.code === 0 ? 0 : (await run(["launchctl", "print", target], { timeoutMs: 10_000 })).code;
    const kind = classifyRestart(label, k.code, printed, disabled);
    if (kind === "restarted") restarted.push(label);
    if (kind === "stuck") stuck.push(label);
  }
  // 맥손's queue runs in a terminal tab (`mac serve`), not launchd. A job it is running is waited for (up to 10 minutes),
  // then the tab is stopped and com.dori.mac-hand asked, until it is back on the new code.
  // A job 맥손 is running is waited for (up to 10 minutes) and never killed: if it is still going, the tab is left
  // on the old code and 맥손 머리 skips ("다른 일을 하는 중") rather than losing the owner's job.
  for (let i = 0; i < 120 && macWorking(config); i++) await Bun.sleep(5_000);
  if (macWorking(config)) {
    await Bun.sleep(5_000);
    for (const label of restarted)
      if ((await keptAlive(label)) && !(await alive(`gui/${uid}/${label}`))) stuck.push(label);
    return stuck;
  }
  const up = async () => (await run(["pgrep", "-f", "src/cli.ts mac serve"], { timeoutMs: 10_000 })).code === 0;
  // Only a tab that was up and does not come back is a failure; a Mac without the tab lets 맥손 머리 skip instead.
  const wasUp = await up();
  await run(["pkill", "-f", "src/cli.ts mac serve"], { timeoutMs: 10_000 });
  for (let i = 0; i < 20 && (await up()); i++) await Bun.sleep(500);
  let macUp = false;
  for (let i = 0; i < 9 && wasUp && !macUp; i++) {
    await run(["launchctl", "kickstart", `gui/${uid}/com.dori.mac-hand`], { timeoutMs: 30_000 });
    await Bun.sleep(10_000);
    macUp = await up();
  }
  if (wasUp && !macUp) stuck.push("mac serve (맥손 탭)");
  await Bun.sleep(5_000);
  // Only a job launchd keeps alive must be running now; an interval job that ran and exited is fine.
  for (const label of restarted)
    if ((await keptAlive(label)) && !(await alive(`gui/${uid}/${label}`))) stuck.push(label);
  return stuck;
};

/** `bun install` in the live checkout and the skill, as the upstream sync does after a merge. */
const installIn = async (live: string): Promise<string | undefined> => {
  for (const cwd of [live, join(live, "skills/dori-mode/scripts")]) {
    const r = await run(["bun", "install", "--frozen-lockfile"], { cwd, timeoutMs: 600_000 });
    if (r.code !== 0) return `${cwd}: ${(r.err || r.out).slice(-160)}`;
  }
  return undefined;
};

/** Runs this same deploy as its own session, detached from the caller: the lead pane stays free to answer the room
 * scenarios, and a restart of the caller's own service (the 도리방 listener) cannot take the deploy down with it. */
const startInBackground = (config: DoriConfig): void => {
  const log = join(dirname(config.stateDir), "logs", "deploy.log");
  mkdirSync(dirname(log), { recursive: true });
  const fd = openSync(log, "a");
  const args = process.argv.slice(1).filter((a) => a !== "--background");
  const p = Bun.spawn([process.execPath, ...args], { stdio: ["ignore", fd, fd], detached: true, env: process.env });
  p.unref();
  console.log(`DEPLOY_STARTED pid ${p.pid} (결과는 도리방으로, 기록 ${log})`);
};

const deployCmd: Command = async ({ values, config }) => {
  if (values["background"] === true) return startInBackground(config);
  const c = config as DeployConfig;
  const fx = cfgOf(config);
  const lockPath = join(config.stateDir, "eval", "deploy.lock");
  mkdirSync(join(config.stateDir, "eval"), { recursive: true });
  try {
    const r = await deploy(
      {
        git: (args) => run(["git", "-C", c.liveRepo ?? fx.live, ...args], { timeoutMs: 120_000 }),
        restart: () => restartAll(config, c.liveEval?.restart ?? RESTART),
        install: () => installIn(c.liveRepo ?? fx.live),
        settle: () => Bun.sleep(c.liveEval?.settleMs ?? 20_000),
        evaluate: () => runEval(realDeps(config), evalSettings(config), SCENARIOS, SHARES_SAFARI),
        tell: (text) => tell(config, text),
        state: stateIn(config),
        // A deploy holds it for its whole check (tens of minutes); one left by a dead run is taken over after 2 hours.
        lock: () => takeLock(lockPath, Date.now(), 2 * 3_600_000),
        pause: (ms) => Bun.sleep(ms),
      },
      {
        remote: c.liveEval?.remote ?? fx.remote,
        branch: c.deployBranch ?? fx.branch,
        force: values["force"] === true,
        evaluate: values["no-eval"] !== true,
      },
    );
    console.log(`DEPLOY ${r.outcome} ${r.from.slice(0, 7)} -> ${r.to.slice(0, 7)}`);
    if (r.outcome !== "nothing" && r.outcome !== "deployed") process.exitCode = 1;
  } catch (e) {
    // Run in the background by the fixer, an error here would otherwise reach only a log file.
    await tell(config, `[배포] 배포 중 오류로 멈췄어요: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400));
    process.exitCode = 1;
  }
};

export const evalCommands: Readonly<Record<string, Command>> = { eval: evalCmd, deploy: deployCmd };

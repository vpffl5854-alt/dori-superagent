/**
 * dori eval [--only A,B]: run the live scenarios now and print one line each (exit 1 on any fail).
 * dori deploy [--force] [--no-eval]: take the deploy branch into the live checkout only if the scenarios pass, else put
 * the previous commit back (deploy-gate.ts). The restarted services come from `liveEval.restart` in the config.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sendCmd } from "./browser-bridge.ts";
import { type Command, die } from "./cli-context.ts";
import type { DoriConfig } from "./config.ts";
import { deploy } from "./deploy-gate.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { type EvalDeps, evalLine, evalSettings, runEval, waitFor } from "./live-eval.ts";
import { SCENARIOS } from "./live-eval-scenarios.ts";
import { enqueue, newId } from "./mac-jobs.ts";
import { run } from "./run.ts";

type DeployConfig = {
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

const stateIn = (config: DoriConfig) => {
  const dir = join(config.stateDir, "eval");
  mkdirSync(dir, { recursive: true });
  return {
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined),
    write: (name: string, v: string) => writeFileSync(join(dir, name), v),
  };
};

const realDeps = (config: DoriConfig): EvalDeps => {
  const state = stateIn(config);
  const deps: EvalDeps = {
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }),
    now: () => Date.now(),
    sleep: (ms) => Bun.sleep(ms),
    secret: async (name) => {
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
      enqueue(config, { id, goal, send: false, reply: ["/bin/bash", "-c", 'printf "%s" "${@: -1}" > "$0"', out] });
      const text = await waitFor(deps, budgetMs, 5_000, async () =>
        existsSync(out) ? readFileSync(out, "utf8") : undefined,
      );
      rmSync(out, { force: true });
      return text;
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
  const names = only.split(",").map((n) => n.trim());
  const bad = names.filter((n) => !(n in SCENARIOS));
  if (bad.length) die(`unknown scenario ${bad.join(", ")} (have: ${Object.keys(SCENARIOS).join(", ")})`);
  return Object.fromEntries(names.map((n) => [n, SCENARIOS[n] as (typeof SCENARIOS)[string]]));
};

const evalCmd: Command = async ({ opt, config }) => {
  const results = await runEval(realDeps(config), evalSettings(config), pick(opt("only")));
  for (const r of results) console.log(evalLine(r));
  if (results.some((r) => r.status === "fail")) process.exitCode = 1;
};

const deployCmd: Command = async ({ values, config }) => {
  const c = config as DeployConfig;
  const live = c.liveRepo ?? die("no liveRepo in the config");
  const restartList = c.liveEval?.restart ?? RESTART;
  const uid = process.getuid?.() ?? 501;
  const r = await deploy(
    {
      git: (args) => run(["git", "-C", live, ...args], { timeoutMs: 120_000 }),
      restart: async () => {
        const stuck: string[] = [];
        for (const label of restartList) {
          const k = await run(["launchctl", "kickstart", "-k", `gui/${uid}/${label}`], { timeoutMs: 30_000 });
          if (k.code !== 0) stuck.push(label);
        }
        return stuck;
      },
      settle: () => Bun.sleep(c.liveEval?.settleMs ?? 20_000),
      evaluate: () => runEval(realDeps(config), evalSettings(config), SCENARIOS),
      tell: (text) => tell(config, text),
      state: stateIn(config),
    },
    {
      remote: c.liveEval?.remote ?? "mine",
      branch: c.deployBranch ?? die("no deployBranch in the config"),
      force: values["force"] === true,
      evaluate: values["no-eval"] !== true,
    },
  );
  console.log(`DEPLOY ${r.outcome} ${r.from.slice(0, 7)} -> ${r.to.slice(0, 7)}`);
  if (r.outcome !== "nothing" && r.outcome !== "deployed") process.exitCode = 1;
};

export const evalCommands: Readonly<Record<string, Command>> = { eval: evalCmd, deploy: deployCmd };

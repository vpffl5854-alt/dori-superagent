/**
 * dori eval [--only A,B]: run the live scenarios now and print one line each (exit 1 on any fail).
 * dori deploy [--force] [--no-eval]: take the deploy branch into the live checkout only if the scenarios pass, else put
 * the previous commit back (deploy-gate.ts). The restarted services come from `liveEval.restart` in the config.
 */
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sendCmd } from "./browser-bridge.ts";
import { type Command, die } from "./cli-context.ts";
import type { DoriConfig } from "./config.ts";
import { deploy } from "./deploy-gate.ts";
import { deployTell } from "./deploy-tell.ts";
import { type EvalDeps, evalLine, evalSettings, runEval } from "./live-eval.ts";
import { DEPLOY_SCENARIOS, SCENARIOS, SHARES_SAFARI } from "./live-eval-scenarios.ts";
import { installIn, restartAll } from "./deploy-restart.ts";
import { cfgOf } from "./fixer-places.ts";
import { macBlocked, macJob, macsonSide } from "./eval-macson.ts";
import { run } from "./run.ts";
import { takeLock } from "../../../../src/inbox-lock.ts";
import { readSecretPath } from "../../../../src/vault.ts";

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
  "com.dori.doritalk-mac",
];

const stateIn = (config: DoriConfig) => {
  const dir = join(config.stateDir, "eval");
  mkdirSync(dir, { recursive: true });
  const path = (name: string) => join(dir, name);
  return {
    read: (name: string) => (existsSync(path(name)) ? readFileSync(path(name), "utf8") : undefined),
    // The kept Discord webhook is a credential: owner-only, like the other tokens.
    write: (name: string, v: string) => writeFileSync(path(name), v, { mode: 0o600 }),
  };
};

const readSecret = async (name: string): Promise<string | undefined> => {
  if (name.startsWith("env:")) return process.env[name.slice(4)] || undefined;
  if (!name.startsWith("keychain:")) return readSecretPath(name);
  const r = await run(["security", "find-generic-password", "-s", name.slice(9), "-w"], { timeoutMs: 10_000 });
  return r.code === 0 && r.out ? r.out : undefined;
};

const realDeps = (config: DoriConfig): EvalDeps => {
  const state = stateIn(config);
  const deps: EvalDeps = {
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }),
    now: () => Date.now(),
    random: () => Math.random(),
    sleep: (ms) => Bun.sleep(ms),
    // A token file is read the way its service reads it: keychain dori-<name> first (dori vault), then the file.
    secret: readSecret,
    browser: (op, args) => sendCmd(config, { op: op as never, args }),
    macJob: (goal, budgetMs) => macJob(config, deps, goal, budgetMs),
    serviceUp: async (label) => {
      const p = await run(["launchctl", "print", `gui/${process.getuid?.() ?? 501}/${label}`], { timeoutMs: 10_000 });
      return p.code === 0 && /state = running/.test(p.out);
    },
    forgetBotBudget: (channel, author) => {
      const path = join(config.stateDir, "discord-bot-replies.json");
      try {
        const counts = JSON.parse(readFileSync(path, "utf8")) as Record<string, Record<string, number>>;
        if (counts[channel]?.[author] === undefined) return;
        delete counts[channel][author];
        // Whole-file swap, so the Discord process never reads half a file.
        writeFileSync(`${path}.eval`, JSON.stringify(counts, null, 1));
        renameSync(`${path}.eval`, path);
      } catch {
        // no budget file yet: nothing to clear
      }
    },
    macBlocked: () => macBlocked(config),
    state,
  };
  return deps;
};

/** The scenarios to run, by name (`--only A,B`), or all of them. */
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

const evalCmd: Command = async ({ opt, values, config }) => {
  for (const flag of ["force", "no-eval"]) if (values[flag] !== undefined) die(`--${flag} belongs to deploy, not eval`);
  const results = await runEval(realDeps(config), evalSettings(config), pick(opt("only")), SHARES_SAFARI);
  for (const r of results) console.log(evalLine(r));
  // Same rule as the deploy gate: a fail, or nothing that passed, is not a green check.
  if (!results.some((r) => r.status === "pass")) console.log("통과한 시험이 하나도 없어요(확인 못 함)");
  if (results.some((r) => r.status === "fail") || !results.some((r) => r.status === "pass")) process.exitCode = 1;
};

/** A boolean flag is on for `--background` and for the paired value parseArgs leaves in strict:false mode. */
export const flagOn = (v: string | boolean | (string | boolean)[] | undefined): boolean => v === true || v === "true";

/** `deploy`'s flags: strict:false parseArgs hands a boolean over as "true", so `=== true` read `--force` as off (review, HIGH). */
export const deployOptions = (
  values: Readonly<Record<string, string | boolean | (string | boolean)[] | undefined>>,
  c: DeployConfig,
  fx: { readonly remote: string; readonly branch: string },
): { readonly remote: string; readonly branch: string; readonly force: boolean; readonly evaluate: boolean } => ({
  remote: c.liveEval?.remote ?? fx.remote,
  branch: c.deployBranch ?? fx.branch,
  force: flagOn(values["force"]),
  evaluate: !flagOn(values["no-eval"]),
});

/** The command line to run this same deploy again in the foreground: everything after the runtime, minus `--background`. */
export const backgroundArgv = (argv: readonly string[]): string[] => argv.slice(1).filter((a) => a !== "--background");

/** Runs this same deploy as its own session, detached from the caller: the lead pane stays free to answer the room
 * scenarios, and a restart of the caller's own service (the 도리방 listener) cannot take the deploy down with it. */
const lockFile = (config: DoriConfig) => join(config.stateDir, "eval", "deploy.lock");
const startInBackground = (config: DoriConfig): void => {
  // A deploy already running answers now, instead of a second one queueing behind it for up to an hour.
  try {
    const held = JSON.parse(readFileSync(lockFile(config), "utf8")) as { pid?: number };
    if (held.pid) {
      process.kill(held.pid, 0);
      console.log(
        `DEPLOY_BUSY pid ${held.pid}: 이미 배포가 돌고 있어요(그 결과는 되돌림·확인 필요만 도리방으로, 나머지는 리드에게)`,
      );
      process.exitCode = 1;
      return;
    }
  } catch {
    // no lock, or its holder is gone: start
  }
  const log = join(dirname(config.stateDir), "logs", "deploy.log");
  mkdirSync(dirname(log), { recursive: true });
  const fd = openSync(log, "a");
  const args = backgroundArgv(process.argv);
  let child: ReturnType<typeof Bun.spawn>;
  try {
    // Only the spawn is guarded: a throw after the child is up is not a failure to start, and its exit code matters to
    // the fixer (startDeploy).
    // From the state folder: the caller's folder (a closed lane's worktree) may already be gone.
    child = Bun.spawn([process.execPath, ...args], {
      stdio: ["ignore", fd, fd],
      detached: true,
      env: process.env,
      cwd: config.stateDir,
    });
  } catch (e) {
    console.log(`DEPLOY_NOT_STARTED ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
    return;
  }
  child.unref();
  console.log(
    `DEPLOY_STARTED pid ${child.pid} (되돌림·확인 필요만 도리방으로, 나머지는 리드 받은편지함으로; 기록 ${log})`,
  );
};

const deployCmd: Command = async ({ values, config }) => {
  if (values["only"] !== undefined) die("--only belongs to eval: deploy always runs its own scenarios");
  if (flagOn(values["background"])) return startInBackground(config);
  const c = config as DeployConfig;
  const fx = cfgOf(config);
  const lockPath = lockFile(config);
  const leftOut: string[] = [];
  const skipMac: string[] = [];
  mkdirSync(join(config.stateDir, "eval"), { recursive: true });
  const side = macsonSide(config);
  try {
    const r = await deploy(
      {
        git: (args) => run(["git", "-C", c.liveRepo ?? fx.live, ...args], { timeoutMs: 120_000 }),
        restart: () => {
          leftOut.length = 0;
          skipMac.length = 0;
          return restartAll(config, c.liveEval?.restart ?? RESTART, undefined, leftOut, skipMac);
        },
        leftOut: () => leftOut,
        restartSkipped: () => skipMac,
        install: () => installIn(c.liveRepo ?? fx.live),
        settle: () => Bun.sleep(c.liveEval?.settleMs ?? 20_000),
        evaluate: () => runEval(realDeps(config), evalSettings(config), DEPLOY_SCENARIOS, SHARES_SAFARI),
        tell: (t) => deployTell(config, t),
        state: stateIn(config),
        // Tens of minutes per check; a lock left by a dead run is taken over after 2 hours.
        lock: () => takeLock(lockPath, Date.now(), 2 * 3_600_000),
        pause: (ms) => Bun.sleep(ms),
        ...(side ? { side } : {}),
      },
      deployOptions(values as Record<string, string | boolean | (string | boolean)[] | undefined>, c, fx),
    );
    console.log(`DEPLOY ${r.outcome} ${r.from.slice(0, 7)} -> ${r.to.slice(0, 7)}`);
    if (r.outcome !== "nothing" && r.outcome !== "deployed") process.exitCode = 1;
  } catch (e) {
    // Run in the background by the fixer, an error here would otherwise reach only a log file.
    const why = `배포 중 오류로 멈췄어요: ${e instanceof Error ? e.message : String(e)}`;
    await deployTell(config, { outcome: "error", text: `[배포] ${why}`.slice(0, 400) }).catch(() => undefined);
    process.exitCode = 1;
  }
};

export const evalCommands: Readonly<Record<string, Command>> = { eval: evalCmd, deploy: deployCmd };

import type { Exec } from "../../../../src/runtime/exec.ts";
import { HcRuntime } from "../../../../src/runtime/hc/index.ts";
import { HerdrRuntime } from "../../../../src/runtime/herdr/index.ts";
import { OmoHostRuntime } from "../../../../src/runtime/omo-host/index.ts";
import { Runtimes } from "../../../../src/runtime/registry.ts";
import { type RuntimeChoice, readRuntimeChoice } from "../../../../src/runtime/select.ts";
import type { RuntimeKind, SessionRuntime } from "../../../../src/runtime/types.ts";
import { configPath, type DoriConfig } from "./config.ts";

export type Ran = { readonly code: number; readonly out: string; readonly err: string };
export type RunOptions = { readonly cwd?: string; readonly timeoutMs?: number; readonly preserveOutput?: boolean };
export type Runner = (argv: readonly string[], opts?: RunOptions) => Promise<Ran>;

/** How long a killed command's pipes may keep draining before the runner returns with what it already has. */
const KILL_GRACE_MS = 200;

/** Reads a pipe chunk by chunk, so what arrived is readable even if the pipe never ends. */
const collect = (stream: ReadableStream<Uint8Array>) => {
  const chunks: Uint8Array[] = [];
  const done = (async () => {
    try {
      for await (const c of stream) chunks.push(c);
    } catch {
      // a pipe torn down by the kill ends the read; what arrived so far is kept
    }
  })();
  return { done, text: () => Buffer.concat(chunks).toString("utf8") };
};

/** Kills the command and everything it forked: a timed command runs in its own process group. */
const killTree = (p: ReturnType<typeof Bun.spawn>): void => {
  try {
    process.kill(-p.pid, "SIGKILL");
  } catch {
    p.kill("SIGKILL");
  }
};

/**
 * A budget bounds the whole command, not only the process spawned: a timed command gets its own process group, and when
 * the budget runs out the group is killed, so a forked grandchild (a shell's `curl`, `bun run ci`'s test workers) can
 * neither keep running after the caller moved on nor hold the pipes open and stall the caller past its budget.
 */
export const run: Runner = async (argv, opts = {}) => {
  const budget = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : undefined;
  let p: ReturnType<typeof Bun.spawn>;
  try {
    p = Bun.spawn([...argv], {
      stdout: "pipe",
      stderr: "pipe",
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(budget ? { detached: true } : {}),
    });
  } catch (e) {
    return { code: 127, out: "", err: e instanceof Error ? e.message : String(e) };
  }
  const out = collect(p.stdout as ReadableStream<Uint8Array>);
  const err = collect(p.stderr as ReadableStream<Uint8Array>);
  let timedOut = false;
  let onKill = (): void => undefined;
  const killed = new Promise<void>((resolve) => {
    onKill = resolve;
  });
  const timer = budget
    ? setTimeout(() => {
        timedOut = true;
        killTree(p);
        onKill();
      }, budget)
    : undefined;
  const code = await p.exited;
  // Until the pipes end the budget still runs: a grandchild left holding them dies with the group when it is spent. One
  // that left the group (its own setsid) is not waited for past a short grace; what arrived by then is returned.
  await Promise.race([Promise.all([out.done, err.done]), killed.then(() => Bun.sleep(KILL_GRACE_MS))]);
  clearTimeout(timer);
  const shape = (text: string): string => (opts.preserveOutput ? text : text.trim());
  if (timedOut) return { code: 124, out: shape(out.text()), err: "killed by SIGKILL (timeout)" };
  return { code, out: shape(out.text()), err: err.text().trim() };
};

export type Clock = { readonly now: () => number; readonly sleep: (ms: number) => Promise<void> };
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => Bun.sleep(ms) };

export const iso = (clock: Clock): string => new Date(clock.now()).toISOString();

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The runtimes of one process plus the choice that picked the default kind (printed by `dori boot`). A choice that
 * failed (no runtime detected, a bad DORI_RUNTIME) is thrown only where a new session would open, `default`: stored
 * lanes (`for`) and the caller's own session (`selfAny`) still resolve.
 */
export class ChosenRuntimes extends Runtimes {
  readonly choice: RuntimeChoice | undefined;
  readonly failure: Error | undefined;

  constructor(
    pick: () => RuntimeChoice,
    make: (kind: RuntimeKind) => SessionRuntime,
    private readonly placement: {
      readonly lane?: RuntimeKind | undefined;
      readonly lead?: RuntimeKind | undefined;
    } = {},
  ) {
    let choice: RuntimeChoice | undefined;
    let failure: Error | undefined;
    try {
      choice = pick();
    } catch (e) {
      failure = e instanceof Error ? e : new Error(String(e));
    }
    // Without a choice the selected kind is never read: `default` throws the failure first.
    super(choice?.kind ?? "hc", make);
    this.choice = choice;
    this.failure = failure;
  }

  override get default(): SessionRuntime {
    if (this.failure) throw this.failure;
    return super.default;
  }

  /** Where new lanes open: the config's `laneRuntime`, else the selected (default) runtime. */
  get lane(): SessionRuntime {
    return this.placement.lane === undefined ? this.default : this.for({ runtime: this.placement.lane, id: "" });
  }

  /** Where the lead session lives: the config's `leadRuntime`, else the selected (default) runtime. */
  get lead(): SessionRuntime {
    return this.placement.lead === undefined ? this.default : this.for({ runtime: this.placement.lead, id: "" });
  }
}

/** `DORI_RUNTIME` > the config's `runtime` > the root's detection (inside hc, inside herdr, hc on PATH, else herdr). */
export const runtimeChoice = (config: Pick<DoriConfig, "runtime">, env: Env): RuntimeChoice => {
  const fromEnv = env["DORI_RUNTIME"];
  if (!fromEnv && config.runtime !== undefined) return { kind: config.runtime, source: "config" };
  return readRuntimeChoice({ env, configPath: configPath() });
};

/** Every runtime behind the skill's Runner, so tests swap the binaries for a recorder; sleeps go through the clock. */
export const runtimesFor = (
  config: Pick<DoriConfig, "runtime" | "laneRuntime" | "leadRuntime">,
  env: Env,
  runner: Runner = run,
  clock: Clock = realClock,
): ChosenRuntimes => {
  const exec: Exec = async (cmd, argv) => {
    const r = await runner([cmd, ...argv]);
    return { code: r.code, stdout: r.out, stderr: r.err };
  };
  const make: Record<RuntimeKind, () => SessionRuntime> = {
    herdr: () => new HerdrRuntime(exec, env["DORI_HERDR_SESSION"], { env, sleep: clock.sleep }),
    hc: () => new HcRuntime(exec, { env, sleep: clock.sleep }),
    "omo-host": () => new OmoHostRuntime(exec, { env }),
  };
  return new ChosenRuntimes(
    () => runtimeChoice(config, env),
    (kind) => make[kind](),
    { lane: config.laneRuntime, lead: config.leadRuntime },
  );
};

const built = new WeakMap<object, ChosenRuntimes>();

/** The deps' own runtimes when injected, else one registry per deps object over its Runner and clock. */
export const runtimesOf = (deps: {
  readonly run: Runner;
  readonly clock: Clock;
  readonly config: Pick<DoriConfig, "runtime" | "laneRuntime" | "leadRuntime">;
  readonly rts?: ChosenRuntimes;
  readonly env?: Env;
}): ChosenRuntimes => {
  if (deps.rts) return deps.rts;
  let rts = built.get(deps);
  if (!rts) {
    rts = runtimesFor(deps.config, deps.env ?? process.env, deps.run, deps.clock);
    built.set(deps, rts);
  }
  return rts;
};

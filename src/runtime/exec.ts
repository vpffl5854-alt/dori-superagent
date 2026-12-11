// One injectable process runner shared by every runtime adapter, so tests replace the runtime binary with a recorder
// and end-to-end tests point it at an isolated session.

export type ExecResult = { readonly code: number; readonly stdout: string; readonly stderr: string };
/** `onSpawn` gets the running process, so a caller that gives up on it can kill it. */
export type ExecOptions = {
  readonly onSpawn?: (proc: { kill(): void }) => void;
  readonly stdin?: string;
  readonly cwd?: string;
  /**
   * The child is a reviewer: `BUN_BE_BUN=1` and the two engine-trust variables are dropped. Bun sets the first for
   * its own subprocesses, and the compiled `omo` binary is recognised by it and runs as `bun` instead (2026-12-07:
   * `omo -p` became `bun --print`, every review died with no receipt). The trust variables name the parent engine's
   * handshake, which another engine binary refuses (exit 78). Every other child (git, gh, hc, herdr, an operator's
   * hook) inherits them: a hook is the operator's own command, not a reviewer.
   */
  readonly reviewer?: boolean;
};
export type Exec = (cmd: string, argv: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

/** The three variables a reviewer must not inherit; every other child gets the environment as it is. */
export const REVIEWER_DROPPED: readonly string[] = ["BUN_BE_BUN", "SENPI_ENGINE_TRUST", "SENPI_ENGINE_TRUST_HOP"];

/** The environment a child gets: this process's own, minus the reviewer's three when the child is a reviewer. */
export const childEnv = (reviewer: boolean, env: Readonly<Record<string, string | undefined>> = process.env) => {
  if (!reviewer) return env;
  const dropped = new Set(REVIEWER_DROPPED);
  return Object.fromEntries(Object.entries(env).filter(([k]) => !dropped.has(k)));
};

export const spawnExec: Exec = async (cmd, argv, options) => {
  const proc = Bun.spawn([cmd, ...argv], {
    env: childEnv(options?.reviewer === true),
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    stdout: "pipe",
    stderr: "pipe",
    stdin: options?.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
  });
  options?.onSpawn?.(proc);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

/** A runtime CLI call that exited non-zero; the message carries the tool, its argv and the tool's own reason. */
export class ToolError extends Error {
  constructor(
    readonly argv: readonly string[],
    readonly result: ExecResult,
    tool: string,
  ) {
    super(`${tool} ${argv.join(" ")} failed (${result.code}): ${(result.stderr || result.stdout).trim()}`);
  }
}

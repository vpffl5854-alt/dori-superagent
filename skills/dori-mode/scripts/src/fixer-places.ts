/** Where the nightly fixer works and keeps its files (cli-fixer.ts, cli-fixer-decide.ts, cli-incidents.ts). */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { die } from "./cli-context.ts";
import type { DoriConfig } from "./config.ts";

export type FixerConfig = {
  /** Dori's own repository: the live folder the services run, the remote and branch fixes go to. */
  readonly live?: string;
  readonly remote?: string;
  readonly branch?: string;
  readonly repo?: string;
  /** The clone the hunted issues are fixed in (remote origin upstream, remote fork the owner's fork). */
  readonly huntClone?: string;
  readonly budgetMin?: number;
};

export const readJson = <T>(path: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
};
/** The skill registry's lane file: `closedAt` and `status` are what readers trust (`statusOf` in the skill registry). */
export const laneFile = (home: string | undefined, key: string): { status: string; closedAt?: string } | undefined => {
  if (!home) return undefined;
  try {
    const l = JSON.parse(readFileSync(join(home, "lanes", `${key}.json`), "utf8")) as {
      status?: unknown;
      closedAt?: unknown;
    };
    return {
      status: typeof l.status === "string" ? l.status : "working",
      ...(typeof l.closedAt === "string" ? { closedAt: l.closedAt } : {}),
    };
  } catch {
    return undefined;
  }
};

/** `statusOf` as this code reads it: a lane with `closedAt` is closed, whatever its status field says. */
export const laneEnded = (l: { status: string; closedAt?: string }): boolean =>
  l.closedAt !== undefined || l.status === "closed" || l.status === "not-done";

/** The one "lane is still open" rule: the lane file exists and is not ended by the registry's meaning. */
export const laneOpen = (home: string, key: string): boolean => {
  const lane = laneFile(home, key);
  return lane !== undefined && !laneEnded(lane);
};

export const harnessOf = (config: DoriConfig): readonly string[] =>
  (config as { incidents?: { harness?: readonly string[] } }).incidents?.harness ?? die("no incidents.harness");
export const cfgOf = (config: DoriConfig) => {
  const c = (config as { fixer?: FixerConfig }).fixer ?? {};
  // The deploy gate reads `liveRepo`/`deployBranch`; the fixer names the same checkout first by those keys.
  const top = config as { liveRepo?: string; deployBranch?: string };
  const home = dirname(config.stateDir);
  return {
    live: top.liveRepo ?? c.live ?? join(process.env["HOME"] ?? "", "dori-superagent"),
    remote: c.remote ?? "mine",
    branch: top.deployBranch ?? c.branch ?? "discord-lane-answer",
    repo: c.repo ?? "vpffl5854-alt/dori-superagent",
    huntClone: c.huntClone ?? join(home, "workspace", "hunt", "bun", "src"),
    budgetMin: c.budgetMin ?? 45,
    home,
    dir: join(config.stateDir, "fixer"),
  };
};
export const resultPath = (dir: string, key: string): string => join(dir, `${key}.json`);

/** Where the nightly fixer works and keeps its files (cli-fixer.ts, cli-fixer-decide.ts, cli-incidents.ts). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
/** The statuses of a lane that still works on something: anything else (done, lost) no longer holds a fault. */
export const OPEN_LANE_STATUSES = ["working", "waiting", "ready"] as const;

/** One lane's file: its key, its status, and the fault signature a fix lane carries. */
export type LaneFile = {
  readonly key: string;
  readonly status: string;
  readonly sig?: string;
};

/** Every lane file of this home, done and lost ones included: the scanner tells a starting lane from a finished one. */
export const laneFiles = (home: string): LaneFile[] =>
  (existsSync(join(home, "lanes")) ? readdirSync(join(home, "lanes")) : [])
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      const l = readJson<Partial<LaneFile>>(join(home, "lanes", f));
      return l?.key ? [{ key: l.key, status: l.status ?? "", ...(l.sig ? { sig: l.sig } : {}) }] : [];
    });

/** Every lane this home has open: the scanner leaves a fault alone when one of them already holds it. */
export const openLanes = (home: string): string[] =>
  laneFiles(home).flatMap((l) => (l.key && isOpenLane(l.status) ? [l.key] : []));

export const isOpenLane = (status: string | undefined): boolean =>
  (OPEN_LANE_STATUSES as readonly string[]).includes(status ?? "");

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

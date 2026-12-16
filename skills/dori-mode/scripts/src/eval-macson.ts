/**
 * The live check's and the deploy's 맥손 side: a job through 맥손's queue (`macHead`), why 맥손 cannot take one right
 * now, and 맥손's repository for the deploy to take along (deploy-side.ts).
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DoriConfig } from "./config.ts";
import { MAC_SERVE, macStalePath, macWorking } from "./deploy-restart.ts";
import { type DeploySide, gitSide } from "./deploy-side.ts";
import { type EvalDeps, waitFor } from "./live-eval.ts";
import { newJobId, stopFile } from "./macson-contract.ts";
import { macsonDir, openMacson } from "./macson.ts";
import { run } from "./run.ts";

/** The 맥손 job's reply hook: it is handed `… [--photo F] "<text>"`, and the last argument (the answer) lands in `out`. */
// The script is bash's own: ${@: -1} is the last positional argument, which no template string may hold unescaped —
// the plain string is what the linter refuses and what the base's check failed on (#47).
export const replyInto = (out: string): string[] => ["/bin/bash", "-c", `printf "%s" "\${@: -1}" > "$0"`, out];
/** One goal through 맥손's queue, its answer read back within `budgetMs`; undefined without 맥손 or an answer. */
export const macJob = async (
  config: DoriConfig,
  deps: EvalDeps,
  goal: string,
  budgetMs: number,
): Promise<string | undefined> => {
  const macson = await openMacson(config);
  if ("why" in macson) return undefined;
  const id = newJobId();
  const dir = join(config.stateDir, "eval");
  // Answers that came too late for an earlier check are leftovers: clear those whose run (the pid in the name) is gone.
  for (const f of readdirSync(dir).filter((n) => /^mac-\d+-.*\.txt$/.test(n))) {
    try {
      process.kill(Number(f.split("-")[1]), 0);
    } catch {
      rmSync(join(dir, f), { force: true });
    }
  }
  const out = join(dir, `mac-${process.pid}-${id}.txt`);
  // The answer comes back through the job's own reply hook: the last argument it is handed is the answer text.
  macson.api.enqueue(macson.host, { id, goal, send: false, reply: replyInto(out) });
  const text = await waitFor(deps, budgetMs, 5_000, async () =>
    existsSync(out) ? readFileSync(out, "utf8") : undefined,
  );
  rmSync(out, { force: true });
  return text;
};

/** Why 맥손 cannot take the check now (not installed, stopped, busy, old code, a queue, no serve), or undefined. */
export const macBlocked = async (config: DoriConfig): Promise<string | undefined> => {
  const macson = await openMacson(config);
  if ("why" in macson) return macson.why;
  if (existsSync(stopFile(config.stateDir))) return "멈춤 스위치가 켜져 있어요(dori-skill mac resume)";
  if (macWorking(config)) return "맥손이 다른 일을 하는 중이에요";
  if (existsSync(macStalePath(config))) return "맥손 탭을 새 코드로 다시 띄우지 못해 옛 코드예요";
  const queued = macson.api.queued(macson.host);
  if (queued) return `맥손 줄에 다른 일이 ${queued}개 있어요`;
  const serving = await run(["pgrep", "-f", MAC_SERVE], { timeoutMs: 10_000 });
  return serving.code === 0 ? undefined : "맥손 탭(mac serve)이 안 떠 있어요";
};

/** 맥손's checkout as the deploy takes it (its `origin/main`), or undefined where 맥손 is not a checkout here. */
export const macsonSide = (config: DoriConfig): DeploySide | undefined => {
  const dir = macsonDir(config);
  if (!existsSync(join(dir, ".git"))) return undefined;
  const git = (args: readonly string[]) => run(["git", "-C", dir, ...args], { timeoutMs: 120_000 });
  const install = async () => {
    const r = await run(["bun", "install", "--frozen-lockfile"], { cwd: dir, timeoutMs: 600_000 });
    return r.code === 0 ? undefined : (r.err || r.out).slice(-160);
  };
  return gitSide({ name: "맥손", git, remote: "origin", branch: "main", prefix: "macson/", install });
};

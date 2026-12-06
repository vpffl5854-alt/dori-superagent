/**
 * `dori deploy`: bring the live checkout up to the deploy branch only if the live scenarios still pass. The new code is
 * fast-forwarded in, the long-running services are restarted on it, and the live check runs against them; any `fail`
 * puts the previous commit back, restarts again and tells the owner. A tip that failed is not taken again until the
 * branch moves on (or `--force`), so the next deploy does not bounce the same broken code in and out.
 */
import { type EvalResult, evalLine } from "./live-eval.ts";
import type { Ran } from "./run.ts";

export type DeployDeps = {
  /** Runs git in the live checkout. */
  readonly git: (args: readonly string[]) => Promise<Ran>;
  /** Restarts the long-running services; returns the ones that would not restart. */
  readonly restart: () => Promise<readonly string[]>;
  /** Waits for the restarted services to come up before they are asked anything. */
  readonly settle: () => Promise<void>;
  readonly evaluate: () => Promise<readonly EvalResult[]>;
  readonly tell: (text: string) => Promise<void>;
  readonly state: {
    readonly read: (name: string) => string | undefined;
    readonly write: (name: string, v: string) => void;
  };
};

export type DeployOutcome = "nothing" | "blocked" | "not-ff" | "deployed" | "rolled-back" | "rollback-failed";
export type DeployResult = {
  readonly outcome: DeployOutcome;
  readonly from: string;
  readonly to: string;
  readonly lines: readonly string[];
};

const BLOCKED = "deploy-blocked";
const short = (sha: string): string => sha.slice(0, 7);

const rev = async (d: DeployDeps, ref: string): Promise<string> => {
  const r = await d.git(["rev-parse", ref]);
  if (r.code !== 0) throw new Error(`git rev-parse ${ref}: ${r.err}`);
  return r.out.trim();
};

export const deploy = async (
  d: DeployDeps,
  o: { readonly remote: string; readonly branch: string; readonly force?: boolean; readonly evaluate?: boolean },
): Promise<DeployResult> => {
  const from = await rev(d, "HEAD");
  const fetched = await d.git(["fetch", "-q", o.remote, o.branch]);
  if (fetched.code !== 0) throw new Error(`git fetch: ${fetched.err}`);
  const to = await rev(d, `${o.remote}/${o.branch}`);
  const done = (outcome: DeployOutcome, lines: readonly string[] = []): DeployResult => ({ outcome, from, to, lines });
  if (to === from) return done("nothing");
  if (!o.force && d.state.read(BLOCKED) === to)
    return done("blocked", [`${short(to)} 는 전에 시험에 떨어져 되돌린 코드예요`]);
  const ff = await d.git(["merge", "--ff-only", `${o.remote}/${o.branch}`]);
  if (ff.code !== 0) {
    await d.tell(`[배포] ${short(from)} → ${short(to)} 를 못 받았어요(앞으로 감기 안 됨): ${ff.err.slice(0, 160)}`);
    return done("not-ff", [ff.err]);
  }
  const stuck = await d.restart();
  if (o.evaluate === false) {
    await d.tell(
      `[배포] ${short(from)} → ${short(to)} 반영(시험 생략)${stuck.length ? `, 다시 못 띄운 것: ${stuck.join(", ")}` : ""}`,
    );
    return done("deployed");
  }
  await d.settle();
  const results = await d.evaluate();
  const lines = [...results.map(evalLine), ...stuck.map((s) => `다시 못 띄움: ${s}`)];
  if (!results.some((r) => r.status === "fail") && !stuck.length) {
    await d.tell(`[배포] ${short(from)} → ${short(to)} 반영, 시험 통과\n${lines.join("\n")}`);
    return done("deployed", lines);
  }
  // Put the old code back only if nobody moved the checkout meanwhile; otherwise leave it and say so.
  const now = await rev(d, "HEAD");
  const back = now === to ? await d.git(["reset", "--hard", from]) : undefined;
  if (!back || back.code !== 0) {
    await d.tell(
      `[배포] ${short(to)} 시험 실패, 그런데 되돌리지 못했어요(지금 ${short(now)}). 확인이 필요해요\n${lines.join("\n")}`,
    );
    return done("rollback-failed", lines);
  }
  d.state.write(BLOCKED, to);
  const again = await d.restart();
  await d.tell(
    `[배포] ${short(to)} 시험 실패 → ${short(from)} 로 되돌렸어요${again.length ? ` (다시 못 띄운 것: ${again.join(", ")})` : ""}\n${lines.join("\n")}`,
  );
  return done("rolled-back", lines);
};

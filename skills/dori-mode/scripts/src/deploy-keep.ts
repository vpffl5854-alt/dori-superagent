/** The deploy gate's second half: restart on the new code, run the check, keep it or put the old code back. */
import { keptBy, rev, unsafe, verdict } from "./deploy-checks.ts";
import type { DeployDeps, DeployResult } from "./deploy-gate.ts";
import type { DeployOutcome } from "./deploy-tell.ts";
import type { EvalResult } from "./live-eval.ts";

export const BLOCKED = "deploy-blocked";
/** Written right after the fast-forward and cleared when the check is over: a run killed in between is resumed next time. */
export const PENDING = "deploy-pending";
/** The same for the second checkout (deploy-side.ts): `<from> <to>` while its new commits are in but not proven. */
export const SIDE_PENDING = "deploy-pending-side";
/** Set before a rollback's reset, cleared once the services run the old code again. */
export const ROLLBACK = "deploy-rollback";
/** Scenarios the gate does not run yet; a change that needs one is not deployed without the owner's `--force`. */
export const UNCOVERED = "deploy-uncovered";
export const short = (sha: string): string => sha.slice(0, 7);
/** What a failed tip is remembered by: the live commit, and the second checkout's when that moved too. */
export const blockKey = (to: string, side?: { readonly to: string }): string => (side ? `${to}+${side.to}` : to);

export type DeployOptions = {
  readonly remote: string;
  readonly branch: string;
  readonly force?: boolean;
  readonly evaluate?: boolean;
};

/** Restarts on `to`, runs the check, and keeps `to` only if it passes; otherwise `from` comes back. */
export const keepOrRollBack = async (
  d: DeployDeps,
  o: DeployOptions,
  from: string,
  to: string,
  required: ReadonlySet<string> = new Set(),
  /** The second checkout's move (deploy-side.ts), taken and given back with this one. */
  side?: { readonly from: string; readonly to: string },
): Promise<DeployResult> => {
  const done = (outcome: DeployOutcome, lines: readonly string[] = []): DeployResult => {
    d.state.write(PENDING, "");
    d.state.write(SIDE_PENDING, "");
    return { outcome, from, to, lines };
  };
  const key = blockKey(to, side);
  const also = side && d.side ? ` · ${d.side.name} ${short(side.from)} → ${short(side.to)}` : "";
  let stuck: readonly string[] = [];
  let results: readonly EvalResult[] = [];
  let broke: string | undefined;
  // Once the new code is in, nothing may skip the rollback: an error in the check is a failed check.
  try {
    // Packages that will not install mean the new code cannot load: roll back now, without restarting onto it.
    const installed = await d.install();
    stuck = installed ? [`패키지 설치 실패: ${installed}`] : await d.restart();
    if (!installed && o.evaluate !== false) {
      await d.settle();
      results = await d.evaluate();
    }
  } catch (e) {
    broke = `시험 중 오류: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
  }
  const check = { stuck, results, broke, required, force: o.force === true, evaluated: o.evaluate !== false };
  const { lines, failed, unproven } = verdict(
    check,
    d.state.read(UNCOVERED),
    d.leftOut?.() ?? [],
    d.restartSkipped?.() ?? [],
  );
  if (!failed && !unproven) {
    const how = keptBy(check);
    const detail = lines.length ? `\n${lines.join("\n")}` : "";
    await d.tell({
      outcome: "deployed",
      to,
      text: `[배포] ${short(from)} → ${short(to)}${also} 반영, ${how}${detail}`,
    });
    return done("deployed", lines);
  }
  // Put the old code back only if nobody moved the checkout or edited it meanwhile; otherwise leave it and say so.
  const now = await rev(d, "HEAD").catch((e: unknown) => `? (${e instanceof Error ? e.message : String(e)})`);
  const touched =
    now === to
      ? await unsafe(d, o.branch).catch((e: unknown) => `확인 실패: ${e instanceof Error ? e.message : String(e)}`)
      : `지금 ${short(now)}`;
  // A tip that could only not be verified is not blocked: the same commit is tried again next time.
  if (!touched && failed) d.state.write(BLOCKED, key);
  if (!touched) d.state.write(ROLLBACK, `${from} ${to}`);
  // The second checkout first: one that cannot go back leaves both as they are, so the two never split silently.
  const sideBack = !touched && side ? await d.side?.back(side.from, side.to) : undefined;
  const back = touched || sideBack ? undefined : await d.git(["reset", "--hard", from]);
  if (back?.code !== 0) {
    d.state.write(ROLLBACK, "");
    await d.tell({
      outcome: "rollback-failed",
      to,
      text: `[배포] ${short(to)}${also} 시험 실패, 그런데 되돌리지 못했어요(${touched ?? (sideBack ? `${d.side?.name} 저장소: ${sideBack}` : back?.err.slice(0, 120))}). 확인이 필요해요\n${lines.join("\n")}`,
    });
    if (failed) d.state.write(BLOCKED, key);
    const result = done("rollback-failed", lines);
    // The second checkout was not put back either: it still holds the code that did not pass, checked again next time.
    if (side && (touched || sideBack)) d.state.write(SIDE_PENDING, `${side.from} ${side.to}`);
    // The services run code that did not pass: the next deploy checks what is checked out then, instead of "nothing new".
    if (/^[0-9a-f]{7,40}$/.test(now)) d.state.write(PENDING, `${from} ${now}`);
    return result;
  }
  const reinstalled = await d.install();
  const again = [...(reinstalled ? [`옛 코드 패키지 설치 실패: ${reinstalled}`] : []), ...(await d.restart())];
  if (!again.length) d.state.write(ROLLBACK, "");
  const left = again.length ? ` (다시 못 띄운 것: ${again.join(", ")})` : "";
  const what = failed ? "시험 실패" : "확인 못 함(그 시험이 돌 수 있을 때 다시 배포하거나, 직접 확인했으면 --force)";
  await d.tell({
    outcome: "rolled-back",
    to,
    text: `[배포] ${short(to)}${also} ${what} → ${short(from)} 로 되돌렸어요${left}\n${lines.join("\n")}`,
  });
  return done("rolled-back", lines);
};

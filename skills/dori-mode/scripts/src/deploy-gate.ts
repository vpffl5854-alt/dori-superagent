/**
 * `dori deploy`: bring the live checkout up to the deploy branch only if the live scenarios still pass. The new code is
 * fast-forwarded in, the long-running services are restarted on it, and the live check runs against them; any `fail`
 * puts the previous commit back, restarts again and tells the owner. A tip that failed is not taken again until the
 * branch moves on (or `--force`), so the next deploy does not bounce the same broken code in and out.
 */
import { requiredScenarios, uncoveredFiles } from "./deploy-areas.ts";
import { finishRollback, rev, unsafe, waitForLock } from "./deploy-checks.ts";
import {
  BLOCKED,
  blockKey,
  type DeployOptions,
  keepOrRollBack,
  PENDING,
  ROLLBACK,
  SIDE_PENDING,
  short,
  UNCOVERED,
} from "./deploy-keep.ts";
import type { DeploySide } from "./deploy-side.ts";
import type { DeployOutcome, TellLine } from "./deploy-tell.ts";
import type { EvalResult } from "./live-eval.ts";
import type { Ran } from "./run.ts";

export type DeployDeps = {
  /** Runs git in the live checkout. */
  readonly git: (args: readonly string[]) => Promise<Ran>;
  /** Restarts the long-running services; returns the ones that would not restart. */
  readonly restart: () => Promise<readonly string[]>;
  /** Services the last restart left out (not on this Mac, or turned off): shown to the owner, not failed. */
  readonly leftOut?: () => readonly string[];
  /** A check that did not run at all (a skipped 맥손 space, an unreachable app), named so the verdict stays unproven. */
  readonly restartSkipped?: () => readonly string[];
  /** Waits for the restarted services to come up before they are asked anything. */
  readonly settle: () => Promise<void>;
  readonly evaluate: () => Promise<readonly EvalResult[]>;
  /** The result is named here, not re-read from the text: who hears it depends on it. */
  readonly tell: (t: TellLine) => Promise<void>;
  readonly state: {
    readonly read: (name: string) => string | undefined;
    readonly write: (name: string, v: string) => void;
  };
  /** Installs the checkout's packages (a merge can change the lockfile); returns why it failed, or undefined. */
  readonly install: () => Promise<string | undefined>;
  /** Waits between tries for a lock another deploy holds. */
  readonly pause: (ms: number) => Promise<void>;
  /** Takes the one-deploy-at-a-time lock; undefined when another deploy holds it. */
  readonly lock: () => (() => void) | undefined;
  /** 맥손's repository, taken and given back together with the live checkout (deploy-side.ts); absent when not installed. */
  readonly side?: DeploySide;
};

// Kinds live in deploy-tell.ts (a leaf the gate, the checks and the command all import).
export type { DeployOutcome } from "./deploy-tell.ts";
import { NOT_IN_GATE } from "./deploy-tell.ts";

export type DeployResult = {
  readonly outcome: DeployOutcome;
  readonly from: string;
  readonly to: string;
  readonly lines: readonly string[];
};

export const deploy = async (d: DeployDeps, o: DeployOptions): Promise<DeployResult> => {
  // A deploy started while another runs waits its turn (up to an hour), then takes the branch tip itself.
  const release = await waitForLock(d);
  if (!release) {
    await d.tell({
      outcome: "busy",
      to: o.branch,
      text: "[배포] 다른 배포가 한 시간 넘게 끝나지 않아 이번 것은 반영하지 못했어요: dori-skill deploy --background 를 다시 돌려 주세요",
    });
    return { outcome: "busy", from: "", to: "", lines: ["다른 배포가 돌고 있어요"] };
  }
  try {
    return await gated(d, o);
  } finally {
    release();
  }
};

const gated = async (d: DeployDeps, o: DeployOptions): Promise<DeployResult> => {
  d.state.write(UNCOVERED, "");
  const head = await rev(d, "HEAD");
  // A rollback that died after its reset left the old code checked out but the services on the failed code.
  await finishRollback(d, head, o.branch, ROLLBACK);
  const pending = d.state.read(PENDING)?.split(" ");
  const sideWas = d.state.read(SIDE_PENDING)?.split(" ");
  // The live checkout must sit on the deploy branch with no tracked edits: a merge would move another branch, and a
  // rollback would throw the edits away. Refuse and say why instead, naming untested code if a dead run left some.
  const why = await unsafe(d, o.branch);
  const untested =
    pending?.length === 2 && pending[1] === head ? ` — 그리고 ${short(head)} 는 시험이 안 끝난 코드예요` : "";
  if (why) {
    await d.tell({ outcome: "unsafe", to: head, text: `[배포] 배포본을 건드리지 않았어요: ${why}${untested}` });
    return { outcome: "unsafe", from: head, to: head, lines: [why] };
  }
  // A run that died after the fast-forward left untested code in: check it now, against the commit it replaced.
  // Also when the checkout moved on since: what is checked out now replaced the recorded base and was never checked.
  // The second checkout's untested move (its own mark) is checked, and given back, the same way.
  let side =
    d.side && sideWas?.length === 2 && sideWas[0] && sideWas[1] ? { from: sideWas[0], to: sideWas[1] } : undefined;
  // Marked but never moved (a run that died before taking it, or a take that went back): nothing of 맥손's to check.
  // A checkout git cannot read is refused with the gate's own message, as plan() does, not thrown out of the deploy.
  const sideAt = side
    ? await d.side?.head().catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
    : "";
  if (sideAt instanceof Error) {
    const why = `${d.side?.name} 저장소 — 확인 실패: ${sideAt.message.slice(0, 160)}`;
    await d.tell({ outcome: "unsafe", to: head, text: `[배포] 배포본을 건드리지 않았어요: ${why}${untested}` });
    return { outcome: "unsafe", from: head, to: head, lines: [why] };
  }
  if (side && sideAt === side.from) {
    d.state.write(SIDE_PENDING, "");
    side = undefined;
  }
  if ((pending?.length === 2 && pending[0] && pending[0] !== head) || side) {
    const base = pending?.length === 2 && pending[0] ? pending[0] : head;
    const was = (await d.git(["diff", "--name-only", base, head])).out.split("\n").filter(Boolean);
    const sideFiles = side && d.side ? await d.side.files(side.from, side.to) : [];
    return await keepOrRollBack(d, o, base, head, requiredScenarios([...was, ...sideFiles]), side);
  }
  // 맥손's repository first: one that cannot be taken stops the deploy before anything is touched.
  const plan = await d.side?.plan();
  if (plan && "why" in plan) {
    const text = `[배포] 배포본을 건드리지 않았어요: ${d.side?.name} 저장소 — ${plan.why}`;
    await d.tell({ outcome: "unsafe", to: head, text });
    return { outcome: "unsafe", from: head, to: head, lines: [plan.why] };
  }
  const moved = plan?.files.length ? plan : undefined;
  const fetched = await d.git(["fetch", "-q", o.remote, o.branch]);
  if (fetched.code !== 0) throw new Error(`git fetch: ${fetched.err}`);
  const to = await rev(d, `${o.remote}/${o.branch}`);
  const done = (outcome: DeployOutcome, lines: readonly string[] = []): DeployResult => ({
    outcome,
    from: head,
    to,
    lines,
  });
  // --force on a tip already checked out re-runs the check on it without a merge: nothing to roll back to but itself.
  if (to === head && o.force && !moved) return await keepOrRollBack(d, o, head, head, requiredScenarios([]));
  if (to === head && !moved) {
    await d.tell({ outcome: "nothing", to: head, text: `[배포] 받을 새 코드가 없어요(배포본이 이미 ${short(head)})` });
    return done("nothing");
  }
  // The same code under another commit id (a rebase or squash): nothing to take here (맥손's may still move).
  const same = to === head || (await d.git(["diff", "--quiet", head, to])).code === 0;
  const target = same ? head : to;
  // Remembered as keepOrRollBack writes it: with 맥손 moving, by what gets checked out (the live head if only 맥손 moves).
  // A live tip that failed on its own stays refused while it would be taken again, even when 맥손 also moves.
  const blocked = d.state.read(BLOCKED);
  const liveOnly = Boolean(moved && !same && blocked === to);
  if (!o.force && (blocked === blockKey(moved ? target : to, moved) || liveOnly)) {
    const fix = liveOnly
      ? "슈퍼도리 쪽 고친 커밋이 오거나 --force, 맥손만 고쳐서는 안 풀려요"
      : "고친 커밋이 오거나 --force";
    await d.tell({
      outcome: "blocked",
      to,
      text: `[배포] ${short(to)} 는 전에 시험에 떨어져 되돌린 코드라 받지 않았어요(${fix})`,
    });
    return done("blocked", [`${short(to)} 는 전에 시험에 떨어져 되돌린 코드예요`]);
  }
  if (same && !moved) {
    await d.tell({
      outcome: "nothing",
      to: head,
      text: `[배포] 받을 새 코드가 없어요(${short(to)} 는 배포본 ${short(head)} 와 내용이 같음)`,
    });
    return done("nothing");
  }
  // A commit made in the live checkout itself would make the merge a no-op, testing code nobody deployed.
  const behind = same ? undefined : await d.git(["merge-base", "--is-ancestor", "HEAD", `${o.remote}/${o.branch}`]);
  if (behind && behind.code !== 0) {
    const why = `배포본에 ${o.remote}/${o.branch} 에 없는 커밋이 있음(${short(head)})`;
    await d.tell({ outcome: "unsafe", to: head, text: `[배포] 배포본을 건드리지 않았어요: ${why}` });
    return done("unsafe", [why]);
  }
  const own = same ? [] : (await d.git(["diff", "--name-only", head, to])).out.split("\n").filter(Boolean);
  const files = [...own, ...(moved?.files ?? [])];
  const needs = [...requiredScenarios(files)].filter((n) => NOT_IN_GATE.has(n));
  if (needs.length && !o.force) {
    const why = `${needs.join(", ")} 쪽 코드가 바뀌었는데 자동 시험이 아직 없어요`;
    await d.tell({
      outcome: "needs-check",
      to,
      text: `[배포] ${short(to)} 를 받지 않았어요: ${why}. 직접 확인하고 dori-skill deploy --background --force 로 반영해 주세요`,
    });
    return done("needs-check", [why]);
  }
  // Marked before the merge: a run that dies anywhere after it leaves code the next run must still check.
  d.state.write(PENDING, `${head} ${target}`);
  if (moved) d.state.write(SIDE_PENDING, `${moved.from} ${moved.to}`);
  const ff = same ? undefined : await d.git(["merge", "--ff-only", to]); // the commit checked above, not a later tip
  // 맥손's repository after the live one; if it will not move, the live one goes back before anything restarted.
  const sideFf = (!ff || ff.code === 0) && moved && d.side ? await d.side.take(moved.to) : undefined;
  const undone = sideFf && ff ? await d.git(["reset", "--hard", head]) : undefined;
  if ((ff && ff.code !== 0) || sideFf) {
    // A live checkout that could not be put back holds untested code: the next run checks it instead of "nothing new".
    d.state.write(PENDING, undone && undone.code !== 0 ? `${head} ${to}` : "");
    // Kept whenever 맥손 would not take: the next run drops it when 맥손 is already back at `moved.from` (above), and
    // checks it only when 맥손 could not go back.
    d.state.write(SIDE_PENDING, sideFf && moved ? `${moved.from} ${moved.to}` : "");
    const err = sideFf ? `${d.side?.name} 저장소: ${sideFf}` : (ff?.err ?? "");
    await d.tell({
      outcome: "not-ff",
      to,
      text: `[배포] ${short(head)} → ${short(target)} 를 못 받았어요(앞으로 감기 안 됨): ${err.slice(0, 160)}`,
    });
    return done("not-ff", [err]);
  }
  const loose = uncoveredFiles(files);
  if (loose.length)
    d.state.write(UNCOVERED, loose.slice(0, 6).join(", ") + (loose.length > 6 ? ` 외 ${loose.length - 6}개` : ""));
  return await keepOrRollBack(d, o, head, target, requiredScenarios(files), moved);
};

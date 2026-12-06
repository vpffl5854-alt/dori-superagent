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
  /** Installs the checkout's packages (a merge can change the lockfile); returns why it failed, or undefined. */
  readonly install: () => Promise<string | undefined>;
  /** Waits between tries for a lock another deploy holds. */
  readonly pause: (ms: number) => Promise<void>;
  /** Takes the one-deploy-at-a-time lock; undefined when another deploy holds it. */
  readonly lock: () => (() => void) | undefined;
};

export type DeployOutcome =
  | "nothing"
  | "busy"
  | "unsafe"
  | "blocked"
  | "not-ff"
  | "deployed"
  | "rolled-back"
  | "rollback-failed";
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

type DeployOptions = {
  readonly remote: string;
  readonly branch: string;
  readonly force?: boolean;
  readonly evaluate?: boolean;
};

/** Written right after the fast-forward and cleared when the check is over: a run killed in between is resumed next time. */
const PENDING = "deploy-pending";
const LOCK_PAUSE_MS = 30_000;
const LOCK_TRIES = 120;

export const deploy = async (d: DeployDeps, o: DeployOptions): Promise<DeployResult> => {
  // A deploy started while another runs waits its turn (the running one fixed its target before this merge), then
  // takes the branch tip itself; only if the other never ends does the owner hear that nothing was deployed.
  let release = d.lock();
  for (let i = 0; !release && i < LOCK_TRIES; i++) {
    await d.pause(LOCK_PAUSE_MS);
    release = d.lock();
  }
  if (!release) {
    await d.tell(
      "[배포] 다른 배포가 한 시간 넘게 끝나지 않아 이번 것은 반영하지 못했어요: dori-skill deploy --background 를 다시 돌려 주세요",
    );
    return { outcome: "busy", from: "", to: "", lines: ["다른 배포가 돌고 있어요"] };
  }
  try {
    return await gated(d, o);
  } finally {
    release();
  }
};

/** The checkout is refused when it is off the deploy branch or has tracked edits; returns why, or undefined when safe. */
const unsafe = async (d: DeployDeps, branch: string): Promise<string | undefined> => {
  const onR = await d.git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (onR.code !== 0) throw new Error(`git rev-parse --abbrev-ref HEAD: ${onR.err}`);
  const on = onR.out.trim();
  if (on !== branch) return `브랜치가 ${branch} 가 아니라 ${on}`;
  const st = await d.git(["status", "--porcelain", "--untracked-files=no"]);
  if (st.code !== 0) throw new Error(`git status: ${st.err}`);
  const dirty = st.out.trim();
  return dirty ? `손댄 파일이 있음: ${dirty.split("\n").slice(0, 3).join(", ")}` : undefined;
};

const gated = async (d: DeployDeps, o: DeployOptions): Promise<DeployResult> => {
  const head = await rev(d, "HEAD");
  // The live checkout must sit on the deploy branch with no tracked edits: a merge would move another branch, and a
  // rollback would throw the edits away. Refuse and say why instead.
  const why = await unsafe(d, o.branch);
  if (why) {
    await d.tell(`[배포] 배포본을 건드리지 않았어요: ${why}`);
    return { outcome: "unsafe", from: head, to: head, lines: [why] };
  }
  // A run that died after the fast-forward left untested code in: check it now, against the commit it replaced.
  const pending = d.state.read(PENDING)?.split(" ");
  if (pending?.length === 2 && pending[1] === head && pending[0]) return await keepOrRollBack(d, o, pending[0], head);
  const fetched = await d.git(["fetch", "-q", o.remote, o.branch]);
  if (fetched.code !== 0) throw new Error(`git fetch: ${fetched.err}`);
  const to = await rev(d, `${o.remote}/${o.branch}`);
  const done = (outcome: DeployOutcome, lines: readonly string[] = []): DeployResult => ({
    outcome,
    from: head,
    to,
    lines,
  });
  if (to === head) {
    await d.tell(`[배포] 받을 새 코드가 없어요(배포본이 이미 ${short(head)})`);
    return done("nothing");
  }
  if (!o.force && d.state.read(BLOCKED) === to) {
    await d.tell(`[배포] ${short(to)} 는 전에 시험에 떨어져 되돌린 코드라 받지 않았어요(고친 커밋이 오거나 --force)`);
    return done("blocked", [`${short(to)} 는 전에 시험에 떨어져 되돌린 코드예요`]);
  }
  // A commit made in the live checkout itself would make the merge a no-op and the check test code nobody deployed.
  const behind = await d.git(["merge-base", "--is-ancestor", "HEAD", `${o.remote}/${o.branch}`]);
  if (behind.code !== 0) {
    const why = `배포본에 ${o.remote}/${o.branch} 에 없는 커밋이 있음(${short(head)})`;
    await d.tell(`[배포] 배포본을 건드리지 않았어요: ${why}`);
    return done("unsafe", [why]);
  }
  // Marked before the merge: a run that dies anywhere after it leaves code the next run must still check.
  d.state.write(PENDING, `${head} ${to}`);
  const ff = await d.git(["merge", "--ff-only", `${o.remote}/${o.branch}`]);
  if (ff.code !== 0) {
    d.state.write(PENDING, "");
    await d.tell(`[배포] ${short(head)} → ${short(to)} 를 못 받았어요(앞으로 감기 안 됨): ${ff.err.slice(0, 160)}`);
    return done("not-ff", [ff.err]);
  }
  return await keepOrRollBack(d, o, head, to);
};

/** Restarts on `to`, runs the check, and keeps `to` only if it passes; otherwise `from` comes back. */
const keepOrRollBack = async (d: DeployDeps, o: DeployOptions, from: string, to: string): Promise<DeployResult> => {
  const done = (outcome: DeployOutcome, lines: readonly string[] = []): DeployResult => {
    d.state.write(PENDING, "");
    return { outcome, from, to, lines };
  };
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
  const lines = [
    ...results.map(evalLine),
    ...stuck.map((s) => (s.startsWith("패키지") ? s : `다시 못 띄움: ${s}`)),
    ...(broke ? [broke] : []),
  ];
  // Every scenario skipped is no evidence the new code works: that counts as a failed check, not a pass.
  const unproven = !broke && o.evaluate !== false && !results.some((r) => r.status === "pass");
  if (unproven) lines.push("시험을 하나도 통과하지 못했어요(전부 건너뜀): 새 코드가 도는지 확인 못 함");
  if (!broke && !results.some((r) => r.status === "fail") && !stuck.length && !unproven) {
    const how = o.evaluate === false ? "시험 생략" : "시험 통과";
    await d.tell(`[배포] ${short(from)} → ${short(to)} 반영, ${how}${lines.length ? `\n${lines.join("\n")}` : ""}`);
    return done("deployed", lines);
  }
  // Put the old code back only if nobody moved the checkout or edited it meanwhile; otherwise leave it and say so.
  const now = await rev(d, "HEAD").catch((e: unknown) => `? (${e instanceof Error ? e.message : String(e)})`);
  const touched =
    now === to
      ? await unsafe(d, o.branch).catch((e: unknown) => `확인 실패: ${e instanceof Error ? e.message : String(e)}`)
      : `지금 ${short(now)}`;
  const back = touched ? undefined : await d.git(["reset", "--hard", from]);
  if (!back || back.code !== 0) {
    await d.tell(
      `[배포] ${short(to)} 시험 실패, 그런데 되돌리지 못했어요(${touched ?? back?.err.slice(0, 120)}). 확인이 필요해요\n${lines.join("\n")}`,
    );
    return done("rollback-failed", lines);
  }
  d.state.write(BLOCKED, to);
  await d.install();
  const again = await d.restart();
  const left = again.length ? ` (다시 못 띄운 것: ${again.join(", ")})` : "";
  await d.tell(`[배포] ${short(to)} 시험 실패 → ${short(from)} 로 되돌렸어요${left}\n${lines.join("\n")}`);
  return done("rolled-back", lines);
};

// The hourly loop: sync the backlog with live lanes, audit for missed work, start the next item
// that needs no decision, ask the lead the open questions, and record the run. It never merges,
// never pushes, never closes a pane and never edits a lane record. See docs/hourly-loop.md.
import { log } from "./backlog.ts";
import { chatLanes, type Deps } from "./harness.ts";
import { tellLead } from "./inbox.ts";
import { isOpenLane, isReopenable, startLane } from "./lanes.ts";
import { audit, HOUR } from "./loop-audit.ts";
import { acquire, holds, release } from "./loop-lock.ts";
import { briefPlacementProblem } from "./placement.ts";
import { refText } from "./refs.ts";
import type { Item, LaneStatus, LoopRun } from "./store-types.ts";
export { HOUR };
export const REMIND_HOURS = 6;
export const MAX_ATTEMPTS = 2;
export const MEM_FREE_MIN_PCT = 10;
export type LoopOpts = { interval?: number; maxLanes?: number; maxStarts?: number; maxLoad?: number; force?: boolean };

const PR_RE = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
export async function ghState(d: Deps, kind: "pr" | "issue", repo: string, n: string): Promise<string> {
  const r = await d.exec("gh", [kind, "view", n, "--repo", repo, "--json", "state"]);
  if (r.code !== 0)
    throw new Error(`gh ${kind} view ${repo}#${n}: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`);
  return String((JSON.parse(r.stdout) as { state?: string }).state);
}

// A yes holds after a dead lane (back to the front of the line); an unstarted item asks after MAX_ATTEMPTS.
function reopen(d: Deps, item: Item, run: LoopRun, why: string, wasApproved: boolean): void {
  item.status = wasApproved ? "approved" : "open";
  item.attempts += 1;
  if (!wasApproved && item.attempts >= MAX_ATTEMPTS)
    item.decision = `${why} ${item.attempts} times; retry, re-brief or drop?`;
  log(d, item, "reopen", `${why}${wasApproved ? " (승인 유지)" : ""}, attempt ${item.attempts}`);
  run.synced.push(`${item.id} reopened (${why}, attempt ${item.attempts})`);
}

async function sync(d: Deps, run: LoopRun): Promise<void> {
  for (const item of d.store.items()) {
    try {
      // The last press/drop/decide is the owner's answer; an approve after it is the one that holds.
      const lastWord = item.log.reduce((best, e, i) => (["approve", "drop", "decide"].includes(e.kind) ? i : best), -1);
      const approvedBeforeStart = lastWord >= 0 && item.log[lastWord]!.kind === "approve";
      const lane = d.store.lane(item.id);
      if (item.status === "running") {
        if (lane?.status === "done") {
          item.status = "done";
          log(d, item, "done", "lane done");
          run.synced.push(`${item.id} done (lane done)`);
        } else if (lane?.status === ("dropped" as LaneStatus)) {
          // approve/decide/drop refuse a running item, so it leaves `running` to ask; a yes keeps it approved.
          item.status = approvedBeforeStart ? "approved" : "open";
          if (!approvedBeforeStart) item.decision = `lane dropped; reopen it, fix the brief, or drop the item?`;
          run.findings.push(`${item.id} 는 레인이 dropped 라 멈췄다 (running 아님)`);
          run.named.push(item.id);
          log(d, item, "ask", "lane dropped");
        } else if (lane?.status === ("blocked" as LaneStatus)) {
          run.findings.push(`${item.id} 는 running 인데 레인이 blocked 다 (사람 결정 대기)`);
          run.named.push(item.id);
        } else if (!lane || !isOpenLane(lane.status)) {
          reopen(d, item, run, !lane ? "lane record missing" : `lane ${lane.status}`, approvedBeforeStart);
        } else if (lane.status === "ready") {
          const m = lane.final?.evidence.map((e) => PR_RE.exec(e)).find(Boolean);
          if (m && (await ghState(d, "pr", m[1]!, m[2]!)) === "MERGED") {
            item.status = "done";
            log(d, item, "done", `PR merged: dori done ${item.id}`);
            run.synced.push(`${item.id} done (PR merged)`);
            run.findings.push(`${item.id} READY and its PR merged: dori done ${item.id}`);
          }
        }
      } else if (item.status === "approved" && lane?.status === ("dropped" as LaneStatus)) {
        // A yes after the drop keeps the item approved and a run starts it; before the drop it still asks.
        if (!approvedBeforeStart && !item.decision) {
          item.status = "open";
          item.decision = `lane dropped; reopen it, fix the brief, or drop the item?`;
          log(d, item, "ask", item.decision);
        }
      } else if ((item.status === "open" || item.status === "approved") && item.source) {
        const [repo, n] = item.source.split("#");
        if ((await ghState(d, "issue", repo!, n!)) === "CLOSED") {
          item.status = "dropped";
          log(d, item, "drop", "source issue closed");
          run.synced.push(`${item.id} dropped (${item.source} closed)`);
        }
      }
    } catch (e) {
      run.findings.push(`gh: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function pull(
  d: Deps,
  run: LoopRun,
  maxLanes: number,
  maxStarts: number,
  maxLoad: number | undefined,
  nonce: string,
): Promise<void> {
  if (!d.store.roles().lead) {
    run.held.push("no lead pane registered");
    return;
  }
  const host = d.host();
  const chat = chatLanes(d.store.root);
  const open = d.store.lanes().filter((l) => isOpenLane(l.status) && !chat.includes(l.key)).length;
  let starts = Math.max(0, Math.min(maxLanes - open, maxStarts));
  const candidates = d.store
    .items()
    .filter((i) => (i.status === "open" || i.status === "approved") && !i.decision)
    .filter((i) => isReopenable(d.store.lane(i.id)?.status))
    .filter((i) => {
      const problem = briefPlacementProblem(i.brief);
      if (problem)
        run.findings.push(`${i.id} needs Placement, not started: ${problem.replaceAll("\n", " ")} -> fix ${i.brief}`);
      return !problem;
    })
    // A yes given in 도리방 is started before other open work; inside each group priority (1 first), age, then id.
    .sort(
      (a, b) =>
        (a.status === "approved" ? 0 : 1) - (b.status === "approved" ? 0 : 1) ||
        a.priority - b.priority ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
  const limit = maxLoad ?? host.cores,
    over = host.load1 > limit || host.memFreePct < MEM_FREE_MIN_PCT,
    busy = `load ${host.load1.toFixed(1)} (limit ${limit}), mem free ${host.memFreePct}%`;
  if (candidates.length > 0 && over) {
    run.held.push(`host busy: ${busy}`);
    starts = 0;
  }
  // A failed start counts toward MAX_ATTEMPTS and becomes a question, so it never blocks the items behind it.
  let tried = 0;
  for (; tried < Math.min(starts, candidates.length); tried++) {
    const item = candidates[tried]!;
    if (!holds(d, nonce)) {
      run.held.push("lock lost to another loop; no more starts this run");
      break;
    }
    try {
      await startLane(d, item.id, item.brief, { cwd: item.cwd });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      const lane = d.store.lane(item.id);
      if (!lane || !isOpenLane(lane.status) || lane.createdAt < run.at) {
        item.startFailures = (item.startFailures ?? 0) + 1;
        if (item.startFailures >= MAX_ATTEMPTS)
          item.decision = `lane start failed ${item.startFailures} times (${why.slice(0, 120)}); fix the brief or cwd, or drop?`;
        log(d, item, "start", `failed: ${why}`);
        run.findings.push(`start ${item.id} failed: ${why}`);
        continue;
      }
      run.findings.push(`${item.id} started in ${refText(lane.sessionRef)} but the lead was not told: ${why}`);
    }
    item.status = "running";
    // Pressed in 도리방 while the lane was being opened: the loop opened it, so the pending question is answered.
    delete item.decision;
    log(d, item, "start", "lane opened by the hourly loop");
    run.started.push(`${item.id} (p${item.priority})`);
  }
  const waiting = candidates.length - tried;
  if (waiting > 0)
    run.held.push(
      `${waiting} item(s) waiting: ${Math.max(0, maxLanes - open - run.started.length)} free of ${maxLanes} lanes, max ${maxStarts}/run`,
    );
}
function ask(d: Deps, run: LoopRun): void {
  const now = d.now();
  for (const item of d.store.items()) {
    if (item.status === "done" || !item.decision) continue;
    const line = `[DECIDE ${item.id}] ${item.decision} -> dori backlog approve ${item.id} | dori backlog decide ${item.id} --text '...' | dori backlog drop ${item.id}`;
    if (item.askedAt === undefined) {
      item.askedAt = now;
      log(d, item, "ask", item.decision);
      run.asked.push(line);
    } else if (item.remindedAt === undefined && now - item.askedAt >= REMIND_HOURS * HOUR) {
      item.remindedAt = now;
      log(d, item, "remind", item.decision);
      run.asked.push(`(reminder) ${line}`);
    }
  }
}
export function summary(run: LoopRun): string {
  const s = run.status!,
    kept = run.named.length ? ` (kept running: ${run.named.join(", ")})` : "";
  if (run.skipped) return `[LOOP ${new Date(run.at).toISOString().slice(0, 16)}Z] ${run.skipped}`;
  const lines = [
    `[LOOP ${new Date(run.at).toISOString().slice(0, 16)}Z] lanes ${s.lanes}/${s.maxLanes}${s.adhoc.length ? ` (not from backlog: ${s.adhoc.join(", ")})` : ""}${kept}` +
      ` | items open ${s.items.open} (decide ${s.items.decide}) approved ${s.items.approved} running ${s.items.running}` +
      ` | load ${s.host.load1.toFixed(1)}/${s.host.cores} mem-free ${s.host.memFreePct}%`,
  ];
  const parts = (["synced", "findings", "started", "held"] as const).filter((k) => run[k].length);
  lines.push(...parts.map((k) => `${k}: ${run[k].join("; ")}`));
  return [...lines, ...run.asked].join("\n");
}
/** One hourly pass; a skipped (stopped, locked, too soon) or failing run writes nothing. */
export async function loopTick(d: Deps, opts: LoopOpts = {}): Promise<LoopRun> {
  const interval = opts.interval ?? HOUR,
    last = d.store.lastRun(),
    maxLanes = opts.maxLanes ?? 3,
    maxStarts = opts.maxStarts ?? 2;
  const run: LoopRun = { at: d.now(), synced: [], findings: [], started: [], held: [], asked: [], named: [] };
  const skip = (why: string) => ({ ...run, skipped: why });
  const stopped = d.store.stop(),
    lock = acquire(d);
  if (stopped || "holder" in lock)
    return skip(stopped ? `stopped: ${stopped.reason}` : (lock as { holder: string }).holder);
  try {
    if (last && !opts.force && d.now() - last.at < interval)
      return skip(`ran ${Math.floor((d.now() - last.at) / 60_000)}m ago`);
    await sync(d, run);
    await audit(d, run);
    await pull(d, run, maxLanes, maxStarts, opts.maxLoad, lock.nonce);
    ask(d, run);
    const items = d.store.items();
    const running = new Set(items.filter((i) => i.status === "running").map((i) => i.id));
    const lanes = d.store.lanes().filter((l) => isOpenLane(l.status));
    run.status = {
      lanes: lanes.length,
      maxLanes,
      adhoc: lanes.filter((l) => !running.has(l.key)).map((l) => l.key),
      items: {
        open: items.filter((i) => i.status === "open").length,
        approved: items.filter((i) => i.status === "approved").length,
        decide: items.filter((i) => i.decision).length,
        running: running.size,
      },
      host: d.host(),
    };
    const record = d.store.saveRun(run);
    try {
      await tellLead(d, summary(run), "loop");
    } catch (e) {
      run.findings.push(`report to the lead failed: ${e instanceof Error ? e.message : String(e)}`);
      d.store.saveRun(run, record);
    }
    return run;
  } finally {
    release(d, lock.nonce);
  }
}
/**
 * How long to sleep: until the last stamp's next hour when that is still ahead (so runs keep their cadence after a
 * restart), otherwise a full interval. A stopped, locked-out or failing loop writes no stamp, so it waits an interval
 * between checks instead of spinning.
 */
export function msUntilNext(d: Deps, interval: number): number {
  const due = (d.store.lastRun()?.at ?? d.now()) + interval - d.now();
  return due > 0 ? Math.max(1000, due) : interval;
}

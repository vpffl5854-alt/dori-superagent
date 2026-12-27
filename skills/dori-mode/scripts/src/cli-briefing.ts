/** dori briefing [--no-send]: the morning briefing from Dori's own records, sent to the owner's 도리톡 (키키) only. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  type Briefing,
  keepsFacts,
  type LaneFact,
  laneSummary,
  plainPrompt,
  renderBriefing,
  sourceName,
} from "./briefing.ts";
import { approvedItems, pendingBacklog } from "./briefing-backlog.ts";
import { type DoritalkBriefingConfig, postDoritalk } from "./briefing-doritalk.ts";
import { retried } from "./doritalk-notify.ts";
import type { Command } from "./cli-context.ts";
import { sendApprovals } from "./cli-dorichat.ts";
import { pendingFixes, sendFixes } from "./cli-fixer-decide.ts";
import { fixLine } from "./fixer.ts";
import { clearQueue, readQueue } from "./cli-notify.ts";
import { sessionCalls } from "./cli-route.ts";
import { askOmoProvider, splitModel } from "./omo-provider.ts";
import { run } from "./run.ts";

export type BriefingConfig = {
  /**
   * Kept for older configs and not run: the briefing goes to 도리톡 (briefing-doritalk.ts) and no longer to Telegram.
   */
  readonly notifyArgv?: readonly string[];
  /**
   * The model ("provider/model" on one of OmO's providers) that rewrites the briefing in plain Korean, asked directly
   * (omo-provider.ts); the plain version goes out when it fails or changes a number or link. `omo` is no longer read.
   */
  readonly omo?: string;
  readonly model?: string;
  /** Prints one line of weather; the briefing says "미연결" when absent. */
  readonly weatherArgv?: readonly string[];
  /** The same briefing as a card in 도리톡's 도리 room (briefing-doritalk.ts); on unless false. */
  readonly doritalk?: DoritalkBriefingConfig;
};

/** Nothing older than this counts as "since the last briefing", even when the last one never ran. */
const MAX_WINDOW_MS = 36 * 3_600_000;
/** How much of a fault line has to match for two lines to count as the same fault. */
const FAULT_HEAD = 50;

const readJson = <T>(path: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
};
const files = (dir: string, ext: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(ext))
        .map((f) => join(dir, f))
    : [];

/** Deploys that went live since the last briefing (deploy-tell.ts keeps them out of 도리방); cleared once sent. */
export const deployBriefing = (state: string): { readonly lines: string[]; readonly clear: () => void } => {
  const path = join(state, "deploy-tell-briefing.jsonl");
  return {
    lines: existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [],
    clear: () => rmSync(path, { force: true }),
  };
};

type Lane = {
  key?: string;
  status?: string;
  final?: { text?: string };
  log?: { kind?: string; at?: number; text?: string }[];
  lastActivityAt?: number;
};

const lanes = (home: string, since: number, chat: readonly string[]) => {
  const out = { finished: [] as LaneFact[], working: [] as LaneFact[], lost: [] as LaneFact[] };
  for (const path of files(join(home, "lanes"), ".json")) {
    const l = readJson<Lane>(path);
    if (!l?.key || chat.includes(l.key)) continue;
    const last = l.log?.at(-1);
    const changed = (last?.at ?? l.lastActivityAt ?? 0) >= since;
    const fact = { key: l.key, summary: laneSummary(l.final?.text ?? last?.text) };
    if (l.status === "working") out.working.push(fact);
    else if (changed && (l.status === "done" || l.status === "ready")) out.finished.push(fact);
    else if (changed && l.status === "lost") out.lost.push(fact);
  }
  return out;
};

const faults = (state: string, logs: string, since: number): string[] => {
  const seen = readJson<{ seen?: Record<string, { count?: number; lastAt?: string; file?: string }> }>(
    join(state, "incidents.json"),
  );
  // One fault often logs with a different URL or id each time: lines that start alike are one line with the counts summed.
  const grouped = new Map<string, number>();
  for (const [sig, v] of Object.entries(seen?.seen ?? {})) {
    if (Date.parse(v.lastAt ?? "") < since) continue;
    const head = `${sourceName(v.file ?? "로그")}: ${sig.slice(0, FAULT_HEAD)}`;
    grouped.set(head, (grouped.get(head) ?? 0) + (v.count ?? 1));
  }
  const out = [...grouped].map(([head, n]) => `${head} (${n}회)`);
  const sns = join(state, "sns", "errors.jsonl");
  const broken = new Set<string>();
  for (const line of existsSync(sns) ? readFileSync(sns, "utf8").split("\n") : []) {
    const e = safe(line);
    if (e && Date.parse(e.at ?? "") >= since) broken.add(`${e.platform}.${e.field}`);
  }
  if (broken.size > 0) out.push(`SNS 셀렉터 깨짐: ${[...broken].join(", ")}`);
  const shortsErr = join(logs, "shorts-daily.err.log");
  const told = out.some((l) => l.startsWith(sourceName("shorts-daily.err.log")));
  if (!told && existsSync(shortsErr) && statSync(shortsErr).mtimeMs >= since) {
    const last = readFileSync(shortsErr, "utf8").trim().split("\n").at(-1);
    if (last) out.push(`${sourceName("shorts-daily.err.log")}: ${last}`);
  }
  return out;
};
const safe = (line: string): { at?: string; platform?: string; field?: string } | undefined => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

const shorts = (state: string, since: number): string[] =>
  files(join(state, "shorts", "jobs"), "")
    .map((dir) => readJson<{ url?: string; at?: string; meta?: { title?: string } }>(join(dir, "youtube.json")))
    .filter(
      (y): y is { url: string; at: string; meta?: { title?: string } } => !!y?.url && Date.parse(y.at ?? "") >= since,
    )
    .map((y) => `${y.meta?.title ?? "쇼츠"} ${y.url}`);

const monthCost = (sessionsDir: string, now: Date) => {
  const month = now.toISOString().slice(0, 7);
  try {
    const calls = sessionCalls(sessionsDir).filter((c) => c.month === month);
    const total = calls.reduce((s, c) => s + (c.costKnown ? c.cost : 0), 0);
    return { month, total, calls: calls.length, unknown: calls.filter((c) => !c.costKnown).length };
  } catch {
    return undefined;
  }
};

const briefing: Command = async ({ values, config }) => {
  const cfg = (config as { briefing?: BriefingConfig; sns?: { notifyArgv?: readonly string[] } }).briefing ?? {};
  const home = dirname(config.stateDir);
  const statePath = join(config.stateDir, "briefing.json");
  const now = new Date();
  const lastAt = readJson<{ at?: string }>(statePath)?.at;
  const since = Math.max(Date.parse(lastAt ?? "") || 0, now.getTime() - MAX_WINDOW_MS);
  const chat = (config as { chatLanes?: readonly string[] }).chatLanes ?? [];
  const pending = pendingBacklog(home, config.stateDir);
  const waiting = approvedItems(
    home,
    config.stateDir,
    files(join(home, "lanes"), ".json").map((f) => basename(f, ".json")),
  );
  const deploys = deployBriefing(config.stateDir);
  let weather: string | undefined;
  if (cfg.weatherArgv?.length) {
    const r = await run([...cfg.weatherArgv], { timeoutMs: 60_000 });
    weather = r.code === 0 ? r.out.trim().split("\n")[0] : "확인 못 함";
  }
  const b: Briefing = {
    now,
    ...lanes(home, since, chat),
    faults: faults(config.stateDir, join(home, "logs"), since),
    shorts: shorts(config.stateDir, since),
    alerts: readQueue(config).map((q) => `${q.source}: ${q.text}`),
    // Every undecided item gets a button, so the section and the keyboard name the same items; those with a question
    // also say the question, those without are a plain yes to start.
    approvals: pending.map((p) => (p.question ? `${p.label}: ${p.question}` : `${p.label} (질문 없음, 시작 승인)`)),
    fixes: pendingFixes(config).map((p) => fixLine(p.key, p.result)),
    deploys: deploys.lines,
    ...(() => {
      const c = monthCost(config.sessionsDir, now);
      return c ? { cost: c } : {};
    })(),
    ...(waiting.length === 0 ? {} : { approved: waiting }),
    ...(weather === undefined ? {} : { weather }),
  };
  const raw = renderBriefing(b);
  let text = raw;
  const ref = splitModel(cfg.model ?? config.defaultModel);
  if (ref) {
    const r = await askOmoProvider(ref.provider, ref.model, plainPrompt(raw), 180_000, 32_000);
    const plain = "text" in r ? r.text : "";
    if (plain && keepsFacts(raw, plain)) text = plain;
    else console.log(`BRIEFING_PLAIN_SKIPPED ${"error" in r ? r.error : "(numbers or links changed)"}`);
  }
  // Only --no-send prints the text: the launchd log is scanned for faults, and a briefing quoting yesterday's errors
  // would be read back as new ones.
  if (values["no-send"] === true) return console.log(text);
  // 도리톡 only: the Telegram send (briefing.notifyArgv) is skipped, and its failure is what kept the card from going
  // out at all (no SENT line, no cleanup, no buttons). The card is the check now: when 도리톡 does not take it, nothing
  // is marked as sent, so the next run says the same night again.
  const dt = await retried(() =>
    postDoritalk(
      cfg.doritalk,
      text,
      pending.map((p) => ({
        id: p.id,
        label: p.question ? `${p.label}: ${p.question}` : `${p.label} (질문 없음, 시작 승인)`,
      })),
    ),
  );
  if (dt !== "sent") {
    console.log(dt === "off" ? "BRIEFING_DORITALK_OFF" : `BRIEFING_DORITALK_FAILED ${dt}`);
    return;
  }
  mkdirSync(config.stateDir, { recursive: true });
  writeFileSync(statePath, JSON.stringify({ at: now.toISOString() }));
  console.log("BRIEFING_DORITALK_SENT");
  clearQueue(config);
  deploys.clear();
  const buttons = await sendApprovals(
    config,
    pending.map((p) => ({ id: p.id, label: p.label })),
  ).catch((e) => {
    console.log(`BRIEFING_BUTTONS_FAILED ${String(e).slice(0, 200)}`);
    return false;
  });
  if (buttons) console.log(`BRIEFING_BUTTONS ${pending.length}`);
  const fixes = await sendFixes(config).catch((e) => {
    console.log(`BRIEFING_FIXES_FAILED ${String(e).slice(0, 200)}`);
    return 0;
  });
  if (fixes) console.log(`BRIEFING_FIXES ${fixes}`);
};

export const briefingCommands: Readonly<Record<string, Command>> = { briefing };

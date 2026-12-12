/** dori incidents [--report]: Dori's own logs scanned for repeating faults; with --report each becomes issue + backlog. */
import {
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
  writeFileSync,
  closeSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type Cli, type Command, die } from "./cli-context.ts";
import { fill } from "./config.ts";
import { cfgOf, itemSource, openLanes } from "./fixer-places.ts";
import { takenStore } from "./fixer-taken.ts";
import { incidentBrief, incidentKey, issueBody, issueTitle, laneHolds } from "./incidents.ts";
import { type IncidentFile, issueSig, issueStands, planScan } from "./incident-scan.ts";
import { run } from "./run.ts";

export type IncidentsConfig = {
  /** `owner/repo` the issues go to. */
  readonly repo?: string;
  readonly threshold?: number;
  readonly logDir?: string;
  /** Tells the owner (`{text}`) and the lead (`{text}`) about a new incident. */
  readonly notifyArgv?: readonly string[];
  readonly leadArgv?: readonly string[];
  /** The harness CLI argv prefix for `backlog add` (for example env DORI_HOME=… bun …/src/cli.ts). */
  readonly harness?: readonly string[];
  readonly noise?: readonly string[];
};

/** A first look reads only the last part of a long log: years of old noise are not today's fault. */
const FIRST_LOOK = 200_000;
const MAX_REPORTS_PER_RUN = 3;
const STALE_MS = 2 * 86_400_000;

const readFrom = (path: string, offset: number, _at: number): { text: string; size: number } => {
  const size = statSync(path).size;
  const start = offset > size ? 0 : offset;
  if (size === start) return { text: "", size };
  const buf = Buffer.alloc(size - start);
  const fd = openSync(path, "r");
  readSync(fd, buf, 0, buf.length, start);
  closeSync(fd);
  return { text: buf.toString("utf8"), size };
};

const readAfter = (path: string): IncidentFile => {
  const st = statSync(path);
  return { offset: 0, mtimeMs: st.mtimeMs, size: st.size };
};

/** One scan, with every outside answer passed in: which logs, which lanes are open, which issues still stand. */
const incidentScan = async (ctx: Cli, cfg: IncidentsConfig) => {
  const home = cfgOf(ctx.config).home;
  const logDir = cfg.logDir ?? join(dirname(ctx.config.stateDir), "logs");
  const statePath = join(ctx.config.stateDir, "incidents.json");
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { offsets: {}, seen: {} };
  const taken = takenStore(cfgOf(ctx.config).dir, home);
  const lanes = openLanes(home);
  const plan = await planScan({
    state,
    logs: existsSync(logDir) ? readdirSync(logDir).filter((n) => n.endsWith(".log")) : [],
    logDir,
    ...(cfg.noise ? { noise: cfg.noise } : {}),
    threshold: cfg.threshold ?? 3,
    at: new Date().toISOString(),
    now: Date.now(),
    firstLook: FIRST_LOOK,
    staleMs: STALE_MS,
    read: readFrom,
    stat: readAfter,
    held: (sig) => {
      const lane = laneHolds(sig, lanes, taken.of, (k) => itemSource(home, k), issueSig, taken.keys());
      if (lane) console.log(`INCIDENT_SKIP ${incidentKey(sig)} held by lane ${lane}`);
      return lane;
    },
    issueOpen: async (issue: string) =>
      !issueStands(await run(["gh", "issue", "view", issue, "--json", "state"], { timeoutMs: 30_000 })),
  });
  return { state: plan.state, due: plan.due, statePath };
};

const incidents: Command = async (ctx) => {
  const { values, config } = ctx;
  const cfg = (config as { incidents?: IncidentsConfig }).incidents ?? {};
  const scan = await incidentScan(ctx, cfg);
  let state = scan.state;
  for (const sig of scan.due)
    console.log(
      `INCIDENT ${incidentKey(sig)} ${state.seen[sig]?.count}x ${state.seen[sig]?.file} ${JSON.stringify(sig)}`,
    );
  if (values["report"] === true && scan.due.length > 0) {
    const repo = cfg.repo ?? die("no incidents.repo configured");
    const briefs = join(config.stateDir, "incidents");
    mkdirSync(briefs, { recursive: true });
    for (const sig of scan.due.slice(0, MAX_REPORTS_PER_RUN)) {
      const seen = state.seen[sig];
      if (!seen) continue;
      const key = incidentKey(sig);
      const body = issueBody(sig, seen);
      const r = await run(
        ["gh", "issue", "create", "-R", repo, "--title", issueTitle(sig), "--body", body, "--label", "auto-incident"],
        { timeoutMs: 60_000 },
      );
      if (r.code !== 0) {
        console.log(`INCIDENT_REPORT_FAILED ${key} ${r.err.slice(0, 160)}`);
        continue;
      }
      const url = r.out.trim().split("\n").pop() ?? "";
      state = { ...state, seen: { ...state.seen, [sig]: { ...seen, issue: url } } };
      const brief = join(briefs, `${key}.md`);
      writeFileSync(brief, incidentBrief(key, sig, url, body));
      if (cfg.harness?.length)
        await run(
          [...cfg.harness, "backlog", "add", key, "--brief", brief, "--title", issueTitle(sig), "--priority", "3"],
          { timeoutMs: 60_000 },
        );
      const text = `🚨 [고장 신고] ${seen.file}에서 같은 고장이 ${seen.count}번 났다:\n${sig.slice(0, 160)}\n이슈: ${url}\n리드가 바로 고친다(백업을 만들어 되돌릴 수 있을 때만, 아니면 먼저 묻는다) (${key}).`;
      for (const argv of [cfg.notifyArgv, cfg.leadArgv])
        if (argv?.length) await run(fill(argv, { text }), { timeoutMs: 60_000 });
      console.log(`INCIDENT_REPORTED ${key} ${url}`);
    }
  }
  writeFileSync(scan.statePath, JSON.stringify(state, null, 2));
};

export const incidentsCommands: Readonly<Record<string, Command>> = { incidents };

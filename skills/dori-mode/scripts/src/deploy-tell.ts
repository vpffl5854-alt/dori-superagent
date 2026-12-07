/**
 * Who hears a deploy result: the owner (지브, 도리방) only when something needs him — a rollback, a rollback that
 * failed, a change the gate cannot check — and the lead's inbox for every outcome, since it started the deploy.
 * A result that was deployed keeps away from 도리방 and waits for the morning briefing instead, and the same result
 * for the same commit is not sent twice within an hour, so a lead that deploys again and again cannot flood the room.
 * This is a leaf: the gate, the checks and the command all import it, so it never imports back.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DoriConfig } from "./config.ts";
import { dorichatBot } from "./dorichat-bot.ts";
import { run } from "./run.ts";

export type DeployOutcome =
  | "nothing"
  | "busy"
  | "unsafe"
  | "blocked"
  | "not-ff"
  | "deployed"
  | "rolled-back"
  | "rollback-failed"
  | "needs-check";
export type TellKind = DeployOutcome | "pkg" | "error";

/** Scenarios the gate does not run yet; a change that needs one is not deployed without the owner's `--force`. */
export const NOT_IN_GATE: ReadonlySet<string> = new Set(["디코도리", "사파리 확장"]);

/** Brackets the kind when it is not one the outcome already names: the package refusal says so in front. */
export const markTell = (kind: DeployOutcome | "pkg", text: string): string =>
  kind === "pkg" ? `[pkg] ${text}` : text;

/** How long the same result for the same commit stays quiet in the owner's room. */
export const QUIET_MS = 3_600_000;

/** Outcomes the owner must hear in 도리방 at once; everything else waits in the briefing or stays in the inbox. */
const URGENT: ReadonlySet<string> = new Set(["rolled-back", "rollback-failed", "needs-check"]);

/** The line a deploy command prints when it ends (`DEPLOY <outcome> from -> to`), naming the outcome the gate told. */
export const viaLine = (out: string): string => /^DEPLOY (\S+)/m.exec(out)?.[1] ?? "error";

/** The kind, and the commit it was taking, named by the gate's own message (the gate and the command share its format). */
export const readTell = (text: string): { kind: TellKind; to: string } => ({
  kind: /^\[pkg\]/.test(text) ? "pkg" : (viaLine(text) as TellKind),
  to: /^\[배포\] [0-9a-f]{7,40} → ([0-9a-f]{7,40})/.exec(text)?.[1] ?? "",
});

export type DeployTell = {
  readonly outcome: DeployOutcome | "error";
  /** The commit being taken; empty when the deploy never got as far as naming one. */
  readonly to?: string;
  /** A line that carries its kind in brackets (a package refusal inside the gate); the rest name it in `outcome`. */
  readonly kind?: TellKind;
  readonly text: string;
};

export type DeployTellDeps = {
  readonly now: () => number;
  readonly room: (text: string) => unknown;
  readonly lead: (text: string) => unknown;
  readonly log?: (text: string) => void;
  readonly briefing?: {
    readonly append: (line: string) => void;
  };
  readonly sent: {
    readonly read: () => string | undefined;
    readonly write: (v: string) => void;
  };
};

type Seen = Record<string, number>;

export const tellKey = (t: DeployTell): string => `${t.kind ?? t.outcome} ${t.to || "?"}`;

/** A line says what happened in brackets: `[rolled-back] [배포] …`, or the `[배포]` every deploy line starts with. */
export const withoutMark = (text: string): string => text.replace(/^\[[a-z-]+\]\s/, "");

const parse = (raw: string | undefined): Seen => {
  try {
    const v = JSON.parse(raw ?? "") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Seen) : {};
  } catch {
    return {};
  }
};

export const deliverDeployTell = async (
  d: DeployTellDeps,
  t: DeployTell,
): Promise<{ room: boolean; lead: boolean }> => {
  d.log?.(t.text);
  const lead = await (async () => {
    try {
      await d.lead(t.text.slice(0, 1500));
      return true;
    } catch {
      return false;
    }
  })();
  const urgent = URGENT.has(t.kind ?? t.outcome);
  const key = tellKey(t);
  const seen = parse(d.sent.read());
  const quiet = (seen[key] ?? 0) > d.now() - QUIET_MS;
  const room = urgent && !quiet;
  if (room) {
    try {
      await d.room(`[회귀 시험] ${withoutMark(t.text)}`);
    } catch {
      // the deploy log still has the line
    }
    seen[key] = d.now();
    d.sent.write(JSON.stringify(seen));
  } else if (t.outcome === "deployed") {
    d.briefing?.append(withoutMark(t.text).split("\n")[0] ?? t.text);
  }
  return { room, lead };
};

/** The seen map on disk (`<stateDir>/deploy-tell.json`), so an hour of quiet survives a restart of the deploy. */
export const fileSent = (path: string): DeployTellDeps["sent"] => ({
  read: () => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
  write: (v) => {
    mkdirSync(join(path, ".."), { recursive: true });
    // Whole-file swap, so a deploy starting mid-write never reads half a file.
    writeFileSync(`${path}.tmp`, v, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  },
});

/** The deploys that went live wait here for the morning briefing instead of ringing 도리방. */
export const briefingPath = (stateDir: string) => join(stateDir, "deploy-tell-briefing.jsonl");

/** The edge of the deploy command: 도리방 through the owner's bot, the lead's inbox, the briefing file, the seen map. */
export const deployTell = async (config: DoriConfig, told: string | DeployTell): Promise<void> => {
  const bot = dorichatBot(config);
  const named = typeof told === "string" ? readTell(told) : { kind: told.kind ?? told.outcome, to: told.to ?? "" };
  const harness = (config as { incidents?: { harness?: readonly string[] } }).incidents?.harness;
  const deps: DeployTellDeps = {
    now: Date.now,
    log: console.log,
    room: (t) => bot?.cfg.chatId && bot.tg.send({ chatId: bot.cfg.chatId }, `[회귀 시험] ${withoutMark(t)}`),
    lead: (t) => harness?.length && run([...harness, "send", "lead", "--text", t.slice(0, 1500)]),
    briefing: { append: (l) => appendFileSync(briefingPath(config.stateDir), `${l}\n`) },
    sent: fileSent(join(config.stateDir, "deploy-tell.json")),
  };
  const outcome = named.kind === "pkg" ? "rollback-failed" : named.kind;
  const to = named.to === "" ? {} : { to: named.to };
  await deliverDeployTell(deps, { outcome, ...to, text: typeof told === "string" ? told : told.text });
};

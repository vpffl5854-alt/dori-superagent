/** dori mac …: 슈퍼도리 컴퓨터 유즈 on OmO's desktop engine (see mac-jobs.ts for where a task runs). */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { die, type Command } from "./cli-context.ts";
import { kstDay } from "./decisions.ts";
import { findWindow, type MacTask, parseSteps, SELFTEST, type Win } from "./mac.ts";
import { enginePath, openEngine } from "./mac-engine.ts";
import { applyConsent, scanConsent } from "./mac-consent.ts";
import { doAndReport } from "./mac-do.ts";
import { type MacHost, superagentHost } from "./mac-host.ts";
import { isPowerJob, type PowerJob, power, powerDeps, powerOk, powerSay } from "./mac-power.ts";
import { dropQueuedPower, reportQueuedPower } from "./mac-power-queue.ts";
import {
  decidePending,
  dequeue,
  enqueue,
  execute,
  inHerdr,
  isStopped,
  macConfig,
  macDir,
  newId,
  report,
  runAndReport,
  stopPath,
  submit,
} from "./mac-jobs.ts";

type Recipes = Record<string, MacTask>;
const CONSENT_EVERY_MS = 10_000;
const recipesPath = (host: MacHost): string => macDir(host, "recipes.json");
const readRecipes = (host: MacHost): Recipes =>
  existsSync(recipesPath(host)) ? (JSON.parse(readFileSync(recipesPath(host), "utf8")) as Recipes) : {};

const taskFrom = (opt: (n: string) => string | undefined): MacTask => {
  const app = opt("app") ?? die("needs --app APP");
  const steps = parseSteps(opt("steps") ?? die('needs --steps "a,b,c"'));
  const expect = opt("expect");
  return { app, steps, ...(expect ? { expect } : {}) };
};

const printSubmitted = (s: Awaited<ReturnType<typeof submit>>): void => {
  if (typeof s === "string") return;
  console.log(`MAC_${s.result.ok ? "OK" : "FAIL"} ${s.result.shown.slice(0, 3).join(", ")} ${s.result.note}`.trim());
  if (!s.result.ok) process.exitCode = 1;
};

/** Runs an engine request right here (inside Herdr) and prints it. */
const direct = async (host: MacHost, fn: (call: (m: string, p?: object) => Promise<unknown>) => Promise<void>) => {
  if (!inHerdr()) die("the engine only starts inside a Herdr terminal");
  const path = enginePath(macConfig(host).engine) ?? die("no OmO desktop engine found");
  const { engine } = await openEngine(path);
  try {
    await fn(async (m, p) => (await engine.call(m, p as Record<string, unknown>)).result);
  } finally {
    await engine.close();
  }
};

type SelftestState = { okDay?: string; failDay?: string };

/** 6 × 7 on Calculator; with --report a failure tells 도리방 once a day, and a day already passed is skipped. */
export const selftest = async (host: MacHost, withReport: boolean): Promise<void> => {
  const statePath = macDir(host, "selftest.json");
  const state: SelftestState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
  const today = kstDay(new Date());
  if (withReport && state.okDay === today) return void console.log("MAC_SELFTEST_SKIP passed today");
  const { run } = host;
  const wasOpen = (await run(["pgrep", "-x", "Calculator"], { timeoutMs: 10_000 })).code === 0;
  if (!wasOpen) {
    await run(["open", "-g", "-a", "Calculator"], { timeoutMs: 20_000 });
    await Bun.sleep(2_000);
  }
  const r = await execute(host, SELFTEST);
  if (!wasOpen) await run(["osascript", "-e", 'quit app "Calculator"'], { timeoutMs: 20_000 });
  if (r.note.includes("잠겨")) return void console.log("MAC_SELFTEST_SKIP screen locked");
  console.log(`MAC_SELFTEST ${r.ok ? "ok" : "fail"} ${r.note}`.trim());
  if (r.ok) state.okDay = today;
  else if (withReport && state.failDay !== today) {
    state.failDay = today;
    await report(
      host,
      SELFTEST,
      r,
      "[맥 자가 시험 실패] OmO 화면 엔진이 이상해요. OmO 업데이트 뒤라면 손을 갈아 끼워야 할 수 있어요.\n",
    );
  }
  writeFileSync(statePath, JSON.stringify(state));
  if (!r.ok) process.exitCode = 1;
};

/**
 * A queued power-off in the 맥손 tab: only what did not go out is told (a real one takes the Mac down). One that waited
 * past its TTL (a 멈춰, a long `mac do`) is dropped with a word to 도리방 instead of turning the Mac off hours late.
 */
const reportPower = async (host: MacHost, job: PowerJob, now = Date.now()): Promise<void> => {
  const chat = job.send ? host.chat() : undefined;
  const say = async (text: string) => void (await chat?.send(text));
  const out = await reportQueuedPower(job, now, { power: () => power(job.power, powerDeps(host)), say });
  const missed = out === undefined ? undefined : powerSay(out);
  if (missed) await say(missed);
};
/** The 맥손 tab: works the queue, and runs the self-test once a day. */
const serve = async (host: MacHost): Promise<never> => {
  if (!inHerdr()) die("mac serve runs in a Herdr terminal (the 맥손 tab)");
  console.log("MAC_SERVE_READY");
  let nextTest = 0;
  let nextConsent = 0;
  for (;;) {
    try {
      // Permission prompts: new ones go to 도리방, the owner's presses are pressed (mac-consent.ts).
      if (Date.now() >= nextConsent) {
        nextConsent = Date.now() + CONSENT_EVERY_MS;
        const path = enginePath(macConfig(host).engine);
        if (path) {
          const { engine } = await openEngine(path);
          try {
            await applyConsent(engine, host);
            await scanConsent(engine, host);
          } finally {
            await engine.close();
          }
        }
      }
      const job = isStopped(host) ? undefined : dequeue(host);
      if (job) {
        // A marker while a job runs, so a deploy restarting this tab waits for it instead of killing it midway.
        writeFileSync(macDir(host, "working"), `${process.pid} ${job.id}`);
        try {
          await (isPowerJob(job)
            ? reportPower(host, job)
            : "goal" in job
              ? doAndReport(host, job.id, job.goal, job.send, job.reply)
              : runAndReport(host, job));
        } finally {
          rmSync(macDir(host, "working"), { force: true });
        }
      } else if (Date.now() >= nextTest) {
        nextTest = Date.now() + 3_600_000;
        await selftest(host, true);
      }
    } catch (e) {
      console.log(`MAC_SERVE_ERROR ${String(e).slice(0, 200)}`);
    }
    await Bun.sleep(3_000);
  }
};

const mac: Command = async ({ positionals, opt, values, config }) => {
  const host = superagentHost(config);
  const [sub, a, b] = positionals;
  const send = values["no-send"] !== true;
  if (sub === "windows")
    return direct(host, async (call) => {
      for (const w of ((await call("windows")) as Win[]) ?? []) console.log(`${w.id}\t${w.app}\t${w.title}`);
    });
  if (sub === "look")
    return direct(host, async (call) => {
      const app = opt("app") ?? die("look needs --app APP");
      const w = findWindow(((await call("windows")) as Win[]) ?? [], app) ?? die(`no window for ${app}`);
      console.log(
        ((await call("ax.snapshot", { target: w.id, opts: { all: true, maxNodes: 400 } })) as { text: string }).text,
      );
    });
  if (sub === "press") return printSubmitted(await submit(host, taskFrom(opt), send));
  if (sub === "power") {
    if (values["queue"] === true && ["sleep", "restart", "shutdown"].includes(a ?? "")) {
      const id = newId();
      enqueue(host, { id, goal: `mac power ${a}`, send, power: a, at: Date.now() } as PowerJob);
      return void console.log(`MAC_QUEUED ${id} power ${a}`);
    }
    const out = await power(a, powerDeps(host));
    console.log(out);
    if (!powerOk(out)) process.exitCode = 1;
    return;
  }
  if (sub === "do") {
    const goal = opt("text") ?? die('do needs --text "맥에서 할 일"');
    const id = newId();
    // --queue: hand it to the 맥손 tab even from a Herdr terminal (the lead must not stand still for minutes).
    // --reply "cmd args": the result also goes to that command, e.g. "doritalk-say --as m_x" for a 도리톡 room.
    const reply = opt("reply")?.split(/\s+/).filter(Boolean);
    if (!inHerdr() || values["queue"] === true) {
      enqueue(host, { id, goal, send, ...(reply?.length ? { reply } : {}) });
      return void console.log(`MAC_QUEUED ${id}`);
    }
    if (!(await doAndReport(host, id, goal, send, reply))) process.exitCode = 1;
    return;
  }
  if (sub === "recipe" && a === "save" && b) {
    writeFileSync(recipesPath(host), JSON.stringify({ ...readRecipes(host), [b]: taskFrom(opt) }, null, 2));
    return void console.log(`MAC_RECIPE_SAVED ${b}`);
  }
  if (sub === "recipe" && a === "list")
    return void console.log(
      Object.entries(readRecipes(host))
        .map(([n, t]) => `${n}\t${t.app}\t${t.steps.join(" → ")}${t.expect ? `\t= ${t.expect}` : ""}`)
        .join("\n") || "(레시피 없음)",
    );
  if (sub === "recipe" && a === "run" && b)
    return printSubmitted(await submit(host, readRecipes(host)[b] ?? die(`no recipe ${b}`), send));
  if (sub === "stop") {
    writeFileSync(stopPath(host), new Date().toISOString());
    const dropped = dropQueuedPower(host);
    return void console.log(`MAC_STOPPED${dropped.length ? ` dropped-power=${dropped.join(",")}` : ""}`);
  }
  if (sub === "resume") {
    rmSync(stopPath(host), { force: true });
    return void console.log("MAC_RESUMED");
  }
  if ((sub === "approve" || sub === "drop") && a)
    return void console.log(
      decidePending(host, a, sub === "approve")
        ? `MAC_${sub === "approve" ? "APPROVED" : "DROPPED"} ${a}`
        : `MAC_NO_PENDING ${a}`,
    );
  if (sub === "selftest") return selftest(host, values["report"] === true);
  if (sub === "serve") return serve(host);
  die(
    "mac windows | look --app A | do --text G [--queue] [--reply CMD] | press --app A --steps S [--expect V] [--no-send] | power sleep|restart|shutdown | recipe save|run N | recipe list | stop | resume | approve|drop ID | selftest [--report] | serve",
  );
};

export const macCommands: Readonly<Record<string, Command>> = { mac };

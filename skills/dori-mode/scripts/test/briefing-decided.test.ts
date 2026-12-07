/** The morning briefing asks only what the owner has not answered: a press in 도리방 is recorded and never asked again. */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { approvedItems, pendingBacklog } from "../src/briefing-backlog.ts";
import { briefingCommands } from "../src/cli-briefing.ts";
import { makeCli } from "../src/cli-context.ts";
import type { DoriConfig } from "../src/config.ts";
import { fakeClock } from "./fakes.ts";

const world = (
  items: Record<string, { status?: string; title?: string; decision?: string }>,
  decided: string[] = [],
) => {
  const home = mkdtempSync(join(tmpdir(), "briefing-decided-"));
  const stateDir = join(home, "state");
  mkdirSync(join(home, "backlog"), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  for (const [id, b] of Object.entries(items))
    writeFileSync(join(home, "backlog", `${id}.json`), JSON.stringify({ id, title: id, status: "open", ...b }));
  writeFileSync(
    join(stateDir, "dorichat-decided.json"),
    JSON.stringify(Object.fromEntries(decided.map((d) => [d, "go"]))),
  );
  return { home, stateDir };
};

test("an item the owner already pressed on is not a button again, whatever its backlog status says", () => {
  const { home, stateDir } = world(
    {
      "pressed-open": { title: "hunt-bun-1: oven-sh/bun#1" },
      "pressed-dropped": { status: "dropped", title: "pressed-dropped" },
      "never-pressed": { title: "hunt-bun-2: oven-sh/bun#2" },
      "raised-question": { title: "pick-db", decision: "postgres or sqlite?" },
      "weird id": { title: "cannot be a button" },
      "pressed-approved": { status: "approved", title: "pressed-approved" },
    },
    ["pressed-open", "pressed-dropped", "pressed-approved"].map((id) => id),
  );
  expect(pendingBacklog(home, stateDir)).toEqual([
    { id: "raised-question", label: "raised-question" },
    { id: "never-pressed", label: "#2" },
  ]);
});

test("approved, running and any pressed item are the waiting line; a pressing with no backlog file is kept by id", () => {
  const { home, stateDir } = world(
    {
      approved: { status: "approved", title: "fix-a" },
      running: { status: "running", title: "fix-b" },
      "pressed-but-not-yet-approved": { title: "fix-c" },
      open: { title: "fix-d" },
      done: { status: "done", title: "fix-e" },
    },
    ["pressed-but-not-yet-approved", "gone-item"],
  );
  expect(approvedItems(home, stateDir).sort()).toEqual(["fix-a", "fix-b", "fix-c", "gone-item"]);
});

test("the briefing names only undecided questions and says the approved ones in one line", async () => {
  const { home, stateDir } = world(
    {
      pressed: { title: "hunt-bun-1: oven-sh/bun#1" },
      waiting: { title: "hunt-bun-2: oven-sh/bun#2", decision: "postgres or sqlite?" },
      approved: { status: "approved", title: "fix-a" },
    },
    ["pressed", "old"],
  );
  const config = {
    stateDir,
    laneWorkspace: "",
    workspaces: [],
    ignorePanes: [],
    leadPane: "",
    defaultCwd: home,
    agentCommand: ["omo", "{prompt}"],
    defaultModel: "anthropic/claude-opus-5-5",
    launchKeywords: "",
    goalMarker: "",
    sessionsDir: join(stateDir, "sessions"),
    chatLanes: [],
  } as unknown as DoriConfig;
  const printed: string[] = [];
  const said = console.log;
  console.log = (line?: unknown) => void printed.push(String(line));
  try {
    await briefingCommands["briefing"]!(
      makeCli("briefing", ["--no-send"], { values: { "no-send": true }, positionals: [] }, config, {
        clock: fakeClock(0),
      } as never),
    );
  } finally {
    console.log = said;
  }
  rmSync(home, { recursive: true, force: true });
  const text = printed.join("\n");
  expect(text).toContain("[승인 기다리는 것] 1건\n- #2: postgres or sqlite?");
  expect(text).not.toContain("[승인 기다리는 것] 2건");
  expect(text).toContain("[승인됨, 시작 대기] 3개 — old, hunt-bun-1: oven-sh/bun#1, fix-a");
});

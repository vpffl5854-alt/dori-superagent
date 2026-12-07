/**
 * The wiring, not the parser: `DORI_SLACK_OWNER_ID` reaches `ownerFrom` and a refusal stops `dori inbound slack` before it
 * talks to Slack at all. The unit tests pin `ownerFrom`; this pins that the intake path acts on its answer.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ownerIdRefusal } from "../src/messenger/slack-identity.ts";
import { run } from "../src/run.ts";
import { withState } from "./fakes.ts";

const cli = join(import.meta.dir, "../src/cli.ts");
const recorder = join(import.meta.dir, "record-fetch.ts");

const invokeInbound = async (stateDir: string, ownerId: string) => {
  const config = join(stateDir, "config.json");
  const log = join(stateDir, "fetch.jsonl");
  writeFileSync(config, JSON.stringify({ stateDir, defaultCwd: stateDir, hooks: {} }));
  const r = await run(
    [
      "env",
      "-u",
      "DORI_SLACK_COOKIE",
      "-u",
      "DORI_SLACK_TOKEN_FILE",
      `DORI_CONFIG=${config}`,
      `DORI_STATE_DIR=${stateDir}`,
      `DORI_SLACK_OWNER_ID=${ownerId}`,
      "DORI_SLACK_TOKEN=xoxp-not-a-real-token",
      `DORI_TEST_FETCH_LOG=${log}`,
      process.execPath,
      "--preload",
      recorder,
      cli,
      "inbound",
      "slack",
    ],
    { timeoutMs: 20_000 },
  );
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { url: string; body: unknown })
    : [];
  return { ...r, calls };
};

test("a refused owner id stops `dori inbound slack` before it calls Slack", async () => {
  const state = withState();
  try {
    const r = await invokeInbound(state.dir, "A0AB12CD3");
    expect(r.code).toBe(1);
    expect(r.err).toContain(ownerIdRefusal("A"));
    expect(`${r.out}${r.err}`).not.toContain("INBOUND_READY");
    expect(r.calls).toEqual([]);
  } finally {
    state.done();
  }
});

test("a grid member owner id gets past the gate and on to Slack", async () => {
  const state = withState();
  try {
    const r = await invokeInbound(state.dir, "W012A3CDE");
    expect(`${r.out}${r.err}`).toContain("INBOUND_READY slack");
    expect(r.calls.map((c) => c.url.split("/").pop())).toContain("auth.test");
    expect(r.calls.every((c) => c.url.startsWith("https://slack.com/api/"))).toBe(true);
  } finally {
    state.done();
  }
});

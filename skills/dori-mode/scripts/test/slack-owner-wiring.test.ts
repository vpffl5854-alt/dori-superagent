/**
 * The wiring, not the parser: `DORI_SLACK_OWNER_ID` reaches `ownerFrom` and a refusal stops `dori inbound slack` before it
 * talks to Slack at all. The unit tests pin `ownerFrom`; this pins that the intake path acts on its answer.
 */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { ownerIdRefusal } from "../src/messenger/slack-identity.ts";
import { run } from "../src/run.ts";
import { withState } from "./fakes.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

const invokeInbound = async (stateDir: string, ownerId: string) => {
  const config = join(stateDir, "config.json");
  writeFileSync(config, JSON.stringify({ stateDir, defaultCwd: stateDir, hooks: {} }));
  return await run(
    [
      "env",
      `DORI_CONFIG=${config}`,
      `DORI_STATE_DIR=${stateDir}`,
      `DORI_SLACK_OWNER_ID=${ownerId}`,
      "DORI_SLACK_TOKEN=xoxp-not-a-real-token",
      process.execPath,
      cli,
      "inbound",
      "slack",
    ],
    { timeoutMs: 20_000 },
  );
};

test("a refused owner id stops `dori inbound slack` before it calls Slack", async () => {
  const state = withState();
  try {
    const r = await invokeInbound(state.dir, "A0AB12CD3");
    expect(r.code).toBe(1);
    expect(r.err).toContain(ownerIdRefusal("A"));
    expect(`${r.out}${r.err}`).not.toContain("auth.test");
    expect(`${r.out}${r.err}`).not.toContain("INBOUND_READY");
  } finally {
    state.done();
  }
}, 60_000);

test("a grid member owner id gets past the gate and on to Slack", async () => {
  const state = withState();
  try {
    const r = await invokeInbound(state.dir, "W012A3CDE");
    expect(`${r.out}${r.err}`).toContain("auth.test");
    expect(r.err).not.toContain("DORI_SLACK_OWNER_ID");
  } finally {
    state.done();
  }
}, 60_000);

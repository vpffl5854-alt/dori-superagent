/**
 * `--rest-to` as the pass uses it: the unread counts stay on stdout, and the thread replies that got no answer go to the
 * file instead — the line a burst of them would otherwise crowd out of a watcher's stdout. The write itself is the
 * caller's (`writeInbound`), which `slack-inbound-split.test.ts` drives on its own.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultConfig } from "../src/config.ts";
import type { ReplyLoop } from "../src/messenger/reply-loop.ts";
import type { Inbound } from "../src/messenger/slack-inbound.ts";
import { runSlackPass, type SlackPassDeps, type SlackPassRun } from "../src/messenger/slack-pass.ts";

const OWNER = "U0OWNER01";
const CHANNEL = "C1";

const withState = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "slack-rest-to-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const reply = (ts: string): Inbound => ({
  source: "threads-view",
  channel: CHANNEL,
  ts,
  threadTs: "100.1",
  user: OWNER,
  text: "질문",
});
const count: Inbound = { source: "unread", channel: "D1", ts: "", text: "1 mention(s), unread" };

test("with --rest-to the counts print and an unanswered thread reply goes to the file", () =>
  withState(async (stateDir) => {
    const out: string[] = [];
    const rest: string[] = [];
    const config = { ...defaultConfig(stateDir), stateDir };
    const deps: SlackPassDeps = {
      config,
      clock: { now: () => Date.now(), sleep: async () => {} },
      ledger: {} as never,
      rts: {} as never,
      gate: { kind: "owner", ownerId: OWNER },
      env: {},
      print: (line) => out.push(line),
      writeRest: (text) => rest.push(text),
      log: () => {},
      warn: () => {},
    };
    const pass: SlackPassRun = {
      self: { selfUserId: "UBOT" },
      slack: {} as never,
      replies: { enqueue: async () => true, stop: () => {} } as unknown as ReplyLoop,
      handled: new Set<string>(),
      boundMs: 0,
      pollMs: 1,
      poll: async () => [count, reply("100.2")],
    };
    await runSlackPass(deps, pass, { value: Promise.resolve() }, new Set<string>(), async () => undefined);
    expect(out.map((line) => line.split(" ")[1])).toEqual(["unread"]);
    expect(rest).toHaveLength(1);
    expect(rest[0]?.trimEnd().split(" ")[1]).toBe("threads-view");
  }));

test("without --rest-to the unanswered reply still reaches stdout", () =>
  withState(async (stateDir) => {
    const out: string[] = [];
    const config = { ...defaultConfig(stateDir), stateDir };
    const deps: SlackPassDeps = {
      config,
      clock: { now: () => Date.now(), sleep: async () => {} },
      ledger: {} as never,
      rts: {} as never,
      gate: { kind: "owner", ownerId: OWNER },
      env: {},
      print: (line) => out.push(line),
      log: () => {},
      warn: () => {},
    };
    const pass: SlackPassRun = {
      self: { selfUserId: "UBOT" },
      slack: {} as never,
      replies: { enqueue: async () => true, stop: () => {} } as unknown as ReplyLoop,
      handled: new Set<string>(),
      boundMs: 0,
      pollMs: 1,
      poll: async () => [count, reply("100.2")],
    };
    await runSlackPass(deps, pass, { value: Promise.resolve() }, new Set<string>(), async () => undefined);
    expect(out.map((line) => line.split(" ")[1])).toEqual(["unread", "threads-view"]);
  }));

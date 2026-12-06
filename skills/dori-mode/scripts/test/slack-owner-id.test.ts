/**
 * With no owner id the receiver hands every member's message to an agent that holds tools; with a malformed one it refuses
 * every message. Both are silent failures unless they are said out loud, so this pins the parse and the warning. An id of
 * a kind no message carries is refused at startup: it can match nobody, so accepting it made the room go quiet with no
 * visible reason. A `W…` id is a member id on Enterprise Grid and must keep working.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runSlackInbound } from "../src/cli-slack.ts";
import { type DoriConfig, defaultConfig } from "../src/config.ts";
import type { Http } from "../src/messenger/http.ts";
import { ownerFrom, ownerIdRefusal } from "../src/messenger/slack-identity.ts";
import { ThreadLedger } from "../src/messenger/thread-ledger.ts";
import type { ChosenRuntimes, Ran, Runner } from "../src/run.ts";

const CWD = "/tmp/dori-test-workspace";

const withState = async (run: (stateDir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "slack-owner-id-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const config = (stateDir: string): DoriConfig => ({
  ...defaultConfig(stateDir),
  stateDir,
  runtime: "hc",
  leadPane: "hc:t99",
  sessionsDir: join(stateDir, "sessions"),
  defaultCwd: CWD,
});

const quietPane = {
  for: () => ({
    list: async () => [{ ref: { runtime: "hc", id: "t99" }, status: "idle" as const }],
    deliver: async () => ({ kind: "delivered" as const }),
    probe: async () => ({
      status: "idle" as const,
      shellInFront: false,
      foreground: [{ name: "omo", argv: ["omo"], pid: 4242 }],
      cwd: CWD,
    }),
    read: async () => "",
  }),
} as unknown as ChosenRuntimes;

const noRunner: Runner = async (): Promise<Ran> => ({ code: 0, out: "", err: "" });

const capture = (raw: string | undefined) => {
  const said: string[] = [];
  const original = console.log;
  console.log = (line: string) => said.push(String(line));
  try {
    const result = ownerFrom(raw);
    return { result, said };
  } finally {
    console.log = original;
  }
};

test("a well-formed owner id is passed through", () => {
  const { result, said } = capture("U0AB12CD3");
  expect(result).toEqual({ kind: "owner", ownerId: "U0AB12CD3" });
  expect(said).toEqual([]);
});

test("an Enterprise Grid member id (W…) is the owner too: Grid issues user ids with that prefix", () => {
  const { result, said } = capture("W012A3CDE");
  expect(result).toEqual({ kind: "owner", ownerId: "W012A3CDE" });
  expect(said).toEqual([]);
});

test("whitespace from a copied .env line is trimmed, not treated as a bad id", () => {
  const { result, said } = capture("  U0AB12CD3\n");
  expect(result).toEqual({ kind: "owner", ownerId: "U0AB12CD3" });
  expect(said).toEqual([]);
});

test("a bot-account owner id (B…) is taken as the owner: a bot's post carries its B… id as the sender", () => {
  const { result, said } = capture("B0AB12CD3");
  expect(result).toEqual({ kind: "owner", ownerId: "B0AB12CD3" });
  expect(said).toEqual([]);
});

test("a prefix no message carries as its sender (A… app, T… workspace/team) is refused at startup", () => {
  for (const [raw, prefix] of [
    ["A0AB12CD3", "A"],
    ["T0AB12CD3", "T"],
  ] as const) {
    const { result, said } = capture(raw);
    expect(result).toEqual({ kind: "not-user-id", prefix });
    // Refused without echoing the value, and without a warning that would let the receiver keep running and take nothing.
    expect(said).toEqual([]);
    // The one line the receiver dies with names the variable, the bad prefix, and what to paste instead.
    const line = ownerIdRefusal(prefix);
    expect(line).toContain("DORI_SLACK_OWNER_ID");
    expect(line).toContain(`${prefix}…`);
    expect(line).toContain("user id (U…");
    expect(line).toContain("W… on Enterprise Grid");
  }
});

test("a prefix whose sender role is unproven (E…) keeps the old warn-and-run path, not a startup refusal", () => {
  const { result, said } = capture("E0AB12CD3");
  expect(result).toEqual({ kind: "refuse", why: "malformed" });
  expect(said).toHaveLength(1);
});

test("a non-member id stops the receiver before it takes a single message", async () => {
  for (const [raw, prefix] of [
    ["A0AB12CD3", "A"],
    ["T0AB12CD3", "T"],
  ] as const) {
    const direct = capture(raw).result;
    // Driven through the real loop: the first request would be auth.test, so reaching the HTTP stub at all is the failure.
    // The stop is what keeps a regression here failing instead of polling forever: without the guard this runs a bounded
    // number of passes and the assertions below go red.
    let requests = 0;
    let died: string | undefined;
    const http: Http = async () => {
      requests += 1;
      return { status: 200, headers: {}, body: JSON.stringify({ ok: true, user_id: "U_BOT" }) };
    };
    await withState(async (stateDir) => {
      let stop: () => void = () => {};
      const until = new Promise<void>((resolve) => {
        stop = resolve;
      });
      let waits = 0;
      await runSlackInbound(
        {
          config: config(stateDir),
          auth: { token: "t" },
          clock: {
            now: () => Date.now(),
            sleep: async () => {
              if (++waits > 3) stop();
              await Bun.sleep(2);
            },
          },
          run: noRunner,
          http,
          ledger: new ThreadLedger(join(stateDir, "slack-threads.json")),
          rts: quietPane,
          pollMs: 2,
          until,
          ownerGate: direct,
          log: () => {},
          print: () => {},
          env: {},
          die: (m: string) => {
            died = m;
            throw new Error(m);
          },
        },
        1,
      ).catch((e: unknown) => {
        if (!String(e).includes("DORI_SLACK_OWNER_ID")) throw e;
      });
    });
    expect(requests).toBe(0);
    expect(died).toBe(ownerIdRefusal(prefix));
  }
});

test("an unset id refuses every message and names the variable", () => {
  const { result, said } = capture(undefined);
  expect(result).toEqual({ kind: "refuse", why: "unset" });
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("DORI_SLACK_OWNER_ID");
  expect(said[0]).toContain("refusing every Slack message");
});

test("a blank id is treated as unset, not as a filter that drops everyone", () => {
  const { result, said } = capture("   ");
  expect(result).toEqual({ kind: "refuse", why: "unset" });
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("DORI_SLACK_OWNER_ID");
});

test("a malformed id refuses every message, and the value is not echoed", () => {
  const { result, said } = capture("xoxp-SECRET-TOKEN");
  expect(result).toEqual({ kind: "refuse", why: "malformed" });
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("refusing every message");
  // A mispasted token must never reach the lead pane's transcript.
  expect(said[0]).not.toContain("SECRET");
});

test("an uppercased word is a malformed id (warn and run), not an id of another kind", () => {
  for (const raw of ["OWNER", "TODO"]) {
    const { result, said } = capture(raw);
    expect(result).toEqual({ kind: "refuse", why: "malformed" });
    expect(said).toHaveLength(1);
  }
});

/** The owner's other alerts go to 키키: notify --level now, a deploy's regression ring, SNS's own notify, and text only. */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DoritalkDeps, doritalkDeps } from "../src/briefing-doritalk.ts";
import { notifyCommands } from "../src/cli-notify.ts";
import { makeCli } from "../src/cli-context.ts";
import type { DoriConfig } from "../src/config.ts";
import { alertTarget } from "../src/doritalk-notify.ts";

const orig = { ...doritalkDeps };
afterEach(() => Object.assign(doritalkDeps, orig));

const BOTS = [{ id: "m_d", room_id: "r_dori", name: "도리" }];

/** A hub that answers, recording what the card would say; `send` false makes hub/send refuse. */
const fakeHub = (send = 200) => {
  const bodies: string[] = [];
  const deps: DoritalkDeps = {
    key: async () => "hub-secret",
    fetch: async (url, init) => {
      if (url.includes("/hub/state")) return Response.json({ bots: BOTS, members: [], msgs: [] });
      bodies.push(JSON.parse(String(init?.body)).text);
      return new Response(send === 200 ? "{}" : "no", { status: send });
    },
  };
  return { bodies, deps };
};

const configIn = (home: string, extra: Record<string, unknown> = {}) =>
  ({
    stateDir: join(home, "state"),
    sessionsDir: join(home, "state", "sessions"),
    ...extra,
  }) as unknown as DoriConfig;

const quietly = async <T>(f: () => Promise<T>): Promise<{ out: string[]; value: T }> => {
  const out: string[] = [];
  const said = console.log;
  console.log = (line?: unknown) => void out.push(String(line));
  try {
    return { out, value: await f() };
  } finally {
    console.log = said;
  }
};

test("notify --level now is a 키키 line with its [source] head, not a Telegram send", async () => {
  const { bodies, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const home = mkdtempSync(join(tmpdir(), "dt-alert-"));
  try {
    expect(alertTarget(configIn(home))).toBeUndefined();
    const { out } = await quietly(() =>
      notifyCommands["notify"]!(
        makeCli(
          "notify",
          [],
          { values: { level: "now", source: "SNS", text: "셀렉터 고침" }, positionals: [] },
          configIn(home),
          { clock: { now: () => 0 } } as never,
        ),
      ),
    );
    expect(out).toContain("NOTIFY_DORITALK_SENT");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("[SNS] 셀렉터 고침");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the alerts take the briefing's own door setting: off when briefing.doritalk is false", async () => {
  const home = mkdtempSync(join(tmpdir(), "dt-alert-"));
  expect(alertTarget(configIn(home, { briefing: { doritalk: false } }))).toBe(false);
  expect(alertTarget(configIn(home))).toBeUndefined();
  expect(alertTarget(configIn(home, { briefing: { doritalk: { room: "r_dori" } } }))).toEqual({ room: "r_dori" });
  rmSync(home, { recursive: true, force: true });
});

test("notify --level now with a failed key says why and does not claim a send", async () => {
  const home = mkdtempSync(join(tmpdir(), "dt-alert-"));
  const { out } = await quietly(() =>
    notifyCommands["notify"]!(
      makeCli(
        "notify",
        [],
        { values: { level: "now", text: "고장" }, positionals: [] },
        configIn(home, { briefing: { doritalk: { api: "https://dt.example/api" } } }),
        { clock: { now: () => 0 } } as never,
      ),
    ),
  );
  rmSync(home, { recursive: true, force: true });
  expect(out).toHaveLength(1);
  expect(out[0]).toStartWith("NOTIFY_DORITALK_FAILED");
  expect(out[0]).not.toContain("NOTIFY_DORITALK_SENT");
});

test("notify --level later still waits for the morning briefing and touches no door", async () => {
  const home = mkdtempSync(join(tmpdir(), "dt-alert-"));
  mkdirSync(join(home, "state"), { recursive: true });
  const { out } = await quietly(() =>
    notifyCommands["notify"]!(
      makeCli(
        "notify",
        [],
        { values: { level: "later", text: "cinema 오래된 것" }, positionals: [] },
        configIn(home, { briefing: { doritalk: { api: "https://dt.example/api" } } }),
        { clock: { now: () => 0 } } as never,
      ),
    ),
  );
  expect(out).toContain("NOTIFY_QUEUED");
  expect(readdirSync(join(home, "state"))).toContain("notify-queue.jsonl");
  rmSync(home, { recursive: true, force: true });
});

test("a deploy's regression ring goes through the same 키키 path with its [회귀 시험] head, and a refused door is a failed ring", async () => {
  const { deployTell } = await import("../src/deploy-tell.ts");
  const home = mkdtempSync(join(tmpdir(), "dt-deploy-"));
  // deployTell remembers what it rang in <stateDir>/deploy-tell.json, so a fresh home is a fresh quiet hour.
  const cfg = (quiet: string) =>
    configIn(home, {
      stateDir: join(home, quiet, "state"),
      briefing: { doritalk: { api: "https://dt.example/api" } },
    });
  const bodies: string[] = [];
  const alert = (text: string) => {
    bodies.push(text);
    return Promise.resolve("sent");
  };
  await quietly(async () => {
    await deployTell(cfg("one"), { outcome: "rolled-back", to: "aaaaaaa", text: "[rolled-back] [배포] 되돌림" }, alert);
    await deployTell(cfg("one"), { outcome: "rolled-back", to: "aaaaaaa", text: "[rolled-back] [배포] 되돌림" }, alert);
    await deployTell(
      cfg("one"),
      { outcome: "rolled-back", to: "bbbbbbb", text: "[rolled-back] [배포] 되돌림2" },
      alert,
    );
  });
  // Two different commits ring once each, the same outcome twice in the same hour does not (QUIET_MS).
  expect(bodies).toEqual(["[회귀 시험] [배포] 되돌림", "[회귀 시험] [배포] 되돌림2"]);
  // A refused door is a failed ring: the quiet hour is not recorded, so the next one of its kind rings again.
  const { out } = await quietly(() =>
    deployTell(cfg("two"), { outcome: "rollback-failed", to: "ccccccc", text: "[rollback-failed] [배포] 실패" }, () =>
      Promise.resolve("도리톡에 못 올렸어요 (500)"),
    ),
  );
  await quietly(() =>
    deployTell(cfg("two"), { outcome: "rollback-failed", to: "ccccccc", text: "[rollback-failed] [배포] 실패" }, alert),
  );
  expect(bodies.filter((b) => b.includes("[회귀 시험]") && b.includes("실패"))).toHaveLength(1);
  expect(out.some((l) => l.includes("[회귀 시험]"))).toBe(false);
  rmSync(home, { recursive: true, force: true });
});

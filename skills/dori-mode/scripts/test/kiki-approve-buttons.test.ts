/** 키키 승인 질문 버튼 시험: [승인]/[거절] 보내기(가짜 hub), 누름→리드 한 줄(가짜 harness), 두 번 누르면 한 번만. */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bountyAsk, bountyPressLead, parseBountyPress } from "../src/bounty.ts";
import { doritalkDeps } from "../src/briefing-doritalk.ts";
import { pressData } from "../src/cli-press.ts";
import type { DoriConfig } from "../src/config.ts";
import { postDoritalkAsk } from "../src/doritalk-notify.ts";
import { parseSyncPress, syncAsk, syncPressLead } from "../src/upstream.ts";

const orig = { ...doritalkDeps };
const origExit = process.exitCode;
afterEach(() => {
  Object.assign(doritalkDeps, orig);
  process.exitCode = origExit ?? 0;
});

const KEY = "upstream-d97d3e69";
const BKEY = "bounty-bun-123";
const API = "https://dt.example/api";
const BOTS = [{ id: "m_d", room_id: "r_dori", name: "도리" }];

/** A fake hub: hub/state names the 도리 bot, hub/send records the body it was given. */
const fakeHub = (status = 200) => {
  const bodies: Record<string, unknown>[] = [];
  const deps = {
    key: async () => "hub-secret",
    fetch: async (url: string, init?: RequestInit) => {
      if (url.includes("/hub/state")) return Response.json({ bots: BOTS, members: [], msgs: [] });
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(status === 200 ? '{"id":7}' : "no", { status });
    },
  };
  return { bodies, deps };
};

test("원본 따라잡기 질문(ready·red)에만 [승인]/[거절] 버튼이 붙고, 충돌에는 없다", () => {
  const commits = ["feat: x"];
  const buttons = [
    { label: "승인", callback: `up:go:${KEY}` },
    { label: "거절", callback: `up:no:${KEY}` },
  ];
  expect(syncAsk({ kind: "ready", branch: KEY, commits }, KEY)).toEqual(buttons);
  expect(syncAsk({ kind: "red", branch: KEY, tail: "t", commits }, KEY)).toEqual(buttons);
  expect(syncAsk({ kind: "conflict", files: ["a.ts"], commits }, KEY)).toBeUndefined();
  expect(syncAsk({ kind: "level" }, KEY)).toBeUndefined();
  expect(parseSyncPress(`up:go:${KEY}`)).toEqual({ key: KEY, go: true });
  expect(parseSyncPress(`up:no:${KEY}`)).toEqual({ key: KEY, go: false });
  expect(parseSyncPress(`up:go:${BKEY}`)).toBeUndefined();
  expect(parseSyncPress("up:go:../etc")).toBeUndefined();
  expect(syncPressLead({ key: KEY, go: true })).toBe(`지브 승인: ${KEY}`);
  expect(syncPressLead({ key: KEY, go: false })).toBe(`지브 거절: ${KEY}`);
});

test("현상금 질문의 버튼과 리드 한 줄(고쳐라/거절)", () => {
  expect(bountyAsk(BKEY)).toEqual([
    { label: "승인", callback: `bn:go:${BKEY}` },
    { label: "거절", callback: `bn:no:${BKEY}` },
  ]);
  expect(parseBountyPress(`bn:go:${BKEY}`)).toEqual({ key: BKEY, go: true });
  expect(parseBountyPress(`bn:no:${BKEY}`)).toEqual({ key: BKEY, go: false });
  expect(parseBountyPress(`bn:go:${KEY}`)).toBeUndefined();
  expect(bountyPressLead({ key: BKEY, go: true })).toBe(`지브 승인: ${BKEY} 고쳐라`);
  expect(bountyPressLead({ key: BKEY, go: false })).toBe(`지브 거절: ${BKEY}`);
});

test("승인 질문은 키키 hub/send 로 btns([승인]/[거절])와 함께 가고, 끄면(off) 아무것도 안 보낸다", async () => {
  const { bodies, deps } = fakeHub();
  const config = { stateDir: "/tmp/unused", briefing: { doritalk: { api: API } } } as unknown as DoriConfig;
  const ask = syncAsk({ kind: "ready", branch: KEY, commits: ["x"] }, KEY) ?? [];
  expect(await postDoritalkAsk(config, "반영할까? 지브가 'ㅇㅇ'하면 반영한다.", ask, deps)).toBe("sent");
  expect(bodies[0]?.["member"]).toBe("m_d");
  expect(String(bodies[0]?.["text"])).toContain("반영할까?");
  expect(bodies[0]?.["btns"]).toEqual([
    { _l: "승인", _c: `up:go:${KEY}` },
    { _l: "거절", _c: `up:no:${KEY}` },
  ]);
  bodies.length = 0;
  await postDoritalkAsk(
    config,
    "질문",
    [
      { label: "승인", callback: "bad c" },
      { label: "거절", callback: `up:no:${KEY}` },
    ],
    deps,
  );
  expect(bodies[0]?.["btns"]).toEqual([{ _l: "거절", _c: `up:no:${KEY}` }]);
  bodies.length = 0;
  const off = { stateDir: "/tmp/unused", briefing: { doritalk: false } } as unknown as DoriConfig;
  expect(await postDoritalkAsk(off, "질문", ask, deps)).toBe("off");
  expect(bodies).toEqual([]);
});

/** A fake harness: a shell script that records every argv line, like the real `dori` stub. */
const world = (fail = false) => {
  const home = mkdtempSync(join(tmpdir(), "kiki-approve-"));
  const stateDir = join(home, "state");
  mkdirSync(stateDir, { recursive: true });
  const record = join(home, "dori-calls.txt");
  const stub = join(home, "dori");
  writeFileSync(
    stub,
    `#!/bin/sh\nprintf '[%s]\\n' "$*" >> ${JSON.stringify(record)}\n${fail ? "exit 1\n" : "exit 0\n"}`,
    { mode: 0o755 },
  );
  const config = { stateDir, incidents: { harness: [stub] } } as unknown as DoriConfig;
  const calls = () =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => l.slice(1, -1))
      : [];
  return { home, stateDir, config, calls };
};

const quietly = async <T>(f: () => Promise<T>): Promise<{ out: string[]; value: T }> => {
  const out: string[] = [];
  const said = console.log;
  console.log = (...a: unknown[]) => void out.push(a.map(String).join(" "));
  try {
    return { out, value: await f() };
  } finally {
    console.log = said;
  }
};

test("press up:go 는 리드에게 '지브 승인: upstream-…' 한 줄, 두 번 누르면 한 번만 보낸다", async () => {
  const { home, stateDir, config, calls } = world();
  try {
    const one = await quietly(() => pressData(config, `up:go:${KEY}`));
    expect(one.value).toBe(true);
    expect(one.out).toEqual([`${KEY}: 승인됨`]);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatch(/send lead --text 지브 승인: upstream-d97d3e69$/);
    expect(JSON.parse(readFileSync(join(stateDir, "approve-pressed.json"), "utf8"))).toEqual({ [KEY]: "go" });
    const two = await quietly(() => pressData(config, `up:go:${KEY}`));
    expect(two.value).toBe(true);
    expect(calls()).toHaveLength(1);
    expect(two.out.at(-1)).toContain("이미 처리했어요");
    const flip = await quietly(() => pressData(config, `up:no:${KEY}`));
    expect(flip.value).toBe(true);
    expect(calls()).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(stateDir, "approve-pressed.json"), "utf8"))).toEqual({ [KEY]: "go" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("press up:no·bn:go·bn:no 는 거절과 현상금 승인 문구를 리드에게 보낸다", async () => {
  const { home, config, calls } = world();
  try {
    const no = await quietly(() => pressData(config, `up:no:upstream-11112222`));
    const bountyGo = await quietly(() => pressData(config, `bn:go:${BKEY}`));
    const bountyNo = await quietly(() => pressData(config, `bn:no:bounty-other-456`));
    expect(no.out).toEqual(["upstream-11112222: 거절됨"]);
    expect(bountyGo.out).toEqual([`${BKEY}: 승인됨`]);
    expect(bountyNo.out).toEqual(["bounty-other-456: 거절됨"]);
    expect(calls()).toEqual([
      `send lead --text 지브 거절: upstream-11112222`,
      `send lead --text 지브 승인: ${BKEY} 고쳐라`,
      `send lead --text 지브 거절: bounty-other-456`,
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("리드에게 못 보내면 기록하지 않고 실패로 답해 다시 누를 수 있게 둔다", async () => {
  const { home, stateDir, config } = world(true);
  try {
    const r = await quietly(() => pressData(config, `up:no:${KEY}`));
    expect(r.value).toBe(false);
    expect(r.out.at(-1)).toContain("리드에게 알리지 못했어요");
    expect(existsSync(join(stateDir, "approve-pressed.json"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** The morning briefing also goes to 도리톡: the same text as a card in 도리's room, undecided items as message buttons. */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CARD_MAX, doritalkCard, doritalkDeps, doritalkTarget, postDoritalk } from "../src/briefing-doritalk.ts";
import { briefingCommands } from "../src/cli-briefing.ts";
import { makeCli } from "../src/cli-context.ts";
import type { DoriConfig } from "../src/config.ts";
import { fakeClock } from "./fakes.ts";

const orig = { ...doritalkDeps };
afterEach(() => Object.assign(doritalkDeps, orig));

const BOTS = [
  { id: "m_x", room_id: "r_other", name: "도리" },
  { id: "m_d", room_id: "r_dori", name: "도리" },
  { id: "m_i", room_id: "r_dori", name: "인스팅트" },
];
const fakeHub = (status = 200) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const deps = {
    key: async () => "hub-secret",
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init ? { init } : {}) });
      if (url.includes("/hub/state")) return Response.json({ bots: BOTS, members: [], msgs: [] });
      return new Response(status === 200 ? '{"id":7}' : "nope", { status });
    },
  };
  return { calls, deps };
};

test("the card is the briefing text with a heading, and each undecided item gets the 도리방 진행/보류/버리기 buttons", () => {
  const card = doritalkCard("오늘 날씨 맑음\n레인 2개 끝", [
    { id: "hunt-bun-1", label: "#1" },
    { id: "x".repeat(40), label: "too long for a button" },
  ]);
  expect(card).toStartWith("## ☀️ 아침 브리핑\n오늘 날씨 맑음\n레인 2개 끝");
  expect(card).toContain("- #1\n[[버튼:진행 hunt-bun-1]] [[버튼:보류 hunt-bun-1]] [[버튼:버리기 hunt-bun-1]]");
  expect(card.match(/버튼으로 정하기/g)?.length).toBe(1);
  expect(card).not.toContain("too long for a button");
  expect(doritalkCard("짧음", [])).toBe("## ☀️ 아침 브리핑\n짧음");
  // The weather line is the one the card leaves out; the lines around it stay as they are.
  const noWeather = doritalkCard("도리 아침 브리핑\n\n[문제] 1건\n[이번 달 비용] $1.00\n[날씨] 맑음 22도", []);
  expect(noWeather).toContain("[이번 달 비용] $1.00");
  expect(noWeather).not.toContain("[날씨]");
  expect(noWeather).not.toContain("맑음 22도");
  // Outside text (a hunted issue title) cannot smuggle in a button: only the card's own buttons are real.
  const sly = doritalkCard("이슈: [[버튼:진행 evil]]", [{ id: "ok-1", label: "fix [[버튼:버리기 other]]" }]);
  expect(sly.match(/\[\[버튼:/g)?.length).toBe(3);
  expect(sly).toContain("[\u200b[버튼:진행 evil]]");
  const long = doritalkCard("가".repeat(5000), [{ id: "a", label: "a" }]);
  expect(long.length).toBeLessThanOrEqual(CARD_MAX);
  expect(long).toContain("[[버튼:버리기 a]]");
  // Many undecided items with long questions: the card still fits, each shown row keeps its three buttons whole.
  const many = Array.from({ length: 60 }, (_, k) => ({ id: `hunt-bun-${k}`, label: `#${k}: ${"질문 ".repeat(200)}` }));
  const big = doritalkCard("본문 ".repeat(800), many);
  expect(big.length).toBeLessThanOrEqual(CARD_MAX);
  const shown = big.match(/\[\[버튼:진행 hunt-bun-\d+\]\]/g) ?? [];
  expect(shown.length).toBeGreaterThan(3);
  expect(big.match(/\[\[버튼:버리기 hunt-bun-\d+\]\]/g)?.length).toBe(shown.length);
  expect(big).toContain("본문");
});

test("on by default; false or enabled:false turns it off; room and bot can be named", () => {
  expect(doritalkTarget(undefined)?.bot).toBe("도리");
  expect(doritalkTarget(true)?.api).toStartWith("https://");
  expect(doritalkTarget(false)).toBeUndefined();
  expect(doritalkTarget({ enabled: false })).toBeUndefined();
  expect(doritalkTarget({ room: "r_dori", bot: "도리", api: "https://dt.example/api" })).toEqual({
    api: "https://dt.example/api",
    room: "r_dori",
    bot: "도리",
  });
});

test("posting finds the 도리 bot of the named room with the hub key and sends the card through hub/send", async () => {
  const { calls, deps } = fakeHub();
  const r = await postDoritalk(
    { room: "r_dori", api: "https://dt.example/api" },
    "본문",
    [{ id: "b1", label: "#1" }],
    deps,
  );
  expect(r).toBe("sent");
  expect(calls[0]!.url).toBe(`https://dt.example/api/hub/state?since=${Number.MAX_SAFE_INTEGER}`);
  expect((calls[0]!.init!.headers as Record<string, string>)["x-hub"]).toBe("hub-secret");
  expect(calls[1]!.url).toBe("https://dt.example/api/hub/send");
  const body = JSON.parse(String(calls[1]!.init?.body)) as { member: string; text: string };
  expect(body.member).toBe("m_d");
  expect(body.text).toContain("본문");
  expect(body.text).toContain("[[버튼:진행 b1]]");
  // Both calls give up after a while: a stalled door must not hang the briefing.
  expect(calls.every((c) => c.init?.signal instanceof AbortSignal)).toBe(true);
});

test("without a room the card goes to the 도리 room (r_dori), not just the first 도리 bot", async () => {
  const { calls, deps } = fakeHub();
  expect(await postDoritalk(undefined, "t", [], deps)).toBe("sent");
  expect(JSON.parse(String(calls[1]!.init?.body)).member).toBe("m_d");
  const only = {
    ...deps,
    fetch: async (url: string, init?: RequestInit) =>
      url.includes("/hub/state") ? Response.json({ bots: [BOTS[0]] }) : deps.fetch(url, init),
  };
  calls.length = 0;
  expect(await postDoritalk(undefined, "t", [], only)).toBe("sent");
  expect(JSON.parse(String(calls.at(-1)!.init?.body)).member).toBe("m_x");
});

test("it never throws: off, no key, no bot, http door, a refused send and a dead network each say why", async () => {
  const { deps } = fakeHub();
  expect(await postDoritalk(false, "t", [], deps)).toBe("off");
  expect(await postDoritalk({ api: "http://dt.example/api" }, "t", [], deps)).toContain("https");
  expect(await postDoritalk({ api: "http://127.0.0.1:8787/api" }, "t", [], deps)).toBe("sent");
  expect(await postDoritalk(undefined, "t", [], { ...deps, key: async () => undefined })).toContain("허브 열쇠");
  expect(await postDoritalk({ bot: "큐" }, "t", [], deps)).toContain("큐 봇");
  const refused = await postDoritalk(undefined, "t", [], fakeHub(429).deps);
  expect(refused).toBe("도리톡에 못 올렸어요 (429)"); // the door's own words stay out of the log
  const dead = { ...deps, fetch: async () => Promise.reject(new Error("offline secret-ish words")) };
  expect(await postDoritalk(undefined, "t", [], dead)).toBe("도리톡에 못 올렸어요 (Error)");
});

const run = async (briefing: Record<string, unknown>) => {
  const home = mkdtempSync(join(tmpdir(), "briefing-doritalk-"));
  const stateDir = join(home, "state");
  const config = {
    stateDir,
    laneWorkspace: "",
    workspaces: [],
    ignorePanes: [],
    leadPane: "",
    defaultCwd: home,
    agentCommand: ["omo", "{prompt}"],
    defaultModel: "none",
    launchKeywords: "",
    goalMarker: "",
    sessionsDir: join(stateDir, "sessions"),
    chatLanes: [],
    briefing,
  } as unknown as DoriConfig;
  const printed: string[] = [];
  const said = console.log;
  console.log = (line?: unknown) => void printed.push(String(line));
  try {
    await briefingCommands["briefing"]!(
      makeCli("briefing", [], { values: {}, positionals: [] }, config, { clock: fakeClock(0) } as never),
    );
  } finally {
    console.log = said;
    rmSync(home, { recursive: true, force: true });
  }
  return printed;
};

test("the briefing goes to 도리톡 only: the card is posted and the Telegram send is skipped", async () => {
  const { calls, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const printed = await run({ notifyArgv: ["true", "{text}"], doritalk: { api: "https://dt.example/api" } });
  expect(printed).toContain("BRIEFING_DORITALK_SENT");
  expect(printed).not.toContain("BRIEFING_SENT");
  expect(printed).not.toContain("BRIEFING_NOT_SENT");
  expect(String(calls.at(-1)?.init?.body)).toContain("아침 브리핑");
  calls.length = 0;
  expect(await run({ notifyArgv: ["true", "{text}"], doritalk: false })).toContain("BRIEFING_DORITALK_OFF");
  expect(calls).toEqual([]);
});

test("the card carries no weather line, though the briefing text still has one", async () => {
  const { calls, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const dir = mkdtempSync(join(tmpdir(), "weather-recipe-"));
  const recipe = join(dir, "weather");
  writeFileSync(recipe, "#!/bin/sh\necho '맑음 22도, 대구'\n", { mode: 0o755 });
  try {
    await run({ weatherArgv: [recipe], doritalk: { api: "https://dt.example/api" } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const card = String(JSON.parse(String(calls[1]!.init?.body)).text) as string;
  expect(card).toContain("아침 브리핑");
  expect(card).toContain("[이번 달 비용]");
  expect(card).not.toContain("[날씨]");
  expect(card).not.toContain("맑음 22도");
});

test("a briefing that 도리톡 did not take is not marked as sent", async () => {
  const { calls, deps } = fakeHub(500);
  Object.assign(doritalkDeps, deps);
  const printed = await run({ doritalk: { api: "https://dt.example/api" } });
  expect(printed.some((l) => l.startsWith("BRIEFING_DORITALK_FAILED"))).toBe(true);
  expect(printed).not.toContain("BRIEFING_DORITALK_SENT");
  expect(calls.some((c) => c.url.endsWith("/hub/send"))).toBe(true);
});

test("briefing-press takes a 도리톡 press like a 도리방 press: the backlog change, the decided record, the lead line", async () => {
  const { briefingPressCommands } = await import("../src/cli-briefing-press.ts");
  const home = mkdtempSync(join(tmpdir(), "briefing-press-"));
  const stateDir = join(home, "state");
  const log = join(home, "harness.log");
  const harness = ["bash", "-c", `echo "$*" >> ${log}`, "harness"];
  mkdirSync(stateDir, { recursive: true });
  const config = { stateDir, incidents: { harness } } as unknown as DoriConfig;
  const printed: string[] = [];
  const said = console.log;
  console.log = (line?: unknown) => void printed.push(String(line));
  try {
    const go = (pos: string[]) =>
      briefingPressCommands["briefing-press"]!(
        makeCli("briefing-press", pos, { values: {}, positionals: pos }, config, { clock: fakeClock(0) } as never),
      );
    await go(["go", "hunt-bun-1"]);
    await go(["hold", "pick-db"]);
    await go(["drop", "old-item"]);
    expect(printed).toContain("BRIEFING_PRESS go hunt-bun-1 ok=true");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      "backlog approve hunt-bun-1",
      expect.stringMatching(/^send lead --text \[도리방\] 지브가 approve 했어: backlog hunt-bun-1/),
      "backlog drop old-item --text 도리방 버튼으로 버림",
    ]);
    expect(JSON.parse(readFileSync(join(stateDir, "dorichat-decided.json"), "utf8"))).toEqual({
      "hunt-bun-1": "go+lead",
      "pick-db": "hold",
      "old-item": "drop",
    });
  } finally {
    console.log = said;
    rmSync(home, { recursive: true, force: true });
  }
});

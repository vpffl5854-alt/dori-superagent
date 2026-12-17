/** The morning briefing also goes to 도리톡: the same text as a card in 도리's room, undecided items as message buttons. */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { doritalkCard, doritalkDeps, doritalkTarget, postDoritalk } from "../src/briefing-doritalk.ts";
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

test("the card is the briefing text with a heading, and each undecided item gets 승인/보류/버리기 buttons", () => {
  const card = doritalkCard("오늘 날씨 맑음\n레인 2개 끝", [
    { id: "hunt-bun-1", label: "#1" },
    { id: "x".repeat(40), label: "too long for a button" },
  ]);
  expect(card).toStartWith("## ☀️ 아침 브리핑\n오늘 날씨 맑음\n레인 2개 끝");
  expect(card).toContain("- #1\n[[버튼:승인 hunt-bun-1]] [[버튼:보류 hunt-bun-1]] [[버튼:버리기 hunt-bun-1]]");
  expect(card).not.toContain("too long for a button");
  expect(doritalkCard("짧음", [])).toBe("## ☀️ 아침 브리핑\n짧음");
  const long = doritalkCard("가".repeat(5000), [{ id: "a", label: "a" }]);
  expect(long.length).toBeLessThan(4000);
  expect(long).toContain("[[버튼:버리기 a]]");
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
  expect(body.text).toContain("[[버튼:승인 b1]]");
});

test("it never throws: off, no key, no bot, http door, a refused send and a dead network each say why", async () => {
  const { deps } = fakeHub();
  expect(await postDoritalk(false, "t", [], deps)).toBe("off");
  expect(await postDoritalk({ api: "http://dt.example/api" }, "t", [], deps)).toContain("https");
  expect(await postDoritalk(undefined, "t", [], { ...deps, key: async () => undefined })).toContain("허브 열쇠");
  expect(await postDoritalk({ bot: "큐" }, "t", [], deps)).toContain("큐 봇");
  expect(await postDoritalk(undefined, "t", [], fakeHub(429).deps)).toContain("429");
  const dead = { ...deps, fetch: async () => Promise.reject(new Error("offline")) };
  expect(await postDoritalk(undefined, "t", [], dead)).toContain("offline");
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

test("the briefing command posts the card after Telegram, and says so; briefing.doritalk false keeps it out", async () => {
  const { calls, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const printed = await run({ notifyArgv: ["true", "{text}"], doritalk: { api: "https://dt.example/api" } });
  expect(printed).toContain("BRIEFING_SENT");
  expect(printed).toContain("BRIEFING_DORITALK_SENT");
  expect(printed.indexOf("BRIEFING_SENT")).toBeLessThan(printed.indexOf("BRIEFING_DORITALK_SENT"));
  expect(String(calls.at(-1)?.init?.body)).toContain("아침 브리핑");
  calls.length = 0;
  expect(await run({ notifyArgv: ["true", "{text}"], doritalk: false })).toContain("BRIEFING_DORITALK_OFF");
  expect(calls).toEqual([]);
});

test("a briefing that Telegram did not take is not posted to 도리톡 either", async () => {
  const { calls, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const printed = await run({ notifyArgv: ["false"] });
  expect(printed.some((l) => l.startsWith("BRIEFING_SEND_FAILED"))).toBe(true);
  expect(calls).toEqual([]);
});

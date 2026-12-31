import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DoritalkDeps, doritalkDeps, doritalkCardBody, postDoritalk } from "../src/briefing-doritalk.ts";
import { postDoritalkAlert, postDoritalkAsk } from "../src/doritalk-notify.ts";
import type { DoriConfig } from "../src/config.ts";

const origDeps = { ...doritalkDeps };
afterEach(() => Object.assign(doritalkDeps, origDeps));

const BOTS = [{ id: "m_d", room_id: "r_dori", name: "도리" }];

const fakeHub = () => {
  const bodies: { text: string; btns?: { _l: string; _c: string }[] }[] = [];
  const deps: DoritalkDeps = {
    key: async () => "hub-secret",
    fetch: async (url: string, init?: RequestInit) => {
      if (url.includes("/hub/state")) return Response.json({ bots: BOTS, members: [], msgs: [] });
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("{}");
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

test("즉시 알림은 아침 브리핑 머리를 쓰지 않는다", async () => {
  const { bodies, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const home = mkdtempSync(join(tmpdir(), "dt-alert-head-"));
  try {
    const cfg = configIn(home, { briefing: { doritalk: { api: "https://dt.example/api" } } });
    await postDoritalkAlert(cfg, "[백업] 사진 745 백업 실패");
    expect(bodies).toHaveLength(1);
    const body = bodies[0]!;
    expect(body.text).not.toStartWith("## ☀️ 아침 브리핑");
    expect(body.text).toContain("[백업] 사진 745 백업 실패");
    expect(body).not.toHaveProperty("btns");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("승인 질문이 있는 즉시 알림도 아침 브리핑 머리는 붙지 않고 버튼만 btns로 남긴다", async () => {
  const { bodies, deps } = fakeHub();
  Object.assign(doritalkDeps, deps);
  const home = mkdtempSync(join(tmpdir(), "dt-alert-ask-"));
  try {
    const cfg = configIn(home, { briefing: { doritalk: { api: "https://dt.example/api" } } });
    const ask = [
      { label: "승인", callback: "up:go:k" },
      { label: "거절", callback: "up:no:k" },
    ];
    await postDoritalkAsk(cfg, "배포해도 될까? 지브가 ㅇㅇ하면 간다.", ask, deps);
    expect(bodies).toHaveLength(1);
    const body = bodies[0]!;
    expect(body.text).not.toStartWith("## ☀️ 아침 브리핑");
    expect(body.text).toContain("배포해도 될까? 지브가 ㅇㅇ하면 간다.");
    expect(body.btns).toEqual([
      { _l: "승인", _c: "up:go:k" },
      { _l: "거절", _c: "up:no:k" },
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("알림용 카드 본체(doritalkCardBody)는 아침 브리핑 머리 없이 버튼과 본문만 남긴다", async () => {
  const body = doritalkCardBody("오늘\n[날씨] 맑음\n레인 2개", [{ id: "h1", label: "#1 고치기" }]);
  expect(body).not.toStartWith("## ☀️ 아침 브리핑");
  expect(body).toContain("[[버튼:진행 h1]]");
  expect(body).toContain("[[버튼:보류 h1]]");
  expect(body).toContain("[[버튼:버리기 h1]]");
  expect(body).toContain("오늘");
  expect(body).not.toContain("[날씨]");
});

test("아침 브리핑 카드는 머리를 그대로 단다", async () => {
  const { bodies, deps } = fakeHub();
  await postDoritalk({ api: "https://dt.example/api" }, "레인 2개", [], deps);
  const body = bodies[0]!;
  expect(body.text).toStartWith("## ☀️ 아침 브리핑");
});

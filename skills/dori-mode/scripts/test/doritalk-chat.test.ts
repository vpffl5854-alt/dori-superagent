/** 맥손의 말 걸기 창구가 도리톡(키키)으로: 글·사진·버튼(링크·누름)을 허브로 보내고, 기본 창구는 키키(텔레그램은 mac.chat="telegram"). */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCli } from "../src/cli-context.ts";
import { pressCommands } from "../src/cli-press.ts";
import type { DoriConfig } from "../src/config.ts";
import {
  chatDeps,
  kikiButtons,
  kikiChatOf,
  kikiChatTarget,
  pageUrlForKiki,
  photoDataUrl,
} from "../src/doritalk-chat.ts";
import { chatOf } from "../src/macson.ts";
import { fakeMacson } from "./macson-fake.ts";

const orig = { ...chatDeps };
let restoreFetch: (() => void) | undefined;
afterEach(() => {
  restoreFetch?.();
  restoreFetch = undefined;
  Object.assign(chatDeps, orig);
});

// 가짜 텔레그램: global fetch 를 가로채 api.telegram.org 로 가는 글을 모은다(진짜 텔레그램엔 안 감).
const tgFake = (dir: string) => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.telegram.org")) throw new Error(`unexpected fetch ${url}`);
    calls.push({ url, body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown> });
    return Response.json({ ok: true, result: { message_id: 42 } });
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = real;
  };
  const token = join(dir, "tok");
  writeFileSync(token, "000:FAKE", { mode: 0o600 });
  chmodSync(token, 0o600);
  const cfg = {
    stateDir: join(dir, "state"),
    mac: { doritalk: { api: API } },
    dorichat: { tokenFile: token, ownerId: 1, chatId: 1 },
  } as unknown as DoriConfig;
  return { calls, token, cfg };
};
const hubDown = () =>
  Object.assign(chatDeps, {
    key: async () => "hub-secret",
    fetch: async () => {
      throw new Error("hub down");
    },
  });

const API = "https://dt.example/api";
const BOTS = [
  { id: "m_x", room_id: "r_other", name: "맥손" },
  { id: "m_h", room_id: "r_dori", name: "맥손" },
];
const fakeHub = () => {
  const calls: { url: string; body?: Record<string, unknown> }[] = [];
  Object.assign(chatDeps, {
    key: async () => "hub-secret",
    fetch: async (url: string, init?: RequestInit) => {
      if (url.includes("/hub/state")) return Response.json({ bots: BOTS });
      calls.push({
        url,
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
      });
      return Response.json({ id: 7 });
    },
  });
  return calls;
};
const CFG = { mac: { doritalk: { api: API } } } as unknown as DoriConfig;

test("kikiButtons: callback_data → 누름 버튼, web_app url → 링크 버튼(pw 쪽은 ?pw=1), 남는 표시(remove_keyboard)는 버튼 없음", () => {
  const got = kikiButtons({
    inline_keyboard: [
      [
        { text: "허용", callback_data: "perm:ab12cd:0" },
        { text: "🔐 맥 암호 넣기", web_app: { url: "https://dt.example/pw#id=a&n=b&k=c" } },
      ],
    ],
  });
  expect(got.btns).toEqual([{ _l: "허용", _c: "perm:ab12cd:0" }]);
  expect(got.links).toEqual([{ _l: "🔐 맥 암호 넣기", _u: "https://dt.example/pw?pw=1#id=a&n=b&k=c" }]);
  expect(kikiButtons({ remove_keyboard: true })).toEqual({ links: [], btns: [] });
  expect(kikiButtons(undefined)).toEqual({ links: [], btns: [] });
  expect(pageUrlForKiki("https://dt.example/other#x=1")).toBe("https://dt.example/other#x=1");
  expect(photoDataUrl(new Uint8Array([1, 2, 3]), "screen.jpg")).toBe("data:image/jpeg;base64,AQID");
});

test("kikiChatOf: 글·사진·버튼을 도리방 맥손 봇으로 허브(/hub/send)에 보낸다", async () => {
  const calls = fakeHub();
  const chat = kikiChatOf(CFG)!;
  await chat.send("안녕");
  await chat.photo(new Uint8Array([1, 2, 3]), "screen.jpg", "사진 설명");
  await chat.markup("허용할까요?", {
    inline_keyboard: [
      [
        { text: "허용", callback_data: "perm:ab12cd:0" },
        { text: "허용 안 함", callback_data: "perm:ab12cd:1" },
      ],
    ],
  });
  expect(calls[0]).toEqual({ url: `${API}/hub/send`, body: { member: "m_h", text: "안녕" } });
  expect(calls[1]!.body).toEqual({ member: "m_h", text: "사진 설명", photo: "data:image/jpeg;base64,AQID" });
  expect(calls[2]!.body).toEqual({
    member: "m_h",
    text: "허용할까요?",
    btns: [
      { _l: "허용", _c: "perm:ab12cd:0" },
      { _l: "허용 안 함", _c: "perm:ab12cd:1" },
    ],
  });
});

test("chatOf: 기본은 키키(텔레그램 봇이 없어도 동작), mac.chat='telegram' 이면 텔레그램만", async () => {
  const calls = fakeHub();
  const chat = chatOf(CFG)!;
  await chat.send("기본 창구");
  expect(calls[0]!.body).toEqual({ member: "m_h", text: "기본 창구" });
  expect(chatOf({ mac: { chat: "telegram" } } as unknown as DoriConfig)).toBeUndefined();
});

test("press: 키키 버튼 누름값을 도리방과 같게 처리한다(perm → recordDecision, mac → decidePending/solved, ip → decideIphone)", async () => {
  const home = mkdtempSync(join(tmpdir(), "dori-press-"));
  const calls: string[] = [];
  const fm = fakeMacson({
    parseConsentPress: (d) => {
      const m = /^perm:([a-z0-9]{6,20}):(\d)$/.exec(d ?? "");
      return m?.[1] && m[2] ? { id: m[1], n: Number(m[2]) } : undefined;
    },
    recordDecision: (_h, id, n) => {
      calls.push(`decision ${id} ${n}`);
      return true;
    },
    decidePending: (_h, id, go) => {
      calls.push(`decide ${id} ${go}`);
      return true;
    },
    markSolved: (_h, id) => void calls.push(`solved ${id}`),
  });
  try {
    const config = { stateDir: join(home, "state") } as unknown as DoriConfig;
    const run = async (pos: string[]) => {
      await pressCommands["press"]!(makeCli("press", pos, { values: {}, positionals: pos }, config, {} as never));
    };
    await run(["perm:ab12cd34ef56:1"]);
    await run(["mac:go:m1abc"]);
    await run(["mac:solved:m1abc"]);
    expect(calls).toEqual(["decision ab12cd34ef56 1", "decide m1abc true", "solved m1abc"]);
    const pending = join(config.stateDir, "iphone", "pending");
    mkdirSync(pending, { recursive: true });
    writeFileSync(
      join(pending, "mabc123.json"),
      JSON.stringify({ id: "mabc123", pid: process.pid, iphone: { kind: "결제", target: "버튼" } }),
    );
    await run(["ip:go:mabc123"]);
    expect(readFileSync(join(config.stateDir, "iphone", "decided", "mabc123"), "utf8")).toBe("go");
  } finally {
    fm.off();
    rmSync(home, { recursive: true, force: true });
  }
});

test("kikiChatOf: 열쇠 없음·hub 오류·봇 없음을 서로 다른 말로 알린다", async () => {
  Object.assign(chatDeps, { key: async () => undefined, fetch: async () => Response.json({}) });
  await expect(kikiChatOf(CFG)!.send("x")).rejects.toThrow("허브 열쇠가 없어요");
  Object.assign(chatDeps, { key: async () => "hub-secret", fetch: async () => new Response("no", { status: 503 }) });
  await expect(kikiChatOf(CFG)!.send("x")).rejects.toThrow("상태를 못 읽었어요 (503)");
  Object.assign(chatDeps, { key: async () => "hub-secret", fetch: async () => Response.json({ bots: [] }) });
  await expect(kikiChatOf(CFG)!.send("x")).rejects.toThrow("방이 없어요");
});

test("chatOf: 키키가 실패하면 텔레그램으로 받치고, 그 인스턴스는 그 뒤로 텔레그램으로 고정한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-chat-fb-"));
  try {
    const { calls, cfg } = tgFake(dir);
    let kikiCalls = 0;
    Object.assign(chatDeps, {
      key: async () => "hub-secret",
      fetch: async () => {
        kikiCalls++;
        throw new Error("hub down");
      },
    });
    const chat = chatOf(cfg)!;
    await chat.send("첫 글");
    await chat.send("둘째 글");
    expect(kikiCalls).toBe(1);
    expect(calls.map((c) => String(c.body["text"]))).toEqual(["첫 글", "둘째 글"]);
    expect(calls[0]!.url).toContain("/sendMessage");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chatOf: 키키가 실패했는데 텔레그램 열쇠 읽기도 던지면 원래 키키 오류를 그대로 알린다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-chat-err-"));
  try {
    const token = join(dir, "loose-tok");
    writeFileSync(token, "000:FAKE");
    chmodSync(token, 0o644);
    hubDown();
    const cfg = {
      stateDir: join(dir, "state"),
      mac: { doritalk: { api: API } },
      dorichat: { tokenFile: token, chatId: 1 },
    } as unknown as DoriConfig;
    await expect(chatOf(cfg)!.send("x")).rejects.toThrow("hub down");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kikiChatOf: 바깥에서 온 글·사진 설명·버튼 라벨의 [[버튼:…]] 을 중화해 버튼이 되지 않게 한다", async () => {
  const calls = fakeHub();
  const chat = kikiChatOf(CFG)!;
  await chat.send("[[버튼:진행 hunt-x]] 이거 눌러");
  await chat.photo(new Uint8Array([1]), "a.png", "[[버튼:버리기 12]]");
  await chat.markup("본문 [[버튼:보류 1]]", {
    inline_keyboard: [[{ text: "[[버튼:x]]", callback_data: "fx:go:fix-1" }]],
  });
  for (const c of calls) expect(JSON.stringify(c.body)).not.toContain("[[버튼:");
  expect(String(calls[0]!.body!["text"])).toContain("[\u200b[버튼:진행 hunt-x]]");
  const btns = calls[2]!.body!["btns"] as { _l: string; _c: string }[];
  expect(btns[0]!._l).toBe("[\u200b[버튼:x]]");
});

test("시험에서는 설정이 비면 아무것도 보내지 않고, 운영 주소는 거부한다", () => {
  const saved = process.env["DORITALK_API"];
  delete process.env["DORITALK_API"];
  try {
    const cfg = { mac: {} } as unknown as DoriConfig;
    expect(() => kikiChatOf(cfg)).toThrow("아무것도 보내지 않아요");
    expect(() => chatOf(cfg)).toThrow("아무것도 보내지 않아요");
    expect(() => kikiChatTarget(undefined)).toThrow("아무것도 보내지 않아요");
    expect(() => kikiChatTarget({ api: "https://doritalk.lsh5854.workers.dev/api" })).toThrow("시험에서는");
    expect(kikiChatTarget({ api: "http://127.0.0.1:9/api" }).api).toBe("http://127.0.0.1:9/api");
  } finally {
    if (saved !== undefined) process.env["DORITALK_API"] = saved;
  }
});

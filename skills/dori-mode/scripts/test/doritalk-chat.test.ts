/** 맥손의 말 걸기 창구가 도리톡(키키)으로: 글·사진·버튼(링크·누름)을 허브로 보내고, 기본 창구는 키키(텔레그램은 mac.chat="telegram"). */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCli } from "../src/cli-context.ts";
import { pressCommands } from "../src/cli-press.ts";
import type { DoriConfig } from "../src/config.ts";
import { chatDeps, kikiButtons, kikiChatOf, pageUrlForKiki, photoDataUrl } from "../src/doritalk-chat.ts";
import { chatOf } from "../src/macson.ts";
import { fakeMacson } from "./macson-fake.ts";

const orig = { ...chatDeps };
afterEach(() => Object.assign(chatDeps, orig));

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
      calls.push({ url, body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown> });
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
    inline_keyboard: [[{ text: "허용", callback_data: "perm:ab12cd:0" }, { text: "허용 안 함", callback_data: "perm:ab12cd:1" }]],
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
    writeFileSync(join(pending, "mabc123.json"), JSON.stringify({ id: "mabc123", pid: process.pid, iphone: { kind: "결제", target: "버튼" } }));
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

test("chatOf: 텔레그램 열쇠를 읽다 던져도 키키 길은 그대로 산다", async () => {
  const calls = fakeHub();
  const cfg = { mac: { doritalk: { api: API } }, dorichat: { tokenFile: join(tmpdir(), "no-such-token-file-xyz") } } as unknown as DoriConfig;
  const chat = chatOf(cfg)!;
  await chat.send("그래도 가요");
  expect(calls[0]!.body).toEqual({ member: "m_h", text: "그래도 가요" });
});

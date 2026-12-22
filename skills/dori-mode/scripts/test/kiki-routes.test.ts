/** 키키 길 시험: fixer 버튼 보내기(sendFixes)·아이폰 승인 요청(approve iphone)·fixer 버튼 누름(press fx:) — 가짜 hub 로만(운영 DB 금지). */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCli } from "../src/cli-context.ts";
import { sendFixes } from "../src/cli-fixer-decide.ts";
import { oneLine, pressCommands } from "../src/cli-press.ts";
import type { DoriConfig } from "../src/config.ts";
import { chatDeps } from "../src/doritalk-chat.ts";

const orig = { ...chatDeps };
let restoreFetch: (() => void) | undefined;
afterEach(() => {
  restoreFetch?.();
  restoreFetch = undefined;
  Object.assign(chatDeps, orig);
});
const API = "https://dt.example/api";
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const TG_PRELOAD = join(import.meta.dir, "fixtures", "iphone", "fake-telegram.ts");
// 진짜 8x8 PNG(시험 사진도 유효한 그림이어야 화면에 ? 가 안 그려진다).
const SHOT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGOQm3YHKxpiEgDjgmQBC4Y8DAAAAABJRU5ErkJggg==";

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
  return { calls, token };
};

test("sendFixes: fixer 결과를 키키 버튼(fx:go/drop)으로 보내고, hub 가 거절하면 텔레그램이 없으면 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fix-kiki-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    for (const k of ["fix-1", "fix-2"])
      writeFileSync(
        join(stateDir, "fixer", `${k}.json`),
        JSON.stringify({ kind: "self", summary: "고침", pr: "https://github.com/o/r/pull/7" }),
      );
    const config = { stateDir, mac: { doritalk: { api: API } } } as unknown as DoriConfig;
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let stateCalls = 0;
    Object.assign(chatDeps, {
      key: async () => "hub-secret",
      fetch: async (url: string, init?: RequestInit) => {
        if (url.includes("/hub/state")) {
          stateCalls++;
          return Response.json({ bots: [{ id: "b_m", room_id: "r_dori", name: "맥손" }] });
        }
        calls.push({ url, body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown> });
        return Response.json({ id: 7 });
      },
    });
    expect(await sendFixes(config)).toBe(2);
    expect(stateCalls).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${API}/hub/send`);
    expect(calls[0]!.body).toMatchObject({
      member: "b_m",
      btns: [
        { _l: "합치기", _c: "fx:go:fix-1" },
        { _l: "버리기", _c: "fx:drop:fix-1" },
      ],
    });
    Object.assign(chatDeps, { key: async () => "hub-secret", fetch: async () => new Response("nope", { status: 503 }) });
    expect(await sendFixes(config)).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("press fx:: fixer 버튼 누름을 decideFix 로 넘긴다(가짜 harness)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fx-press-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    writeFileSync(join(stateDir, "fixer", "fix-1.json"), JSON.stringify({ kind: "self", summary: "고침" }));
    const config = { stateDir, incidents: { harness: ["/usr/bin/true"] } } as unknown as DoriConfig;
    const pos = ["fx:drop:fix-1"];
    await pressCommands["press"]!(makeCli("press", pos, { values: {}, positionals: pos }, config, {} as never));
    expect(existsSync(join(stateDir, "fixer", "fix-1.done.json"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approve iphone: 키키로 [진행]/[버리기](ip:go/drop) 승인 요청을 보낸다(가짜 hub)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-iphone-kiki-"));
  const got: { body: Record<string, unknown> }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/api/hub/state") return Response.json({ bots: [{ id: "b_m", room_id: "r_dori", name: "맥손" }] });
      if (u.pathname === "/api/hub/send") {
        got.push({ body: (await req.json()) as Record<string, unknown> });
        return Response.json({ id: 7 });
      }
      return new Response("nope", { status: 404 });
    },
  });
  try {
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({ stateDir: join(dir, "state"), mac: { doritalk: { api: `http://127.0.0.1:${server.port}/api` } } }),
    );
    const p = Bun.spawn(["bun", CLI, "approve", "iphone", "결제", "결제 버튼"], {
      env: { ...process.env, DORI_CONFIG: config, DORITALK_HUB_KEY: "test-hub" },
      stdout: "pipe",
      stderr: "pipe",
    });
    for (let i = 0; i < 120 && got.length === 0; i++) await Bun.sleep(100);
    expect(got.length).toBe(1);
    expect(got[0]!.body).toMatchObject({ member: "b_m" });
    const btns = got[0]!.body["btns"] as { _l: string; _c: string }[];
    expect(btns.map((b) => b._l)).toEqual(["진행", "버리기"]);
    expect(btns[0]!._c).toMatch(/^ip:go:m[0-9a-z]{4,20}$/);
    expect(btns[1]!._c).toMatch(/^ip:drop:m[0-9a-z]{4,20}$/);
    expect(String(got[0]!.body["text"])).toContain("결제");
    p.kill("SIGTERM");
    expect(await p.exited).toBe(1);
  } finally {
    void server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sendFixes: 키키가 실패하면 텔레그램으로 받치고, 열쇠는 한 번만 읽는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fix-tg-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    for (const k of ["fix-1", "fix-2"])
      writeFileSync(join(stateDir, "fixer", `${k}.json`), JSON.stringify({ kind: "self", summary: "고침", pr: "https://github.com/o/r/pull/7" }));
    const { calls, token } = tgFake(dir);
    let kikiFetches = 0;
    Object.assign(chatDeps, {
      key: async () => "hub-secret",
      fetch: async () => {
        kikiFetches++;
        throw new Error("hub down");
      },
    });
    const config = {
      stateDir,
      mac: { doritalk: { api: API } },
      dorichat: { tokenFile: token, ownerId: 1, chatId: 1 },
    } as unknown as DoriConfig;
    expect(await sendFixes(config)).toBe(2);
    expect(kikiFetches).toBe(1);
    expect(calls.map((c) => String(c.body["text"]))).toEqual(["[어젯밤 고친 것] fix-1: 고침 https://github.com/o/r/pull/7", "[어젯밤 고친 것] fix-2: 고침 https://github.com/o/r/pull/7"]);
    expect(calls[0]!.url).toContain("/sendMessage");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approve iphone: 키키가 실패하면 텔레그램으로 받친다(가짜 hub 500 + 가짜 텔레그램)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-iphone-fb-"));
  const bad = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("down", { status: 500 }),
  });
  try {
    const token = join(dir, "tok");
    writeFileSync(token, "000:FAKE", { mode: 0o600 });
    chmodSync(token, 0o600);
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        stateDir: join(dir, "state"),
        mac: { doritalk: { api: `http://127.0.0.1:${bad.port}/api` } },
        dorichat: { tokenFile: token, ownerId: 1, chatId: 1 },
      }),
    );
    const log = join(dir, "tg.log");
    const p = Bun.spawn(["bun", "--preload", TG_PRELOAD, CLI, "approve", "iphone", "결제", "결제 버튼"], {
      env: { ...process.env, DORI_CONFIG: config, DORITALK_HUB_KEY: "test-hub", FAKE_TG_LOG: log },
      stdout: "pipe",
      stderr: "pipe",
    });
    let out = "";
    for (let i = 0; i < 120; i++) {
      out = existsSync(log) ? readFileSync(log, "utf8") : "";
      if (out.includes("ip:go")) break;
      await Bun.sleep(100);
    }
    expect(out).toContain("sendMessage");
    expect(out).toContain("ip:go");
    expect(out).toContain("ip:drop");
    p.kill("SIGTERM");
    expect(await p.exited).toBe(1);
  } finally {
    void bad.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("press 한 줄: 여러 줄 fixer 답(gh 출력이 붙은 실패 등)은 한 줄로 접어 보낸다", () => {
  expect(oneLine("fix-1: PR 검사가 초록이 아니에요\ngh: FAIL 1\n  FAIL 2  \n")).toBe("fix-1: PR 검사가 초록이 아니에요 gh: FAIL 1 FAIL 2");
  expect(oneLine("  한 줄  ")).toBe("한 줄");
});

test("approve iphone: 사진은 키키로 갔는데 질문이 실패하면 텔레그램으로 받치며 사진도 그쪽으로 다시 보낸다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-iphone-split-"));
  const got: Record<string, unknown>[] = [];
  const hub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/api/hub/state") return Response.json({ bots: [{ id: "b_m", room_id: "r_dori", name: "맥손" }] });
      if (u.pathname === "/api/hub/send") {
        const body = (await req.json()) as Record<string, unknown>;
        got.push(body);
        // 사진은 받고 질문(글)은 거절: say 가 실패해 텔레그램으로 받치는 길.
        return body["photo"] ? Response.json({ id: 7 }) : new Response("nope", { status: 500 });
      }
      return new Response("nope", { status: 404 });
    },
  });
  try {
    const token = join(dir, "tok");
    writeFileSync(token, "000:FAKE", { mode: 0o600 });
    chmodSync(token, 0o600);
    const shotDir = mkdtempSync(join(tmpdir(), "dori-iphone-"));
    chmodSync(shotDir, 0o700);
    const shot = join(shotDir, "screen.png");
    writeFileSync(shot, Buffer.from(SHOT_PNG, "base64"), { mode: 0o600 });
    chmodSync(shot, 0o600);
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        stateDir: join(dir, "state"),
        mac: { doritalk: { api: `http://127.0.0.1:${hub.port}/api` } },
        dorichat: { tokenFile: token, ownerId: 1, chatId: 1 },
      }),
    );
    const log = join(dir, "tg.log");
    const p = Bun.spawn(
      ["bun", "--preload", TG_PRELOAD, CLI, "approve", "iphone", "--kind", "결제", "--target", "결제 버튼", `--shot=${shot}`],
      {
        env: { ...process.env, DORI_CONFIG: config, DORITALK_HUB_KEY: "test-hub", FAKE_TG_LOG: log },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    let out = "";
    for (let i = 0; i < 150; i++) {
      out = existsSync(log) ? readFileSync(log, "utf8") : "";
      if (out.includes("ip:go")) break;
      await Bun.sleep(100);
    }
    expect(got.some((b) => b["photo"])).toBe(true);
    expect(out).toContain("sendPhoto");
    expect(out).toContain("sendMessage");
    expect(out.indexOf("sendPhoto")).toBeLessThan(out.indexOf("sendMessage"));
    expect(out).toContain("ip:go");
    p.kill("SIGTERM");
    expect(await p.exited).toBe(1);
  } finally {
    void hub.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("press ip:: 진행은 한 번만 인정되고, 같은 누름을 다시 보내면 이미 처리했어요", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-ip-once-"));
  try {
    const stateDir = join(dir, "state");
    const pending = join(stateDir, "iphone", "pending");
    mkdirSync(pending, { recursive: true });
    writeFileSync(join(pending, "mabc123.json"), JSON.stringify({ id: "mabc123", pid: process.pid, iphone: { kind: "결제", target: "버튼" } }));
    const config = { stateDir } as unknown as DoriConfig;
    const run = async (pos: string[]) => pressCommands["press"]!(makeCli("press", pos, { values: {}, positionals: pos }, config, {} as never));
    await run(["ip:go:mabc123"]);
    expect(readFileSync(join(stateDir, "iphone", "decided", "mabc123"), "utf8")).toBe("go");
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    try {
      await run(["ip:go:mabc123"]);
    } finally {
      console.log = origLog;
    }
    expect(logs.join("\n")).toContain("이미 처리했어요");
    expect(readFileSync(join(stateDir, "iphone", "decided", "mabc123"), "utf8")).toBe("go");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 키키 길 시험: fixer 버튼 보내기(sendFixes)·아이폰 승인 요청(approve iphone)·fixer 버튼 누름(press fx:) — 가짜 hub 로만(운영 DB 금지). */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCli } from "../src/cli-context.ts";
import { sendFixes } from "../src/cli-fixer-decide.ts";
import { pressCommands } from "../src/cli-press.ts";
import type { DoriConfig } from "../src/config.ts";
import { chatDeps } from "../src/doritalk-chat.ts";

const orig = { ...chatDeps };
afterEach(() => Object.assign(chatDeps, orig));
const API = "https://dt.example/api";
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

test("sendFixes: fixer 결과를 키키 버튼(fx:go/drop)으로 보내고, hub 가 거절하면 텔레그램이 없으면 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fix-kiki-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    writeFileSync(
      join(stateDir, "fixer", "fix-1.json"),
      JSON.stringify({ kind: "self", summary: "고침", pr: "https://github.com/o/r/pull/7" }),
    );
    const config = { stateDir, mac: { doritalk: { api: API } } } as unknown as DoriConfig;
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    Object.assign(chatDeps, {
      key: async () => "hub-secret",
      fetch: async (url: string, init?: RequestInit) => {
        if (url.includes("/hub/state")) return Response.json({ bots: [{ id: "b_m", room_id: "r_dori", name: "맥손" }] });
        calls.push({ url, body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown> });
        return Response.json({ id: 7 });
      },
    });
    expect(await sendFixes(config)).toBe(1);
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

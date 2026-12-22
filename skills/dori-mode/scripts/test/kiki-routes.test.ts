/** 키키 길 시험: fixer 버튼 보내기(sendFixes)·fixer 버튼 누름(press fx:), 한 줄 답·중화·한 번만 누름 — 가짜 hub·가짜 runner 만(운영 DB 금지). */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCli } from "../src/cli-context.ts";
import { sendFixes } from "../src/cli-fixer-decide.ts";
import { oneLine, pressCommands, pressData } from "../src/cli-press.ts";
import type { DoriConfig } from "../src/config.ts";
import { chatDeps } from "../src/doritalk-chat.ts";
import type { Runner } from "../src/run.ts";

const orig = { ...chatDeps };
let restoreFetch: (() => void) | undefined;
afterEach(() => {
  restoreFetch?.();
  restoreFetch = undefined;
  Object.assign(chatDeps, orig);
});
const API = "https://dt.example/api";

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

const fixJson = (summary = "고침") => JSON.stringify({ kind: "self", summary, pr: "https://github.com/o/r/pull/7" });

test("sendFixes: fixer 결과를 키키 버튼(fx:go/drop)으로 보내고, hub 가 거절하면 텔레그램이 없으면 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fix-kiki-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    for (const k of ["fix-1", "fix-2"]) writeFileSync(join(stateDir, "fixer", `${k}.json`), fixJson());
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
        calls.push({
          url,
          body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
        });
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
    Object.assign(chatDeps, {
      key: async () => "hub-secret",
      fetch: async () => new Response("nope", { status: 503 }),
    });
    expect(await sendFixes(config)).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sendFixes: 키키가 실패하면 텔레그램으로 받치고, 열쇠는 한 번만 읽는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fix-tg-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    for (const k of ["fix-1", "fix-2"]) writeFileSync(join(stateDir, "fixer", `${k}.json`), fixJson());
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
    expect(calls.map((c) => String(c.body["text"]))).toEqual([
      "[어젯밤 고친 것] fix-1: 고침 https://github.com/o/r/pull/7",
      "[어젯밤 고친 것] fix-2: 고침 https://github.com/o/r/pull/7",
    ]);
    expect(calls[0]!.url).toContain("/sendMessage");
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

test("press fx:go: 합쳐진 fixer 답은 deploy --background 를 시작한다(가짜 gh·가짜 runner)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fx-go-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    writeFileSync(join(stateDir, "fixer", "fix-1.json"), fixJson());
    writeFileSync(join(stateDir, "fixer", "fix-2.json"), JSON.stringify({ kind: "self", summary: "고침" }));
    const config = {
      stateDir,
      incidents: { harness: ["/usr/bin/true"] },
      fixer: { live: dir, repo: "o/r" },
    } as unknown as DoriConfig;
    const calls: string[][] = [];
    const run: Runner = async (argv) => {
      calls.push([...argv]);
      return { code: 0, out: "", err: "" };
    };
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    try {
      expect(await pressData(config, "fx:go:fix-1", run)).toBe(true);
    } finally {
      console.log = origLog;
    }
    expect(calls.some((a) => a.includes("deploy") && a.includes("--background"))).toBe(true);
    expect(logs.join("\n")).toContain("합쳤고");

    calls.length = 0;
    const logs2: string[] = [];
    console.log = (...a: unknown[]) => void logs2.push(a.map(String).join(" "));
    try {
      expect(await pressData(config, "fx:go:fix-2", run)).toBe(true);
    } finally {
      console.log = origLog;
    }
    expect(calls.some((a) => a.includes("deploy"))).toBe(false);
    expect(logs2.join("\n")).toContain("확인했어요");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("press 한 줄: 여러 줄 fixer 답(gh 출력이 붙은 실패 등)은 한 줄로 접어 보낸다", () => {
  expect(oneLine("fix-1: PR 검사가 초록이 아니에요\ngh: FAIL 1\n  FAIL 2  \n")).toBe(
    "fix-1: PR 검사가 초록이 아니에요 gh: FAIL 1 FAIL 2",
  );
  expect(oneLine("  한 줄  ")).toBe("한 줄");
});

test("press ip:: 진행은 한 번만 인정되고, 같은 누름을 다시 보내면 이미 처리했어요", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-ip-once-"));
  try {
    const stateDir = join(dir, "state");
    const pending = join(stateDir, "iphone", "pending");
    mkdirSync(pending, { recursive: true });
    writeFileSync(
      join(pending, "mabc123.json"),
      JSON.stringify({ id: "mabc123", pid: process.pid, iphone: { kind: "결제", target: "버튼" } }),
    );
    const config = { stateDir } as unknown as DoriConfig;
    const run = async (pos: string[]) =>
      pressCommands["press"]!(makeCli("press", pos, { values: {}, positionals: pos }, config, {} as never));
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

test("press fx:go: 검사 실패 답의 여러 줄·[[버튼:…]] 은 한 줄로 접고 중화한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-fx-fail-"));
  try {
    const stateDir = join(dir, "state");
    mkdirSync(join(stateDir, "fixer"), { recursive: true });
    writeFileSync(join(stateDir, "fixer", "fix-1.json"), fixJson());
    const config = {
      stateDir,
      incidents: { harness: ["/usr/bin/true"] },
      fixer: { live: dir, repo: "o/r" },
    } as unknown as DoriConfig;
    const run: Runner = async (argv) =>
      argv.includes("checks")
        ? { code: 1, out: "gh: FAIL 1\n[[버튼:진행 hunt-x]]\n", err: "" }
        : { code: 0, out: "", err: "" };
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    try {
      expect(await pressData(config, "fx:go:fix-1", run)).toBe(true);
    } finally {
      console.log = origLog;
    }
    const out = logs[0] ?? "";
    expect(logs).toHaveLength(1);
    expect(out).toContain("PR 검사가 아직 초록이 아니에요");
    expect(out).toContain("[\u200b[버튼:진행 hunt-x]]");
    expect(out).not.toContain("[[버튼:");
    expect(out).not.toContain("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserCmd, BrowserResult } from "../src/browser-bridge.ts";
import type { DoriConfig } from "../src/config.ts";
import { type MacHost, superagentHost } from "../src/mac-host.ts";
import { parseMacPress } from "../src/mac.ts";
import type { Engine } from "../src/mac-engine.ts";
import { OWNER_BUSY } from "../src/mac-run.ts";
import { loginByOwner, markSolved, tabShot, waitOwner } from "../src/mac-owner-wait.ts";
import { doWeb, type WebCtx, type WebPage } from "../src/mac-web.ts";

const config = (): MacHost =>
  superagentHost({ stateDir: mkdtempSync(join(tmpdir(), "owner-wait-")) } as unknown as DoriConfig);
const idOf = (markup: unknown): string =>
  parseMacPress((markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]?.[0]?.callback_data)
    ?.id ?? "";
const loginPage = (login: boolean): WebPage => ({
  url: "https://nid.example/login",
  title: "로그인",
  login,
  captcha: false,
  items: [],
  text: "",
});

test("a login 맥손 could not finish: the tab's photo, then 했어, and a press goes on even while the form is up", async () => {
  const c = config();
  const order: string[] = [];
  let id = "";
  const ok = await waitOwner(c, "login", "https://nid.example/login", async () => true, {
    why: "사파리에 암호 목록을 열어 뒀어요",
    photo: async () => new Uint8Array([1, 2, 3]),
    shot: async (_p, caption) => void order.push(`photo:${caption}`),
    say: async (text, markup) => {
      order.push(text);
      if (markup) id = idOf(markup);
    },
    tickMs: 1,
    sleep: async () => void (id && markSolved(c, id)),
  });
  expect(ok).toBe(true);
  expect(order[0]).toStartWith("photo:");
  expect(order[1]).toContain("로그인에서 막혔어요");
  expect(order[1]).toContain("사파리에 암호 목록을 열어 뒀어요");
  expect(order.at(-1)).toContain("이어서");
});

test("a photo that fails to send still lets the ask go out", async () => {
  const said: string[] = [];
  await waitOwner(config(), "captcha", "https://a.b", async () => false, {
    photo: async () => new Uint8Array([1]),
    shot: async () => {
      throw new Error("413");
    },
    say: async (text) => void said.push(text),
    tickMs: 1,
    sleep: async () => undefined,
  });
  expect(said[0]).toContain("캡챠");
});

test("a login nobody finishes gives up in time; with no photo only the ask goes out", async () => {
  const said: string[] = [];
  const shots: string[] = [];
  const ok = await waitOwner(config(), "login", "https://nid.example/login", async () => true, {
    photo: async () => undefined,
    shot: async (_p, caption) => void shots.push(caption),
    say: async (text) => void said.push(text),
    waitMs: 3,
    tickMs: 1,
    sleep: async () => undefined,
  });
  expect(ok).toBe(false);
  expect(shots).toEqual([]);
  expect(said.at(-1)).toContain("멈췄어요");
});

test("the login form gone counts as logged in, and the web step goes on with the page", async () => {
  let up = 2;
  const b = async (c: BrowserCmd): Promise<BrowserResult> =>
    c.op === "snapshot" ? { ok: true, data: loginPage(--up > 0) } : { ok: true };
  const r = await loginByOwner(config(), b, "https://nid.example/login", "", 7, {
    say: async () => undefined,
    tickMs: 1,
    sleep: async () => undefined,
  });
  expect(r.ok).toBe(true);
  expect(r.end).toBeUndefined();
});

test("an unreadable tab is not taken for a finished login", async () => {
  const said: string[] = [];
  const r = await loginByOwner(config(), async () => ({ ok: false, error: "bridge down" }), "https://x", "", 7, {
    say: async (text) => void said.push(text),
    waitMs: 3,
    tickMs: 1,
    sleep: async () => undefined,
  });
  expect(r.ok).toBe(false);
  expect(said.some((t) => t.includes("사라졌어요"))).toBe(false);
});

const ctx = (login: WebCtx["login"], waitLogin?: WebCtx["waitLogin"]): WebCtx => ({
  browser: async () => ({ ok: true }),
  tab: 7,
  page: loginPage(true),
  hold: async () => undefined,
  stopped: () => false,
  login,
  waitLogin,
});

test("the web login step hands an unpicked login to the owner, and a picked one goes straight on", async () => {
  const asked: unknown[][] = [];
  const wait: WebCtx["waitLogin"] = async (...a) => {
    asked.push(a);
    return { ok: true, result: "지브가 로그인했어요" };
  };
  const unpicked = await doWeb(
    { do: "web", op: "login" } as never,
    ctx(async () => ({ ok: true, result: "목록을 열어 뒀어요" }), wait),
  );
  expect(unpicked).toEqual({ ok: true, result: "지브가 로그인했어요" });
  expect(asked).toEqual([["https://nid.example/login", "목록을 열어 뒀어요", 7]]);
  const picked = await doWeb(
    { do: "web", op: "login" } as never,
    ctx(async () => ({ ok: true, result: "채웠어요", picked: true }), wait),
  );
  expect(picked.ok).toBe(true);
  expect(asked).toHaveLength(1);
  const unwired = await doWeb(
    { do: "web", op: "login" } as never,
    ctx(async () => ({ ok: true, result: "목록" })),
  );
  expect(unwired.end?.text).toBe("목록");
  let halted = false;
  const login: WebCtx["login"] = async () => {
    halted = true;
    return { ok: false, result: "미뤘어요" };
  };
  const stopped = await doWeb({ do: "web", op: "login" } as never, { ...ctx(login, wait), stopped: () => halted });
  expect(stopped).toEqual({ ok: false, result: "미뤘어요" });
  expect(asked).toHaveLength(1);
  const busy = await doWeb(
    { do: "web", op: "login" } as never,
    ctx(async () => ({ ok: false, result: OWNER_BUSY }), wait),
  );
  expect(busy).toEqual({ ok: false, result: OWNER_BUSY });
  expect(asked).toHaveLength(1);
});

test("only a tab Safari already shows is photographed, from its own window", async () => {
  const calls: string[] = [];
  const engine = {
    call: async (m: string, a?: { target?: string }) => {
      calls.push(a?.target ? `${m}:${a.target}` : m);
      return m === "windows"
        ? { result: [{ id: "w2", app: "Safari", title: "로그인", focused: false }] }
        : { result: { data: Buffer.from([9]).toString("base64") } };
    },
  } as unknown as Engine;
  const tabs = (active: boolean) => async (): Promise<BrowserResult> => ({
    ok: true,
    data: [{ tabId: 7, title: "로그인", active }],
  });
  expect(await tabShot(engine, tabs(true), 7)).toEqual(new Uint8Array([9]));
  expect(calls).toEqual(["windows", "capture:w2"]);
  expect(await tabShot(engine, tabs(false), 7)).toBeUndefined();
  expect(await tabShot(engine, tabs(true), undefined)).toBeUndefined();
  const twin = {
    call: async (m: string) =>
      m === "windows"
        ? {
            result: [
              { id: "w1", app: "Safari", title: "로그인", focused: true },
              { id: "w2", app: "Safari", title: "로그인", focused: false },
            ],
          }
        : { result: { data: "CQ==" } },
  } as unknown as Engine;
  expect(await tabShot(twin, tabs(true), 7)).toBeUndefined();
});

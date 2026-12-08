import { expect, test } from "bun:test";

import type { BrowserCmd, BrowserResult } from "../src/browser-bridge.ts";
import { codeAgain } from "../src/mac-code.ts";
import { doWeb } from "../src/mac-web.ts";
import type { SmsRange } from "../src/sms.ts";

type Item = { ref: string; kind: string; label: string; filled?: boolean };
const pageOf = (items: Item[]) => ({
  url: "https://nid.naver.com/verify",
  title: "인증번호 입력",
  login: false,
  captcha: false,
  items,
  text: "",
});

const safari = (snapshots: ReturnType<typeof pageOf>[]) => {
  const sent: BrowserCmd[] = [];
  const browser = async (c: BrowserCmd): Promise<BrowserResult> => {
    sent.push(c);
    const next = c.op === "snapshot" ? snapshots.shift() : undefined;
    return c.op === "snapshot" ? (next ? { ok: true, data: next } : { ok: false, error: "닫힘" }) : { ok: true };
  };
  return { sent, browser };
};
const PAGE = pageOf([
  { ref: "e9", kind: "input:text", label: "인증번호" },
  { ref: "e10", kind: "button", label: "확인" },
]);
const held = {
  tabId: 7,
  url: PAGE.url,
  label: "인증번호",
  kind: "input:text",
  code: { since: 1_000, from: "네이버", ref: "e9" },
};
const sms = (ranges: SmsRange[] = []) => ({
  since: 1_000,
  from: "네이버",
  latest: async (q: SmsRange) => {
    ranges.push(q);
    return { t: 2_000, from: "네이버", text: "인증번호 [482911]", code: "482911" };
  },
  ask: async () => undefined,
});

test("codeAgain: 진행 뒤 같은 페이지·같은 칸에만, 그 보낸 이(from)·since 의 문자 번호를 넣는다", async () => {
  const ranges: SmsRange[] = [];
  const s = safari([PAGE, PAGE]);
  const r = await codeAgain(s.browser, held, sms(ranges));
  expect(r.ok).toBe(true);
  expect(r.note).not.toContain("482911");
  expect(ranges[0]).toEqual({ since: 1_000, from: "네이버" });
  expect(s.sent.at(-1)).toEqual({ op: "type", args: { tabId: 7, ref: "e9", text: "482911" } });
});

test("codeAgain: 페이지가 바뀌었거나 칸이 없으면 문자를 묻지도 넣지도 않는다", async () => {
  const ranges: SmsRange[] = [];
  const moved = safari([{ ...PAGE, url: "https://evil.example/verify" }]);
  expect((await codeAgain(moved.browser, held, sms(ranges))).note).toContain("페이지가 바뀌어서");
  const noField = safari([pageOf([{ ref: "e1", kind: "input:text", label: "검색어" }])]);
  expect((await codeAgain(noField.browser, held, sms(ranges))).note).toContain("칸이 페이지에 없어서");
  expect(ranges).toHaveLength(0);
  for (const s of [moved, noField]) expect(s.sent.filter((c) => c.op === "type")).toHaveLength(0);
});

test("codeAgain: 승인한 칸이 이미 차 있으면 넣지 않고, 기다리는 사이 찼어도 넣지 않는다", async () => {
  const filled = safari([pageOf([{ ref: "e9", kind: "input:text", label: "인증번호", filled: true }])]);
  expect((await codeAgain(filled.browser, held, sms())).note).toContain("칸에 이미 글이 있어요");
  expect(filled.sent.filter((c) => c.op === "type")).toHaveLength(0);
  const later = safari([PAGE, pageOf([{ ref: "e9", kind: "input:text", label: "인증번호", filled: true }])]);
  expect((await codeAgain(later.browser, held, sms())).note).toContain("칸에 이미 글이 있어요");
  expect(later.sent.filter((c) => c.op === "type")).toHaveLength(0);
});

test("codeAgain: 이름이 같은 칸 둘이면 승인한 칸(ref)에만 넣고, 그 칸이 차 있으면 넣지 않는다", async () => {
  const two = pageOf([
    { ref: "e1", kind: "input:text", label: "인증번호", filled: true },
    { ref: "e2", kind: "input:text", label: "인증번호" },
  ]);
  const second = { ...held, code: { since: 1_000, from: "네이버", ref: "e2" } };
  const s = safari([two, two]);
  expect((await codeAgain(s.browser, second, sms())).ok).toBe(true);
  expect(s.sent.at(-1)).toEqual({ op: "type", args: { tabId: 7, ref: "e2", text: "482911" } });
  const first = safari([pageOf(two.items.map((i, n) => (n === 0 ? { ...i, filled: true } : i)))]);
  expect((await codeAgain(first.browser, second, sms())).note).toContain("칸에 이미 글이 있어요");
  expect(first.sent.filter((c) => c.op === "type")).toHaveLength(0);
});

const typeInto = async (stale: Item, fresh: ReturnType<typeof pageOf>) => {
  let snap = 0;
  const sent: BrowserCmd[] = [];
  const browser = async (c: BrowserCmd): Promise<BrowserResult> => {
    sent.push(c);
    if (c.op !== "snapshot") return { ok: true };
    snap++;
    const d = pageOf(snap > 1 ? fresh.items : [{ ref: "e1", kind: "button", label: "확인" }]);
    return { ok: true, data: d };
  };
  const r = await doWeb(
    { do: "web", op: "type", ref: stale.ref, text: "482911" },
    { browser, tab: 7, page: pageOf([stale]), hold: async () => undefined, stopped: () => false },
  );
  return { r, sent };
};

test("op type: 다시 읽어 보니 그 칸이 비었으면 넣는다", async () => {
  const got = await typeInto(
    { ref: "e9", kind: "input:text", label: "인증번호", filled: true },
    pageOf([{ ref: "e9", kind: "input:text", label: "인증번호" }]),
  );
  expect(got.sent.find((c) => c.op === "snapshot")).toBeDefined();
  expect(got.r.result).not.toContain("더 이상");
});

test("op type: 다시 읽어도 그 칸이 차 있으면 넣지 않는다", async () => {
  const got = await typeInto(
    { ref: "e9", kind: "input:text", label: "인증번호", filled: true },
    pageOf([{ ref: "e9", kind: "input:text", label: "인증번호", filled: true }]),
  );
  expect(got.r.result).toContain("칸에 이미 글이 있어요");
  expect(got.sent.filter((c) => c.op === "type")).toHaveLength(0);
});

test("op type: 다시 읽은 페이지에 그 칸이 없으면 넣지 않는다", async () => {
  const got = await typeInto(
    { ref: "e9", kind: "input:text", label: "인증번호", filled: true },
    pageOf([{ ref: "e1", kind: "button", label: "확인" }]),
  );
  expect(got.r.result).toContain("칸에 이미 글이 있어요");
  expect(got.sent.filter((c) => c.op === "type")).toHaveLength(0);
});

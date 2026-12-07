import { expect, test } from "bun:test";

import { codeField } from "../src/mac-login.ts";
import { doWeb, type WebPage } from "../src/mac-web.ts";

type Box = {
  readonly tagName: string;
  readonly type?: string;
  readonly value?: string;
  readonly attrs?: Readonly<Record<string, string>>;
};
type Item = { ref: string; kind: string; label?: string; filled?: boolean; href?: string };
const clean = (t: string | null | undefined): string => (t || "").replace(/\s+/g, " ").trim().slice(0, 70);
const textBox = (e: Box): boolean => e.tagName === "INPUT" || e.tagName === "TEXTAREA";
const get = (e: Box, n: string): string | null => e.attrs?.[n] ?? null;
const labelOf = (e: Box): string =>
  clean(
    get(e, "aria-label") ||
      get(e, "innerText") ||
      (textBox(e) ? "" : e.value) ||
      get(e, "placeholder") ||
      get(e, "title") ||
      get(e, "name") ||
      get(e, "alt"),
  );
const kindOf = (e: Box): string => {
  const tag = e.tagName.toLowerCase();
  if (tag === "input") return `input:${(e.type || "text").toLowerCase()}`;
  return get(e, "role") || tag;
};
const itemOf = (ref: string, e: Box): Item => {
  const it: Item = { ref, kind: kindOf(e), label: labelOf(e) };
  if (textBox(e) && e.value) it.filled = true;
  if (e.tagName === "A") it.href = (e.value ?? "").slice(0, 120);
  return it;
};

test("도리 손 항목: 값이 있는 글자 칸은 filled: true 만 싣고, 그 값은 이름으로도 나가지 않는다", () => {
  expect(itemOf("e1", { tagName: "INPUT", type: "text", value: "482911", attrs: { placeholder: "인증번호" } })).toEqual(
    { ref: "e1", kind: "input:text", label: "인증번호", filled: true },
  );
  expect(itemOf("e2", { tagName: "INPUT", type: "text", attrs: { placeholder: "인증번호" } })).toEqual({
    ref: "e2",
    kind: "input:text",
    label: "인증번호",
  });
  const named = itemOf("e3", { tagName: "TEXTAREA", value: "482911", attrs: { "aria-label": "인증번호" } });
  expect(named).toEqual({ ref: "e3", kind: "textarea", label: "인증번호", filled: true });
  const bare = itemOf("e4", { tagName: "INPUT", type: "text", value: "482911" });
  expect(bare.label).toBe("");
  expect(JSON.stringify([named, bare])).not.toContain("482911");
  expect(itemOf("e5", { tagName: "SELECT", value: "서울" })).toEqual({ ref: "e5", kind: "select", label: "서울" });
  expect(itemOf("e6", { tagName: "BUTTON", attrs: { innerText: "  확인\n" } })).toEqual({
    ref: "e6",
    kind: "button",
    label: "확인",
  });
});

test("codeField: 차 있는 칸은 건너뛰고 빈 칸을 고르며, 모두 차 있으면 넣을 칸을 주지 않는다", () => {
  const items = [
    { ref: "e1", kind: "input:search", label: "인증번호 검색", filled: true },
    { ref: "e2", kind: "input:text", label: "인증번호 1자리", filled: true },
    { ref: "e4", kind: "input:tel", label: "인증번호 받을 전화번호" },
    { ref: "e3", kind: "input:text", label: "인증번호 6자리" },
  ];
  expect(codeField({ items })).toEqual({ ref: "e3" });
  expect(codeField({ items: [{ ...items[3]!, filled: true }, { ...items[1]! }] })).toEqual({ allFilled: true });
  expect(codeField({ items: [items[0]!] })).toEqual({});
});

const page = (items: WebPage["items"]): WebPage => ({
  url: "https://nid.naver.com/verify",
  title: "인증번호 입력",
  login: false,
  captcha: false,
  items,
  text: "",
});

test("code op: 모든 인증번호 칸이 차 있으면 승인도 걸지 않고 '칸에 이미 글이 있어요'로 멈춘다", async () => {
  const filled = page([{ ref: "e1", kind: "input:text", label: "인증번호", filled: true }]);
  const held: unknown[] = [];
  const sent: unknown[] = [];
  const ctx = {
    browser: async (c: unknown) => (sent.push(c), { ok: true }),
    tab: 7,
    hold: async (t: unknown) => void held.push(t),
    stopped: () => false,
    codeSince: 1,
    page: filled,
  };
  const r = await doWeb({ do: "web", op: "code", from: "네이버" }, ctx);
  expect(r.ok).toBe(false);
  expect(r.result).toContain("칸에 이미 글이 있어요");
  expect(held).toHaveLength(0);
  expect(sent).toHaveLength(0);
});

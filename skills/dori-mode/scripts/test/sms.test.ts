import { expect, test } from "bun:test";

import type { BrowserCmd, BrowserResult } from "../src/browser-bridge.ts";
import { codeField, fillCode, noSmsText } from "../src/mac-login.ts";
import { doWeb, type WebPage, webView } from "../src/mac-web.ts";
import { parseSince, type SmsHit, smsFetch, smsFetchOf, waitSms } from "../src/sms.ts";

const hit = (o: Partial<SmsHit> = {}): SmsHit => ({
  t: Date.parse("2026-12-06T10:00:00Z"),
  from: "1588-1234",
  text: "[Web발신] 인증번호 [482911] 입니다",
  code: "482911",
  ...o,
});

test("--since: 밀리초, ISO 시각, 분 수, -5m 를 받고 엉뚱한 글자는 거절한다", () => {
  const now = Date.parse("2026-12-06T10:00:00Z");
  expect(parseSince("1796595600000", now)).toBe(1796595600000);
  expect(parseSince("2026-12-06T09:30:00Z", now)).toBe(Date.parse("2026-12-06T09:30:00Z"));
  expect(parseSince("-5m", now)).toBe(now - 5 * 60_000);
  expect(parseSince("-1h", now)).toBe(now - 3_600_000);
  expect(parseSince("3", now)).toBe(now - 3 * 60_000);
  expect(parseSince(undefined, now)).toBe(now - 10 * 60_000);
  expect(parseSince("1796595600", now)).toBe(1796595600000);
  expect(() => parseSince("어제 쯤", now)).toThrow();
});

test("waitSms: 문자는 물을 때마다 다시 묻고, 없으면 waitMs 만큼만 기다린다", async () => {
  const waits: number[] = [];
  let n = 0;
  const found = await waitSms(
    async () => (++n === 3 ? hit() : null),
    { since: 1 },
    { waitMs: 10_000, tickMs: 3_000, sleep: async (ms) => void waits.push(ms) },
  );
  expect(found?.code).toBe("482911");
  expect(waits).toEqual([3_000, 3_000]);
  const none = await waitSms(async () => null, { since: 1 }, { waitMs: 0, sleep: async () => undefined });
  expect(none).toBeNull();
  const bounded = await waitSms(
    async () => null,
    { since: 1 },
    { waitMs: 4_000, tickMs: 3_000, sleep: async (ms) => void waits.push(ms) },
  );
  expect(bounded).toBeNull();
  expect(waits.at(-2)).toBe(3_000);
  expect(waits.at(-1)).toBe(1_000);
});

test("smsFetch: 허브 열쇠를 머리말로 보내고 since·from 을 그대로 넘긴다; 열쇠가 없으면 묻지 않는다", async () => {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string, init: RequestInit) => {
    asked.push(`${u} ${JSON.stringify(init.headers)}`);
    return new Response(JSON.stringify({ sms: hit({ code: null }) }), { status: 200 });
  }) as typeof fetch;
  try {
    const got = await smsFetch(async () => ({ key: "hub-secret", api: "https://door.example/api" }))({
      since: 1_795_964_800_000,
      from: "테스트",
    });
    expect(got?.code).toBeNull();
    expect(asked[0]).toContain("/api/hub/sms?since=1795964800000&from=");
    expect(asked[0]).toContain('"x-hub":"hub-secret"');
    const lookups: string[][] = [];
    const saved = process.env["DORITALK_HUB_KEY"];
    delete process.env["DORITALK_HUB_KEY"];
    try {
      const none = smsFetchOf(async (argv) => void lookups.push(argv));
      await expect(none({ since: 1 })).rejects.toThrow("허브 열쇠가 없어요");
      const once = smsFetchOf(async (argv) => (lookups.push(argv), "k"));
      await once({ since: 1 });
      await once({ since: 2 });
      expect(lookups).toHaveLength(2);
    } finally {
      if (saved !== undefined) process.env["DORITALK_HUB_KEY"] = saved;
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("인증번호 칸: 이름이 인증·verification 류이고 글자 칸인 것만 고른다(암호·검색은 아니다)", () => {
  const items = [
    { ref: "e1", kind: "input:search", label: "인증번호 검색" },
    { ref: "e2", kind: "input:text", label: "비밀번호" },
    { ref: "e4", kind: "input:tel", label: "인증번호 받을 전화번호" },
    { ref: "e5", kind: "input:text", label: "인증 메일 주소" },
    { ref: "e3", kind: "input:text", label: "인증번호 6자리" },
  ];
  expect(codeField({ items })).toBe("e3");
  expect(codeField({ items: [items[0]!, items[1]!] })).toBeUndefined();
});

const codePage: WebPage = {
  url: "https://nid.naver.com/verify",
  title: "인증번호 입력",
  login: false,
  captcha: false,
  items: [
    { ref: "e1", kind: "input:text", label: "인증번호" },
    { ref: "e2", kind: "button", label: "확인" },
  ],
  text: "문자로 받은 인증번호 6자리를 넣어 주세요",
};

const web = (answer: (c: BrowserCmd) => BrowserResult = () => ({ ok: true })) => {
  const sent: BrowserCmd[] = [];
  const browser = async (c: BrowserCmd) => {
    sent.push(c);
    return answer(c);
  };
  return { sent, browser };
};

test("code op: 페이지의 인증번호 칸을 찾아 문자 속 번호를 넣는다(모델에게 칸이 있다고 알린다)", async () => {
  const w = web();
  const typed: string[] = [];
  const r = await doWeb(
    { do: "web", op: "code" },
    {
      browser: w.browser,
      tab: 7,
      page: codePage,
      hold: async () => undefined,
      stopped: () => false,
      code: async (tabId, ref, label) => {
        typed.push(`${tabId}:${ref}:${label}`);
        return { ok: true, result: "넣었음" };
      },
    },
  );
  expect(r).toEqual({ ok: true, result: "넣었음" });
  expect(typed).toEqual(["7:e1:인증번호"]);
  expect(webView(codePage)).toContain("verification-code field");
});

test("code op: 칸이 없거나 도구가 없으면 못 한다; 문자를 못 받으면 도리방에 물어보고 일을 멈춘다", async () => {
  const w = web();
  const base = { browser: w.browser, tab: 7, hold: async () => undefined, stopped: () => false };
  const noField = await doWeb({ do: "web", op: "code" }, { ...base, page: { ...codePage, items: [] } });
  expect(noField.result).toContain("인증번호 칸이 없어요");
  const noTool = await doWeb({ do: "web", op: "code" }, { ...base, page: codePage });
  expect(noTool.ok).toBe(false);
  const asked: string[] = [];
  const none = await doWeb(
    { do: "web", op: "code" },
    {
      ...base,
      page: codePage,
      code: (tabId, ref, label) =>
        fillCode(
          tabId,
          ref,
          label,
          {
            browser: w.browser,
            since: 1,
            latest: async () => null,
            ask: async (t) => void asked.push(t),
          },
          { waitMs: 0 },
        ),
    },
  );
  expect(none.ok).toBe(false);
  expect(none.end?.held).toBe(false);
  expect(none.end?.text).toContain("지브가 넣어야");
  expect(asked).toEqual([noSmsText("인증번호", 0)]);
  expect(w.sent).toHaveLength(0);
});

test("fillCode: 이 일을 시작한 때(since)로 문자를 묻고, 번호를 칸에 넣는다", async () => {
  const w = web();
  const asked: string[] = [];
  const ranges: { since: number; from?: string }[] = [];
  const ok = await fillCode(7, "e1", "인증번호", {
    browser: w.browser,
    since: 1_000,
    latest: async (r) => {
      ranges.push(r);
      return r.since === 1_000 ? hit() : null;
    },
    ask: async (t) => void asked.push(t),
  });
  expect(ok.ok).toBe(true);
  expect(ok.result).toContain("인증번호");
  expect(ok.result).not.toContain("482911");
  expect(w.sent).toEqual([{ op: "type", args: { tabId: 7, ref: "e1", text: "482911" } }]);
  expect(asked).toHaveLength(0);
  expect(ranges[0]?.since).toBe(1_000);
});

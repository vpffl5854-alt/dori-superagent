import { expect, test } from "bun:test";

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
      const once = smsFetchOf(async (argv) => {
        lookups.push(argv);
        return "k";
      });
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

test("smsFetch: 평문 http 대문은 localhost 만 허용하고, 아니면 열쇠를 보내지 않는다", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const remote = smsFetch(async () => ({ key: "hub-secret", api: "http://door.example/api" }));
    await expect(remote({ since: 1 })).rejects.toThrow("https");
    const local = smsFetch(async () => ({ key: "hub-secret", api: "http://127.0.0.1:8787/api" }));
    await local({ since: 1 });
    expect(calls).toBe(1);
  } finally {
    globalThis.fetch = real;
  }
});

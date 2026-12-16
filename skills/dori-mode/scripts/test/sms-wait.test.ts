import { expect, test } from "bun:test";

import { smsLatest } from "../src/cli-sms.ts";
import { type SmsHit, waitMinutes, waitSms } from "../src/sms.ts";

const hit = (o: Partial<SmsHit> = {}): SmsHit => ({
  t: Date.parse("2026-12-06T10:00:00Z"),
  from: "1588-1234",
  text: "[Web발신] 인증번호 [482911] 입니다",
  code: "482911",
  ...o,
});

test("--wait-min: 숫자가 아니거나 음수면 거절하고, 큰 값은 10분으로 자른다(NaN 으로 쉬지 않고 묻는 일이 없다)", () => {
  expect(waitMinutes(undefined)).toBe(1);
  expect(waitMinutes("2")).toBe(2);
  expect(waitMinutes("0")).toBe(0);
  expect(waitMinutes("99999")).toBe(10);
  for (const bad of ["abc", "-1", "", "Infinity", "1e999"]) expect(() => waitMinutes(bad)).toThrow("--wait-min");
});

test("waitSms: 잠깐 실패는 예산 안에서 다시 묻고, 열쇠·권한 실패는 바로 알린다; 끝없는 waitMs 는 0 이다", async () => {
  let n = 0;
  const flaky = await waitSms(
    async () => {
      if (++n === 1) throw new Error("대문 503: busy");
      return hit();
    },
    { since: 1 },
    { waitMs: 6_000, tickMs: 3_000, sleep: async () => undefined },
  );
  expect(flaky?.code).toBe("482911");
  let asks = 0;
  const denied = waitSms(
    async () => {
      asks++;
      throw new Error("대문 401: 허브 열쇠가 틀렸어요");
    },
    { since: 1 },
    { waitMs: 60_000, sleep: async () => undefined },
  );
  await expect(denied).rejects.toThrow("401");
  expect(asks).toBe(1);
  let polls = 0;
  const nan = await waitSms(
    async () => {
      polls++;
      return null;
    },
    { since: 1 },
    { waitMs: Number.NaN, sleep: async () => undefined },
  );
  expect(nan).toBeNull();
  expect(polls).toBe(1);
});

test("dori sms latest: --wait/--wait-min 을 분으로 바꾸고, 번호 없는 문자·없음은 SMS_NONE 종료코드 1", async () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void sleeps.push(ms);
  const ok = await smsLatest({ wait: false }, async () => hit());
  expect(ok.exit).toBe(0);
  expect(JSON.parse(ok.out).code).toBe("482911");
  const noCode = await smsLatest({ wait: false }, async () => hit({ code: null }));
  expect(noCode).toEqual({ exit: 1, out: "SMS_NONE" });
  const waited = await smsLatest({ wait: true, waitMin: "0.1" }, async () => null, { sleep });
  expect(waited.exit).toBe(1);
  expect(sleeps.reduce((a, b) => a + b, 0)).toBe(6_000);
  const ranges: { since: number; from?: string }[] = [];
  await smsLatest(
    { wait: false, since: "-5m", from: "1588" },
    async (r) => {
      ranges.push(r);
      return null;
    },
    { now: 600_000 },
  );
  expect(ranges).toEqual([{ since: 300_000, from: "1588" }]);
  await expect(smsLatest({ wait: true, waitMin: "abc" }, async () => null)).rejects.toThrow("--wait-min");
  await expect(smsLatest({ wait: false, since: "어제" }, async () => null)).rejects.toThrow("--since");
});

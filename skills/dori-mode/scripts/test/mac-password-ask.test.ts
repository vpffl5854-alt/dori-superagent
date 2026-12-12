import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";

import type { DoriConfig } from "../src/config.ts";
import { stopPath } from "../src/mac-jobs.ts";
import { askPassword, type Clock } from "../src/mac-password-ask.ts";
import { keepSealed, publicKey } from "../src/mac-password.ts";
import { cfg, seal } from "./mac-password.test.ts";

/** A fake clock: `sleep` moves `now` at once, so no test waits the real 2 s polls. */
const fakeClock = (): Clock => {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
};

/** A 도리방 stand-in: when the 🔐 button goes out, the page answers with what `answer` builds from its id and nonce. */
const pageAnswers =
  (c: DoriConfig, pub: string, said: string[], answer: (id: string, n: string) => unknown) =>
  async (text: string, markup?: unknown) => {
    said.push(text);
    const url = (markup as { keyboard?: { web_app: { url: string } }[][] })?.keyboard?.[0]?.[0]?.web_app.url;
    if (!url) return;
    const q = new URLSearchParams(url.split("#")[1]);
    const id = q.get("id") ?? "";
    keepSealed(c, { id, c: await seal(pub, answer(id, q.get("n") ?? "")) });
  };

test("a bare 🔐 ask returns the password sealed for this very request, and the chat never shows it", async () => {
  const c = cfg();
  const said: string[] = [];
  const say = pageAnswers(c, await publicKey(c), said, (id, n) => ({ id, n, pw: "fake1234" }));
  expect(await askPassword(c, "맥 종료에 맥 암호가 필요해요", say, 4_000, fakeClock())).toBe("fake1234");
  expect(said[0]).toContain("맥 종료");
  expect(said.join("\n")).not.toContain("fake1234");
});

test("a bare 🔐 ask refuses a password sealed for another request and gives up in time", async () => {
  const c = cfg();
  const say = pageAnswers(c, await publicKey(c), [], (id) => ({ id, n: "other", pw: "nope" }));
  expect(await askPassword(c, "x", say, 1_900, fakeClock())).toBeUndefined();
});

test("the power 🔐 wait has its own setting: the sheet's passwordWaitMs does not shorten it", async () => {
  const said: string[] = [];
  const c = { ...cfg(), mac: { passwordWaitMs: 1, powerPasswordWaitMs: 2_100 } } as DoriConfig;
  let t = 0;
  const clock = {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
  expect(await askPassword(c, "맥 종료", async (x) => void said.push(x), undefined, clock)).toBeUndefined();
  expect(t).toBe(4_000); // 2 full 2 s polls, not the sheet's 1 ms
  expect(said.at(-1)).toBe("암호가 안 와서 그만뒀어요");
});

test("with only the sheet's passwordWaitMs set, the power 🔐 waits its own 3 minutes (fake clock)", async () => {
  const said: string[] = [];
  const c = { ...cfg(), mac: { passwordWaitMs: 1 } } as DoriConfig;
  expect(await askPassword(c, "맥 종료", async (x) => void said.push(x), undefined, fakeClock())).toBeUndefined();
  expect(said[0]).toContain("(3분 기다려요)");
  expect(said.at(-1)).toBe("암호가 안 와서 그만뒀어요");
});

test("a 멈춰 during the power 🔐 says so", async () => {
  const said: string[] = [];
  const c = cfg();
  writeFileSync(stopPath(c), "멈춰");
  expect(await askPassword(c, "맥 종료", async (x) => void said.push(x), undefined, fakeClock())).toBeUndefined();
  expect(said.at(-1)).toBe("멈춰서 그만뒀어요");
});

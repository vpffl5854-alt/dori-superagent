import { expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DoriConfig, defaultConfig } from "../src/config.ts";
import { stopPath } from "../src/mac-jobs.ts";
import { askPassword } from "../src/mac-password-ask.ts";
import { helperPath, keepSealed, openSealed, pageUrl, parseSealed, publicKey, sheetAsks } from "../src/mac-password.ts";

const cfg = (): DoriConfig => {
  const d = mkdtempSync(join(tmpdir(), "mac-pw-"));
  return { ...defaultConfig(d), stateDir: join(d, "state") };
};
/** What the 🔐 page does in Telegram: seal {id, n, pw} with the Mac's public key. */
const seal = async (pub: string, body: unknown): Promise<string> => {
  const k = await crypto.subtle.importKey(
    "spki",
    Buffer.from(pub, "base64url"),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  return Buffer.from(
    await crypto.subtle.encrypt({ name: "RSA-OAEP" }, k, new TextEncoder().encode(JSON.stringify(body))),
  ).toString("base64");
};

test("the page seals with the Mac's public key and only this Mac opens it; the key file is the owner's alone", async () => {
  const c = cfg();
  const pub = await publicKey(c);
  expect(await publicKey(c)).toBe(pub);
  expect(statSync(join(c.stateDir, "..", "secrets", "mac-password.key")).mode & 0o777).toBe(0o600);
  const body = { id: "abc123", n: "nonce", pw: "fake1234" };
  expect(await openSealed(c, await seal(pub, body))).toEqual(body);
  await expect(openSealed(cfg(), await seal(pub, body))).rejects.toThrow();
});

test("what comes back through Telegram is a request id and sealed text, nothing else", () => {
  expect(parseSealed('{"id":"mmx6abc","c":"QUJD"}')).toEqual({ id: "mmx6abc", c: "QUJD" });
  expect(parseSealed('{"id":"../../x","c":"QUJD"}')).toBeUndefined();
  expect(parseSealed("fake1234")).toBeUndefined();
  expect(parseSealed(undefined)).toBeUndefined();
  expect(pageUrl("https://p/pw", "id1", "n1", "K")).toBe("https://p/pw#id=id1&n=n1&k=K");
});

test("the helper types only into the sheet's password field, with the keys posted to that process", async () => {
  const src = await Bun.file(join(import.meta.dir, "..", "helpers", "mac-pw-type.swift")).text();
  expect(src).toContain("kAXSecureTextFieldSubrole");
  expect(src).toContain("postToPid(pid)");
  // Only one key ever goes out at the HID level: Return, for an app's own sheet, after the focus check.
  expect(src.match(/\.post\(tap/g)?.length).toBe(1);
  expect(src).toMatch(/virtualKey: 36, keyDown: down\)\?\.post\(tap/);
  expect(src).toContain("focus-moved");
  expect(src).toContain('"--cancel"');
  expect(src).toContain("send(53, nil)");
  const ts = await Bun.file(join(import.meta.dir, "..", "src", "mac-password.ts")).text();
  expect(ts).toContain("passwordWaitMs ?? 60_000");
  expect(ts).toContain('["--cancel", ...target]');
  expect(helperPath(cfg())).toEndWith("/bin/mac-pw-type");
});

test("도리방 is told what the sheet asks", () => {
  const snap =
    '- window "무제" [ref=e1]\n  - statictext [ref=e3]: "‘시스템 설정’이(가) 변경하려고 합니다."\n  - statictext [ref=e5]: "허용하려면 암호를 입력하십시오."\n  - textfield [ref=e6]: "집"';
  expect(sheetAsks(snap)).toBe("‘시스템 설정’이(가) 변경하려고 합니다. 허용하려면 암호를 입력하십시오.");
});

test("a password sheet inside an app's own window is seen, and the helper types only into that sheet", async () => {
  const { sheetPassword } = await import("../src/mac.ts");
  const safari =
    '- window "개발자" [ref=e1]\n    - button "암호" [ref=e24] (disabled)\n  - sheet [ref=e39]\n      - statictext [ref=e43]: "허용하려면 ‘집’ 사용자의 암호를 입력하십시오."\n      - textfield "암호" [ref=e44] (focused)\n      - button "확인" [ref=e45]';
  expect(sheetPassword(safari)).toBe("허용하려면 ‘집’ 사용자의 암호를 입력하십시오.");
  expect(sheetPassword('- window "개발자" [ref=e1]\n    - button "암호" [ref=e24]')).toBeUndefined();
  expect(
    sheetPassword('- sheet [ref=e2]\n  - statictext [ref=e3]: "저장할까요?"\n  - button "저장" [ref=e4]'),
  ).toBeUndefined();
  const src = await Bun.file(join(import.meta.dir, "..", "helpers", "mac-pw-type.swift")).text();
  expect(src).toContain('"--app"');
  expect(src).toContain("kAXSheetRole");
  expect(src).toContain("not-in-sheet");
});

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
  expect(await askPassword(c, "맥 종료에 맥 암호가 필요해요", say, 4_000)).toBe("fake1234");
  expect(said[0]).toContain("맥 종료");
  expect(said.join("\n")).not.toContain("fake1234");
});

test("a bare 🔐 ask refuses a password sealed for another request and gives up in time", async () => {
  const c = cfg();
  const say = pageAnswers(c, await publicKey(c), [], (id) => ({ id, n: "other", pw: "nope" }));
  expect(await askPassword(c, "x", say, 1_900)).toBeUndefined();
});

test("the power 🔐 wait has its own setting: the sheet's passwordWaitMs does not shorten it", async () => {
  const said: string[] = [];
  const c = { ...cfg(), mac: { passwordWaitMs: 1, powerPasswordWaitMs: 2_100 } } as DoriConfig;
  const t0 = Date.now();
  expect(await askPassword(c, "맥 종료", async (t) => void said.push(t))).toBeUndefined();
  expect(Date.now() - t0).toBeGreaterThanOrEqual(2_000); // waited its own 2.1 s, not the sheet's 1 ms
  expect(said.at(-1)).toBe("암호가 안 와서 그만뒀어요");
});

test("with only the sheet's passwordWaitMs set, the power 🔐 waits its own 3 minutes (fake clock)", async () => {
  const said: string[] = [];
  const c = { ...cfg(), mac: { passwordWaitMs: 1 } } as DoriConfig;
  let t = 0;
  let sleeps = 0;
  const clock = {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      sleeps++;
    },
  };
  expect(await askPassword(c, "맥 종료", async (x) => void said.push(x), undefined, clock)).toBeUndefined();
  expect(said[0]).toContain("(3분 기다려요)");
  expect(sleeps).toBe(90); // 180 s of 2 s polls, not the sheet's 1 ms
  expect(said.at(-1)).toBe("암호가 안 와서 그만뒀어요");
});

test("a 멈춰 during the power 🔐 says so", async () => {
  const said: string[] = [];
  const c = cfg();
  writeFileSync(stopPath(c), "멈춰");
  expect(await askPassword(c, "맥 종료", async (x) => void said.push(x))).toBeUndefined();
  expect(said.at(-1)).toBe("멈춰서 그만뒀어요");
});

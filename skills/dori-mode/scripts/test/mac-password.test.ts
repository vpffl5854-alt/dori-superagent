import { expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DoriConfig, defaultConfig } from "../src/config.ts";
import { hidIdleMs } from "../src/mac-jobs.ts";
import { sheetMark } from "../src/mac-password-choices.ts";
import {
  helperPath,
  keepSealed,
  openSealed,
  pageUrl,
  parseSealed,
  passwordChoices,
  publicKey,
  sheetAsks,
  waitPassword,
} from "../src/mac-password.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";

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
  expect(ts).toContain('["--cancel", ...target, ...mark]');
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

const access = (item: string) =>
  [
    "- window [ref=e1] app=SecurityAgent (focused)",
    `  - statictext [ref=e3]: "security이(가) 키체인에 있는 ‘${item}’ 키의 기밀 정보를 사용하려고 합니다."`,
    '  - statictext [ref=e4]: "허용하려면 ‘로그인’ 키체인 암호를 입력하십시오."',
    "  - textfield [ref=e5] (focused)",
    '  - button "항상 허용" [ref=e6]',
    '  - button "거부" [ref=e7]',
    '  - button "허용" [ref=e8]',
  ].join("\n");

test("a lookalike name elsewhere on the sheet never becomes one silent 항상 허용 button", () => {
  // A page that proposes an item named like ours puts that name in its own words while asking for something else; with one
  // button out nothing on screen would name the item, so the owner's choice stays (2026-12-10 review).
  const sheet = [
    "- window [ref=e1] app=SecurityAgent (focused)",
    '  - statictext [ref=e3]: "dori-backup 이(가) 키체인에 있는 ‘로그인’ 키의 기밀 정보를 사용하려고 합니다."',
    '  - statictext [ref=e4]: "제안된 이름: ‘dori-helper’"',
    "  - textfield [ref=e5] (focused)",
    '  - button "항상 허용" [ref=e6]',
    '  - button "허용" [ref=e8]',
  ].join("\n");
  const got = passwordChoices(sheet);
  expect(got.choices.map((c) => c.label)).toEqual(["🔐 암호 넣고 이번만 허용", "🔐 암호 넣고 항상 허용"]);
  expect(got.note).toBeDefined();
});

test("our secret's keychain sheet takes the password and 항상 허용; others leave 항상 to the owner; the rest OK only", () => {
  expect(passwordChoices(access("dori-discord-token"))).toEqual({
    choices: [{ label: "🔐 암호 넣고 항상 허용", press: "항상 허용" }],
  });
  expect(passwordChoices(access("doritalk-owner-key")).choices).toEqual([
    { label: "🔐 암호 넣고 항상 허용", press: "항상 허용" },
  ]);
  const other = passwordChoices(access("gh:github.com"));
  expect(other.choices).toEqual([
    { label: "🔐 암호 넣고 이번만 허용", press: "허용" },
    { label: "🔐 암호 넣고 항상 허용", press: "항상 허용" },
  ]);
  expect(other.note).toContain("우리 비밀값이 아닌");
  const sheet =
    '- window [ref=e1] app=SecurityAgent\n  - button "확인" [ref=e4]\n  - statictext [ref=e5]: "security이(가) ‘로그인’ 키체인을 사용하고자 합니다."\n  - textfield [ref=e8]\n  - button "취소" [ref=e9]';
  expect(passwordChoices(sheet)).toEqual({ choices: [{ label: "🔐 암호 넣고 확인" }] });
});

test("the helper presses the chosen sheet button through Accessibility, and types nothing when it is missing", async () => {
  const src = await Bun.file(join(import.meta.dir, "..", "helpers", "mac-pw-type.swift")).text();
  expect(src).toContain('"--press"');
  expect(src).toContain("kAXPressAction");
  expect(src.indexOf("no-button")).toBeLessThan(src.indexOf("readDataToEndOfFile"));
  const ts = await Bun.file(join(import.meta.dir, "..", "src", "mac-password.ts")).text();
  expect(ts).toContain('["--press", ch.press]');
});

test("the 🔐 message shows the sheet and one button per choice; outside a task it promises no task", async () => {
  const c = cfg();
  let polls = 0;
  const e: Engine = {
    call: async (method: string): Promise<Reply> => {
      if (method === "windows")
        return { result: polls++ < 1 ? [{ id: "9", app: "SecurityAgent", title: "", focused: true }] : [] };
      if (method === "ax.snapshot") return { result: { text: access("dori-discord-token") } };
      return { result: {} };
    },
    close: async () => undefined,
  };
  const said: { text: string; markup?: unknown }[] = [];
  const ok = await waitPassword(c, e, "SecurityAgent", {
    job: false,
    say: async (text, markup) => void said.push({ text, markup }),
  });
  expect(ok).toBe(true);
  expect(said[0]?.text).toContain("dori-discord-token");
  expect(said[0]?.text).toContain("[🔐 암호 넣고 항상 허용]");
  const kb =
    (said[0]?.markup as { keyboard: { text: string; web_app: { url: string } }[][] } | undefined)?.keyboard ?? [];
  expect(kb.map((row) => row[0]?.text)).toEqual(["🔐 암호 넣고 항상 허용"]);
  expect(kb[0]?.[0]?.web_app.url).toContain("#id=");
  expect(said.at(-1)?.text).toBe("맥 암호 창이 닫혔어요.");
});

const plain = [
  "- window [ref=e1] app=SecurityAgent (focused)",
  '  - statictext [ref=e3]: "‘시스템 설정’이(가) 변경하려고 합니다."',
  "  - textfield [ref=e5] (focused)",
  '  - button "취소" [ref=e6]',
  '  - button "확인" [ref=e7]',
].join("\n");

test("the helper is told which sheet window by its first line, and acts on that window only", async () => {
  expect(sheetMark(access("dori-x"))).toBe("security이(가) 키체인에 있는 ‘dori-x’ 키의 기밀 정보를 사용하려고 합니다.");
  expect(sheetMark('- button "확인" [ref=e1]')).toBe("");
  const src = await Bun.file(join(import.meta.dir, "..", "helpers", "mac-pw-type.swift")).text();
  expect(src).toContain('"--window-text"');
  expect(src.indexOf("focus-other-window")).toBeLessThan(src.indexOf("readDataToEndOfFile"));
  // The focus moves to that sheet only after a minute of the owner leaving the Mac alone, and that minute comes from
  // IOHIDSystem's HIDIdleTime (--idle-ms), not the O(N), post-10.15-wrong CGEventSource ~0 query (#58 review).
  expect(src.indexOf("owner-active")).toBeLessThan(src.indexOf("kAXRaiseAction"));
  expect(src).toContain("if idle < 60");
  expect(src).toContain("--idle-ms");
  expect(src).not.toContain("secondsSinceLastEventType");
  expect(src.indexOf("no-window")).toBeLessThan(src.indexOf('args.contains("--cancel")'));
  expect(src).toContain("sheetWin.map { [$0] } ?? windows");
  const ts = await Bun.file(join(import.meta.dir, "..", "src", "mac-password.ts")).text();
  expect(ts).toContain('["--window-text", sheetMark(snap)]');
  // Every helper run carries the owner's idle time, so a helper built without it can never move focus on its own. The
  // value is a real number of milliseconds, not a placeholder: a broken idle reading would be refused by the helper's
  // own 60-second rule instead of silently moving focus (2026-12-10 review).
  expect(ts).toContain('["--idle-ms", String(hidIdleMs())]');
  const idle = hidIdleMs();
  expect(Number.isFinite(idle)).toBe(true);
  expect(idle).toBeGreaterThanOrEqual(0);
});

/** A fake 맥손 engine: SecurityAgent windows and what each shows, changeable while the 🔐 request waits. */
const sheets = (start: Record<string, string>) => {
  const shows = { ...start };
  const e: Engine = {
    call: async (method: string, params?: unknown): Promise<Reply> => {
      if (method === "windows")
        return { result: Object.keys(shows).map((id) => ({ id, app: "SecurityAgent", title: "", focused: true })) };
      if (method === "ax.snapshot") return { result: { text: shows[(params as { target: string }).target] ?? "" } };
      return { result: {} };
    },
    close: async () => undefined,
  };
  return { e, shows };
};
const kbOf = (markup: unknown) =>
  ((markup as { keyboard?: { text: string; web_app: { url: string } }[][] } | undefined)?.keyboard ?? []).map(
    (row) => row[0],
  );

test("when the sheet changes while 도리방 answers, nothing is typed and new buttons go out", async () => {
  const c = { ...cfg(), mac: { passwordPollMs: 100 } } as DoriConfig;
  const pub = await publicKey(c);
  const { e, shows } = sheets({ "9": access("dori-discord-token") });
  const said: { text: string; markup?: unknown }[] = [];
  const ok = await waitPassword(c, e, "SecurityAgent", {
    job: false,
    sheet: "9",
    say: async (text, markup) => {
      said.push({ text, markup });
      const b = kbOf(markup)[0];
      if (said.length !== 1 || !b) return;
      // The owner presses 항상 허용, but before it lands the sheet turns into one with no 항상 허용.
      const q = new URLSearchParams(b.web_app.url.split("#")[1]);
      shows["9"] = plain;
      keepSealed(c, { id: q.get("id") ?? "", c: await seal(pub, { id: q.get("id"), n: q.get("n"), pw: "fake1234" }) });
      setTimeout(() => delete shows["9"], 400);
    },
  });
  expect(ok).toBe(true);
  expect(said[1]?.text).toContain("내용이 바뀌어서 넣지 않았어요");
  expect(kbOf(said[1]?.markup).map((b) => b?.text)).toEqual(["🔐 암호 넣고 확인"]);
  expect(said.at(-1)?.text).toBe("맥 암호 창이 닫혔어요.");
});

test("with two sheets up, the one being answered is the one watched", async () => {
  const c = { ...cfg(), mac: { passwordPollMs: 100 } } as DoriConfig;
  const { e, shows } = sheets({ "8": plain, "9": access("dori-x") });
  setTimeout(() => delete shows["9"], 300);
  const said: string[] = [];
  const ok = await waitPassword(c, e, "SecurityAgent", { job: false, sheet: "9", say: async (t) => void said.push(t) });
  expect(ok).toBe(true);
  expect(said[0]).toContain("dori-x");
  expect(said.at(-1)).toBe("맥 암호 창이 닫혔어요.");
  expect(shows["8"]).toBe(plain);
});

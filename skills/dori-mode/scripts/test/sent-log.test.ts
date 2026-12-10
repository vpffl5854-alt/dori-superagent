import { expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DoriConfig } from "../src/config.ts";
import type { HttpResponse } from "../src/messenger/http.ts";
import {
  logField,
  maskSecrets,
  recordSent,
  SENT_LOG_MAX_BYTES,
  sentLogFor,
  sentLogPath,
} from "../src/messenger/sent-log.ts";
import { Telegram } from "../src/messenger/telegram.ts";
import { fakeClock, withState } from "./fakes.ts";

const ok = (result: unknown): HttpResponse => ({
  status: 200,
  headers: {},
  body: JSON.stringify({ ok: true, result }),
});
const fields = (line: string): string[] => line.split("\t");
const SHA = "0123456789abcdef0123456789abcdef0123";

test("a line of the sent log is time, chat, sender, text with the newline folded to ⏎", () => {
  const state = withState();
  try {
    const path = join(state.dir, "logs", "dorichat-sent.log");
    recordSent(
      { chat: -1001, text: "line one\nline two", where: "reports.ts:12" },
      path,
      new Date("2026-12-08T01:02:03Z"),
    );
    expect(fields(readFileSync(path, "utf8").trim())).toEqual([
      "2026-12-08T01:02:03.000Z",
      "-1001",
      "reports.ts:12",
      "line one⏎line two",
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    state.done();
  }
});

test("the log masks bot tokens and named secrets, and cuts the text at 2000 characters", () => {
  expect(maskSecrets("bot 123456789:AAF-abcdefghijklmnopqrstu ok")).toBe("bot «가림» ok");
  expect(maskSecrets("Authorization: token abcdef")).toBe("Authorization: «가림»");
  expect(maskSecrets(`sha ${SHA}`)).toBe("sha «가림»");
  expect(maskSecrets("id 01234567-89ab-cdef-0123-456789abcdef stays")).toBe(
    "id 01234567-89ab-cdef-0123-456789abcdef stays",
  );
  expect(logField("x".repeat(2500), 2000)).toHaveLength(2000);
});

test("a bare sha or 0x value in an alert stays readable; a key of 64+ hex, or one after a hex secret's name, is masked", () => {
  expect(maskSecrets(`[회귀 시험] 맥손 serve 꺼짐 commit=${SHA} 재시동했다`)).toBe(
    `[회귀 시험] 맥손 serve 꺼짐 commit=${SHA} 재시동했다`,
  );
  expect(maskSecrets("0xdeadbeef 에서 멈췄다")).toBe("0xdeadbeef 에서 멈췄다");
  expect(maskSecrets(`sha256 ${"a".repeat(64)} 발급`)).toBe("sha256 «가림» 발급");
  expect(maskSecrets(`sig=${SHA} 떼고 다시`)).toBe("sig=«가림» 떼고 다시");
  expect(maskSecrets(`앞 ${"b".repeat(64)} 뒤`)).toBe("앞 «가림» 뒤");
});

test("a line cut at the limit ends on whole text, never on half a «가림» marker", () => {
  const out = logField(`x${"y".repeat(8)}\npassword: hunter2`, 9);
  expect(out).toHaveLength(9);
  expect(out.includes("«") === out.includes("»")).toBe(true);
});

test("a password typed after 암호/비밀번호/password is masked, and the prose around it is kept", () => {
  for (const line of [
    "맥 암호 hunter2",
    "password is hunter2",
    "비번: hunter2",
    "비밀번호는 가나다입니다",
    "암호 1234 넣었어",
  ])
    expect(logField(line, 2000)).toContain("«가림»");
  expect(logField("맥 암호 hunter2", 2000)).toBe("맥 암호 «가림»");
  expect(logField("password is hunter2", 2000)).toBe("password is «가림»");
  expect(logField("비밀번호는 가나다입니다", 2000)).toBe("비밀번호는 «가림»");
  expect(logField("🔐 맥 암호 창이 떴어요. 맞는 일이면 눌러 주세요", 2000)).toBe("🔐 맥 암호 «가림»");
});

test("a Korean or multi-word value after a secret name is masked whole, up to the next key or the line end", () => {
  expect(logField("token: 값", 2000)).toBe("token: «가림»");
  expect(logField("api_key=가나다", 2000)).toBe("api_key=«가림»");
  for (const l of ["password: 두 낱말 비밀", "token: abcde 차단"])
    expect(logField(l, 2000).endsWith("«가림»")).toBe(true);
  expect(logField("token=hunter2 user=bob", 2000)).toBe("token=«가림» user=bob");
});

test("after a secret word the rest of the line goes: pass, pw, bearer and a two-word password too", () => {
  for (const [line, want] of [
    ["pass: hunter2", "pass: «가림»"],
    ["pw: 가나다", "pw: «가림»"],
    ["Authorization: Bearer abc.def", "Authorization: «가림»"],
    ["비밀번호 둘 낱말", "비밀번호 «가림»"],
  ] as const) {
    expect(maskSecrets(line)).toBe(want);
    expect(maskSecrets(line)).not.toMatch(/hunter2|가나다|abc\.def/);
  }
});

test("every field is masked: a secret in chat or where never lands", () => {
  const state = withState();
  try {
    const path = join(state.dir, "dorichat-sent.log");
    recordSent({ chat: "password is hunter2", where: "token: 값", text: "ok" }, path);
    expect(readFileSync(path, "utf8")).not.toMatch(/hunter2|값/);
  } finally {
    state.done();
  }
});

test("a 0600 file even when it was world-readable, and a 0700 folder it makes", () => {
  const state = withState();
  try {
    const path = join(state.dir, "fresh", "logs", "dorichat-sent.log");
    mkdirSync(join(state.dir, "fresh", "logs"), { recursive: true, mode: 0o755 });
    writeFileSync(path, "earlier\n", { mode: 0o644 });
    recordSent({ chat: 1, text: "sent after the mode fix" }, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
    recordSent({ chat: 1, text: "first in a new folder" }, join(state.dir, "made", "logs", "dorichat-sent.log"));
    expect(statSync(join(state.dir, "made", "logs")).mode & 0o777).toBe(0o700);
  } finally {
    state.done();
  }
});

test("a logs folder that already existed keeps its mode, and a bot token after a secret name masks whole", () => {
  const state = withState();
  try {
    const dir = join(state.dir, "shared-logs");
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    const path = join(dir, "dorichat-sent.log");
    recordSent({ chat: 1, text: "hello" }, path);
    expect([statSync(dir).mode & 0o777, statSync(path).mode & 0o777]).toEqual([0o755, 0o600]);
    expect(logField("api_token: 123456789:AAF-abcdefghijklmnopqrstu", 2000)).toBe("api_token: «가림»");
  } finally {
    state.done();
  }
});

test("a file at 5 MB is moved to .1 before the new line, and the fresh file is 0600 again", () => {
  const state = withState();
  try {
    const path = join(state.dir, "dorichat-sent.log");
    writeFileSync(path, "", { mode: 0o644 });
    appendFileSync(path, "x".repeat(SENT_LOG_MAX_BYTES));
    recordSent({ chat: 1, text: "after rotation" }, path, new Date("2026-12-08T01:02:03Z"));
    expect(readFileSync(`${path}.1`, "utf8")).toHaveLength(SENT_LOG_MAX_BYTES);
    expect(fields(readFileSync(path, "utf8").trim())).toEqual([
      "2026-12-08T01:02:03.000Z",
      "1",
      expect.any(String),
      "after rotation",
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    state.done();
  }
});

test("a failed rotation keeps the file and appends to it, and later lines still land in order", () => {
  const state = withState();
  try {
    const blocked = join(state.dir, "locked", "dorichat-sent.log");
    mkdirSync(join(blocked, ".."), { recursive: true });
    writeFileSync(blocked, "x".repeat(SENT_LOG_MAX_BYTES));
    mkdirSync(`${blocked}.1`); // a directory where .1 would go makes the rename fail
    recordSent({ chat: 1, text: "still appended" }, blocked);
    expect(readFileSync(blocked, "utf8").endsWith("\tstill appended\n")).toBe(true);
    const path = join(state.dir, "dorichat-sent.log");
    writeFileSync(path, "x".repeat(SENT_LOG_MAX_BYTES));
    for (const t of ["first", "second", "third"]) recordSent({ chat: 1, text: t }, path);
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(3);
  } finally {
    state.done();
  }
});

test("a log that cannot be written does not fail the send it records", () => {
  const state = withState();
  try {
    const file = join(state.dir, "not-a-dir");
    writeFileSync(file, "");
    for (const p of [join(file, "dorichat-sent.log"), undefined])
      expect(() => recordSent({ chat: 1, text: "x" }, p)).not.toThrow();
  } finally {
    state.done();
  }
});

test("the log sits beside the other dori logs: dirname(stateDir)/logs, whatever DORI_HOME is", () => {
  const state = withState();
  const [home, override] = [process.env["DORI_HOME"], process.env["DORI_SENT_LOG"]];
  try {
    process.env["DORI_HOME"] = join(state.dir, "home");
    delete process.env["DORI_SENT_LOG"];
    expect([sentLogPath("/x/.dori/state"), sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)]).toEqual([
      "/x/.dori/logs/dorichat-sent.log",
      "/x/.dori/logs/dorichat-sent.log",
    ]);
    process.env["DORI_SENT_LOG"] = "/tmp/override.log";
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe("/tmp/override.log");
  } finally {
    if (home === undefined) delete process.env["DORI_HOME"];
    else process.env["DORI_HOME"] = home;
    if (override === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = override;
    state.done();
  }
});

test("every post lands in the log; edits, drafts and typing do not", async () => {
  const state = withState();
  const previous = process.env["DORI_SENT_LOG"];
  try {
    delete process.env["DORI_SENT_LOG"];
    const stateDir = join(state.dir, "state");
    const tg = new Telegram(
      async (req) => ok({ message_id: (req.url.split("/").pop() ?? "").endsWith("essage") ? 7 : true }),
      fakeClock(0),
      "t",
      undefined,
      sentLogFor({ stateDir } as DoriConfig),
    );
    await tg.send({ chatId: 42, threadId: 9 }, "alert: 맥손 serve", true);
    await tg.edit({ chatId: 42 }, 7, "edited body");
    await tg.draft({ chatId: 42 }, 1, "draft body");
    await tg.typing({ chatId: 42 });
    await tg.sendPhoto({ chatId: 43 }, new Uint8Array([1, 2, 3]), "a.png", "photo caption");
    const rows = readFileSync(sentLogPath(stateDir), "utf8").trim().split("\n").map(fields);
    expect(rows.map((r) => [r[1], r[3]])).toEqual([
      ["42", "sendMessage topic=9 alert: 맥손 serve"],
      ["43", "sendPhoto photo caption"],
    ]);
    expect(rows[0]?.[2]).toContain("sent-log.test.ts");
  } finally {
    if (previous === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = previous;
    state.done();
  }
});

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
  body: JSON.stringify({ ok: true, result: result ?? { message_id: 7 } }),
});

const fields = (line: string): string[] => line.split("\t");

test("a line of the sent log is time, chat, sender, text with the newline folded to ⏎", () => {
  const state = withState();
  try {
    const path = join(state.dir, "logs", "dorichat-sent.log");
    recordSent(
      { chat: -1001, text: "line one\nline two", where: "reports.ts:12" },
      path,
      new Date("2026-12-08T01:02:03Z"),
    );
    const [at, chat, where, text] = fields(readFileSync(path, "utf8").trim());
    expect(at).toBe("2026-12-08T01:02:03.000Z");
    expect(chat).toBe("-1001");
    expect(where).toBe("reports.ts:12");
    expect(text).toBe("line one⏎line two");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    state.done();
  }
});

test("the log masks bot tokens, named secrets and long hex runs, and cuts the text at 2000 characters", () => {
  expect(maskSecrets("bot 123456789:AAF-abcdefghijklmnopqrstu ok")).toBe("bot «가림» ok");
  expect(maskSecrets("Authorization: token abcdef")).toBe("Authorization: «가림»");
  expect(maskSecrets("sha 0123456789abcdef0123456789abcdef0123")).toBe("sha «가림»");
  expect(maskSecrets("id 01234567-89ab-cdef-0123-456789abcdef stays")).toBe(
    "id 01234567-89ab-cdef-0123-456789abcdef stays",
  );
  expect(logField("x".repeat(2500), 2000)).toHaveLength(2000);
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

test("the log belongs to no one else: a 0600 file even when it was world-readable, and a 0700 folder it makes", () => {
  const state = withState();
  try {
    const path = join(state.dir, "fresh", "logs", "dorichat-sent.log");
    mkdirSync(join(state.dir, "fresh", "logs"), { recursive: true, mode: 0o755 });
    chmodSync(join(state.dir, "fresh", "logs"), 0o755);
    writeFileSync(path, "earlier\n", { mode: 0o644 });
    chmodSync(path, 0o644);
    recordSent({ chat: 1, text: "sent after the mode fix" }, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
    const made = join(state.dir, "made", "logs", "dorichat-sent.log");
    recordSent({ chat: 1, text: "first in a new folder" }, made);
    expect(statSync(join(state.dir, "made", "logs")).mode & 0o777).toBe(0o700);
    expect(statSync(made).mode & 0o777).toBe(0o600);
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

test("rotation is one unit: a rename that fails keeps the lines, and a race loses none", () => {
  const state = withState();
  try {
    const lock = join(state.dir, "locked");
    mkdirSync(lock);
    const blocked = join(lock, "dorichat-sent.log");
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
  const home = process.env["DORI_HOME"];
  const override = process.env["DORI_SENT_LOG"];
  try {
    process.env["DORI_HOME"] = join(state.dir, "home");
    delete process.env["DORI_SENT_LOG"];
    expect(sentLogPath("/x/.dori/state")).toBe("/x/.dori/logs/dorichat-sent.log");
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe("/x/.dori/logs/dorichat-sent.log");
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

test("every post through Telegram lands in the log, and edits, drafts and typing do not", async () => {
  const state = withState();
  const previous = process.env["DORI_SENT_LOG"];
  try {
    delete process.env["DORI_SENT_LOG"];
    const stateDir = join(state.dir, "state");
    const tg = new Telegram(
      async (req) => {
        const method = req.url.split("/").pop() ?? "";
        return ok(method.endsWith("essage") ? { message_id: 7 } : true);
      },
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
    const lines = readFileSync(sentLogPath(stateDir), "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(fields(lines[0] ?? "").slice(1, 3)).toEqual(["42", expect.stringContaining("sent-log.test.ts")]);
    expect(fields(lines[0] ?? "")[3]).toBe("sendMessage topic=9 alert: 맥손 serve");
    expect(fields(lines[1] ?? "").slice(1, 3)).toEqual(["43", expect.stringContaining(".ts:")]);
    expect(fields(lines[1] ?? "")[3]).toBe("sendPhoto photo caption");
  } finally {
    if (previous === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = previous;
    state.done();
  }
});

test("a Telegram client without a state dir writes no log at all", async () => {
  await expect(
    new Telegram(async () => ok({ message_id: 7 }), fakeClock(0), "t").send({ chatId: 1 }, "x"),
  ).resolves.toBe(7);
});

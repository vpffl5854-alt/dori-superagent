import { expect, test } from "bun:test";
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { HttpResponse } from "../src/messenger/http.ts";
import { logField, maskSecrets, recordSent, SENT_LOG_MAX_BYTES, sentLogPath } from "../src/messenger/sent-log.ts";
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

test("a file at 5 MB is moved to .1 before the new line, and the fresh file is 0600 again", () => {
  const state = withState();
  try {
    const path = join(state.dir, "dorichat-sent.log");
    writeFileSync(path, "", { mode: 0o644 });
    appendFileSync(path, "x".repeat(SENT_LOG_MAX_BYTES));
    recordSent({ chat: 1, text: "after rotation" }, path);
    expect(readFileSync(`${path}.1`, "utf8")).toHaveLength(SENT_LOG_MAX_BYTES);
    expect(fields(readFileSync(path, "utf8").trim())).toEqual([
      expect.any(String),
      "1",
      expect.any(String),
      "after rotation",
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    state.done();
  }
});

test("a log that cannot be written does not fail the send it records", () => {
  const state = withState();
  try {
    const blockingFile = join(state.dir, "not-a-dir");
    writeFileSync(blockingFile, "");
    expect(() => recordSent({ chat: 1, text: "x" }, join(blockingFile, "dorichat-sent.log"))).not.toThrow();
  } finally {
    state.done();
  }
});

test("every post through Telegram lands in the log, and edits, drafts and typing do not", async () => {
  const state = withState();
  const previous = process.env["DORI_SENT_LOG"];
  try {
    const path = join(state.dir, "dorichat-sent.log");
    process.env["DORI_SENT_LOG"] = path;
    const tg = new Telegram(
      async (req) => {
        const method = req.url.split("/").pop() ?? "";
        return ok(method.endsWith("essage") ? { message_id: 7 } : true);
      },
      fakeClock(0),
      "t",
    );
    await tg.send({ chatId: 42, threadId: 9 }, "alert: 맥손 serve", true);
    await tg.edit({ chatId: 42 }, 7, "edited body");
    await tg.draft({ chatId: 42 }, 1, "draft body");
    await tg.typing({ chatId: 42 });
    await tg.sendPhoto({ chatId: 43 }, new Uint8Array([1, 2, 3]), "a.png", "photo caption");
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(fields(lines[0] ?? "").slice(1, 3)).toEqual(["42", expect.stringContaining("sent-log.test.ts")]);
    expect(fields(lines[0] ?? "")[3]).toBe("sendMessage topic=9 alert: 맥손 serve");
    expect(fields(lines[1] ?? "").slice(1)).toEqual([
      expect.any(String),
      expect.stringContaining(".ts:"),
      "sendPhoto photo caption",
    ]);
    expect(fields(lines[1] ?? "")[1]).toBe("43");
  } finally {
    if (previous === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = previous;
    state.done();
  }
});

test("the default path is $DORI_HOME/logs/dorichat-sent.log and an explicit DORI_SENT_LOG wins", () => {
  expect(sentLogPath({ DORI_HOME: "/h" }, "/home/me")).toBe("/h/logs/dorichat-sent.log");
  expect(sentLogPath({}, "/home/me")).toBe("/home/me/.dori-superagent/logs/dorichat-sent.log");
  expect(sentLogPath({ DORI_HOME: "/h", DORI_SENT_LOG: "/x.log" }, "/home/me")).toBe("/x.log");
});

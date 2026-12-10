/** The send path into the sent log: what Telegram got is what the line records, and it names the frame that sent. */
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DoriConfig } from "../src/config.ts";
import type { HttpResponse } from "../src/messenger/http.ts";
import { recordSent, SENT_LOG_MAX_BYTES, sentLogFor, sentLogPath } from "../src/messenger/sent-log.ts";
import { Telegram } from "../src/messenger/telegram.ts";
import { fakeClock, withState } from "./fakes.ts";

const ok = (result: unknown): HttpResponse => ({
  status: 200,
  headers: {},
  body: JSON.stringify({ ok: true, result }),
});
const fields = (line: string): string[] => line.split("\t");
/** The line of the awaited send that sent `marker`: the frame the log must name for it. */
const lineOfSend = (marker: string): number => {
  const lines = readFileSync(import.meta.path, "utf8").split("\n");
  const marked = lines.findIndex((l) => l.includes(`lineOfSend("${marker}")`));
  return lines.findIndex((l, i) => i > marked && l.includes("await tg.") && l.includes(marker)) + 1;
};

test("an upload caption of 1500 characters is logged as the 1024 that Telegram got, not an uncut original", async () => {
  const state = withState();
  try {
    const path = join(state.dir, "dorichat-sent.log");
    const tg = new Telegram(async () => ok({ message_id: 5 }), fakeClock(0), "t", undefined, path);
    await tg.sendPhoto({ chatId: 7 }, new Uint8Array([1]), "p.png", "가".repeat(1500));
    const [, , , body] = fields(readFileSync(path, "utf8").trim());
    expect(body).toBe(`sendPhoto ${"가".repeat(1024)}`);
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

test("a log that cannot be written does not fail the send it records, and a device never gets the line", () => {
  const state = withState();
  try {
    const file = join(state.dir, "not-a-dir");
    writeFileSync(file, "");
    for (const p of [join(file, "dorichat-sent.log"), undefined])
      expect(() => recordSent({ chat: 1, text: "x" }, p)).not.toThrow();
    // Recording must not block on something that is not a file: an open("a") on /dev/null or a FIFO would write into
    // it or wait for a reader. lstat sees a non-regular path and the line is dropped before any open.
    expect(() => recordSent({ chat: 1, text: "x" }, "/dev/null")).not.toThrow();
  } finally {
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
    const sentFrom = new Map<string, number>();
    sentFrom.set("send", lineOfSend("alert: 맥손 serve"));
    await tg.send({ chatId: 42, threadId: 9 }, "alert: 맥손 serve", true);
    await tg.edit({ chatId: 42 }, 7, "edited body");
    await tg.draft({ chatId: 42 }, 1, "draft body");
    await tg.typing({ chatId: 42 });
    sentFrom.set("photo", lineOfSend("photo caption"));
    await tg.sendPhoto({ chatId: 43 }, new Uint8Array([1, 2, 3]), "a.png", "photo caption");
    const rows = readFileSync(sentLogPath(stateDir), "utf8").trim().split("\n").map(fields);
    expect(rows.map((r) => [r[1], r[3]])).toEqual([
      ["42", "sendMessage topic=9 alert: 맥손 serve"],
      ["43", "sendPhoto photo caption"],
    ]);
    // PR #59 review (MEDIUM): 보낸 곳 is the frame that sent, not the file that constructed the client.
    expect([rows[0]?.[2], rows[1]?.[2]]).toEqual([
      "test/sent-log-send.test.ts:" + String(sentFrom.get("send")),
      "test/sent-log-send.test.ts:" + String(sentFrom.get("photo")),
    ]);
    expect(sentFrom.get("send")).not.toBe(sentFrom.get("photo"));
  } finally {
    if (previous === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = previous;
    state.done();
  }
});

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/cli-dorichat.ts";
import type { DoriConfig } from "../src/config.ts";
import type { DorichatConfig } from "../src/dorichat-bot.ts";
import type { Http, HttpRequest, HttpResponse } from "../src/messenger/http.ts";
import { Telegram } from "../src/messenger/telegram.ts";
import { fakeClock } from "./fakes.ts";

const homes: string[] = [];
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Call = { method: string; params: Record<string, unknown> };

const ok = (result: unknown): HttpResponse => ({
  status: 200,
  headers: {},
  body: JSON.stringify({ ok: true, result }),
});

const refused = (description: string): HttpResponse => ({
  status: 400,
  headers: {},
  body: JSON.stringify({ ok: false, error_code: 400, description }),
});

const NOT_FOUND = "Bad Request: message to edit not found";

const realTelegramRecording = (markup: () => HttpResponse) => {
  const calls: Call[] = [];
  const http: Http = async (req: HttpRequest) => {
    const method = req.url.split("/").pop() ?? "";
    calls.push({ method, params: JSON.parse(String(req.body ?? "{}")) as Record<string, unknown> });
    if (method === "sendMessage") return ok({ message_id: 10 + calls.length });
    return method === "editMessageReplyMarkup" ? markup() : ok(true);
  };
  return { tg: new Telegram(http, fakeClock(0), "token"), calls, methods: () => calls.map((c) => c.method) };
};

const world = () => {
  const home = mkdtempSync(join(tmpdir(), "dorichat-test-"));
  homes.push(home);
  const stateDir = join(home, "state");
  const fixDir = join(stateDir, "fixer");
  mkdirSync(fixDir, { recursive: true });
  const config = {
    stateDir,
    harness: ["true"],
    incidents: { harness: ["true"] },
    fixer: { dir: fixDir, home, live: join(home, "live"), repo: "vpffl5854-alt/dori-superagent" },
  } as unknown as DoriConfig;
  return { home, stateDir, fixDir, config };
};

const cfg = { ownerId: 1, chatId: 1 } as unknown as DorichatConfig;

const KEY = "fix-self-20261204";

const buttons = (ids: readonly string[]) => ({
  inline_keyboard: ids.map((id) => [
    { text: "진행", callback_data: `bl:go:${id}` },
    { text: "버리기", callback_data: `bl:drop:${id}` },
  ]),
});

const fixPress = (messageId = 55) => ({
  update_id: 1,
  callback_query: {
    id: "cb1",
    from: { id: 1 },
    data: `fx:drop:${KEY}`,
    message: { chat: { id: 1 }, message_id: messageId, reply_markup: { inline_keyboard: [] } },
  },
});

const approvalPress = (action: "go" | "drop", messageId = 66) => ({
  update_id: 2,
  callback_query: {
    id: "cb2",
    from: { id: 1 },
    data: `bl:${action}:${KEY}`,
    message: { chat: { id: 1 }, message_id: messageId, reply_markup: buttons([KEY, "fix-self-20261205"]) },
  },
});

const quietly = async (f: () => Promise<unknown>): Promise<{ thrown: unknown; logged: string[] }> => {
  const logged: string[] = [];
  const said = console.log;
  console.log = (line?: unknown) => void logged.push(String(line));
  const thrown = await f().catch((e: unknown) => e);
  console.log = said;
  return { thrown, logged };
};

const ORDER = ["answerCallbackQuery", "sendMessage", "editMessageReplyMarkup"];

test("a decided fix answers the owner before its buttons are cleared, through the real Telegram client", async () => {
  const { config } = world();
  const { tg, calls, methods } = realTelegramRecording(() => refused(NOT_FOUND));
  const { thrown } = await quietly(() => handle(config, tg, cfg, fixPress()));
  expect(thrown).toBeUndefined();
  expect(methods()).toEqual(ORDER);
  expect(String(calls[1]?.params["text"])).toContain(KEY);
  expect(calls[2]?.params).toMatchObject({ chat_id: 1, message_id: 55, reply_markup: { inline_keyboard: [] } });
});

test("a keyboard edit that changed nothing is already what was asked, not a failure to report", async () => {
  const { config } = world();
  const { tg, methods } = realTelegramRecording(() =>
    refused(
      "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message",
    ),
  );
  const { thrown, logged } = await quietly(() => handle(config, tg, cfg, fixPress()));
  expect(thrown).toBeUndefined();
  expect(methods()).toEqual(ORDER);
  expect(logged.some((l) => l.startsWith("MARKUP_ERROR"))).toBe(false);
});

for (const action of ["go", "drop"] as const)
  test(`an approval (${action}) whose keyboard edit is refused still answers, and the answer goes first`, async () => {
    const { config } = world();
    const { tg, calls, methods } = realTelegramRecording(() => refused(NOT_FOUND));
    const { thrown, logged } = await quietly(() => handle(config, tg, cfg, approvalPress(action)));
    expect(thrown).toBeUndefined();
    expect(methods()).toEqual(ORDER);
    expect(String(calls[1]?.params["text"])).toContain(KEY);
    expect(logged.some((l) => l.startsWith("MARKUP_ERROR 66"))).toBe(true);
  });

test("the pressed item's row goes and the item's other buttons stay", async () => {
  const { config } = world();
  const { tg, calls, methods } = realTelegramRecording(() => ok(true));
  const { thrown } = await quietly(() => handle(config, tg, cfg, approvalPress("go")));
  expect(thrown).toBeUndefined();
  expect(methods()).toEqual(ORDER);
  expect(calls[2]?.params).toEqual({
    chat_id: 1,
    message_id: 66,
    reply_markup: { inline_keyboard: buttons(["fix-self-20261205"]).inline_keyboard },
  });
});

/** A `dori` stub that records its argv. A test cannot change Bun's own PATH for a bare name, so the config names its absolute path. */
const recordingDori = (home: string, results: Record<string, number> = {}) => {
  const bin = join(home, "bin");
  const record = join(home, "dori-calls.txt");
  mkdirSync(bin, { recursive: true });
  const stub = join(bin, "dori");
  writeFileSync(
    stub,
    `#!/bin/sh\nprintf '[%s]\\n' "$*" >> ${JSON.stringify(record)}\ncase "$1 $2" in\n${Object.entries(results)
      .map(([k, v]) => `  [${k}]) exit ${v} ;;`)
      .join("\n")}\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  const calls = () =>
    (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter(Boolean) : []).map((l) => l.slice(1, -1));
  return { bin: stub, calls };
};

test("a go press approves the item, tells the lead to start it, and a second tab of the same row retries it", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  (config as unknown as { incidents: { harness: string[] } }).incidents.harness = [dori.bin];
  const press = approvalPress("go");
  const calls = [
    `backlog approve ${KEY}`,
    `send lead --text [도리방] 지브가 승인했어: backlog ${KEY} — 루프가 레인으로 시작해. 직접 start 하지 마. 끝나면 도리방에 한 줄로 알려줘.`,
  ];
  {
    const first = realTelegramRecording(() => ok(true));
    await quietly(() => handle(config, first.tg, cfg, press));
    expect(dori.calls()).toEqual(calls);
    expect(JSON.parse(readFileSync(join(home, "state", "dorichat-decided.json"), "utf8"))).toEqual({ [KEY]: "go" });

    const again = realTelegramRecording(() => ok(true));
    await quietly(() => handle(config, again.tg, cfg, press));
    expect(dori.calls()).toEqual([...calls, `backlog approve ${KEY}`]);
    expect(again.methods()).toEqual(["answerCallbackQuery"]);
  }
});

test("a drop press retires the backlog item", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  (config as unknown as { incidents: { harness: string[] } }).incidents.harness = [dori.bin];
  await quietly(() => handle(config, realTelegramRecording(() => ok(true)).tg, cfg, approvalPress("drop")));
  expect(dori.calls()).toEqual([`backlog drop ${KEY} --text 도리방 버튼으로 버림`]);
  expect(JSON.parse(readFileSync(join(home, "state", "dorichat-decided.json"), "utf8"))).toEqual({ [KEY]: "drop" });
});

test("a new press keeps the answers already recorded for other items", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  (config as unknown as { incidents: { harness: string[] } }).incidents.harness = [dori.bin];
  writeFileSync(join(home, "state", "dorichat-decided.json"), JSON.stringify({ earlier: "go" }));
  await quietly(() => handle(config, realTelegramRecording(() => ok(true)).tg, cfg, approvalPress("drop")));
  expect(JSON.parse(readFileSync(join(home, "state", "dorichat-decided.json"), "utf8"))).toEqual({
    earlier: "go",
    [KEY]: "drop",
  });
});

test("a drop after a go changes the mind: the item is retired and the later answer is the one recorded", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  (config as unknown as { incidents: { harness: string[] } }).incidents.harness = [dori.bin];
  await quietly(() => handle(config, realTelegramRecording(() => ok(true)).tg, cfg, approvalPress("go")));
  expect(JSON.parse(readFileSync(join(home, "state", "dorichat-decided.json"), "utf8"))).toEqual({ [KEY]: "go" });
  await quietly(() => handle(config, realTelegramRecording(() => ok(true)).tg, cfg, approvalPress("drop")));
  expect(dori.calls().at(-1)).toBe(`backlog drop ${KEY} --text 도리방 버튼으로 버림`);
  expect(JSON.parse(readFileSync(join(home, "state", "dorichat-decided.json"), "utf8"))).toEqual({ [KEY]: "drop" });
});

test("a press whose status failed is not filed as answered and the lead is not told, so the next briefing asks again", async () => {
  const { home, config } = world();
  const dori = recordingDori(home, { [`backlog approve ${KEY}`]: 1 });
  (config as unknown as { incidents: { harness: string[] } }).incidents.harness = [dori.bin];
  const rec = realTelegramRecording(() => ok(true));
  await quietly(() => handle(config, rec.tg, cfg, approvalPress("go")));
  expect(dori.calls()).toEqual([`backlog approve ${KEY}`]);
  expect(existsSync(join(home, "state", "dorichat-decided.json"))).toBe(false);
  expect(rec.methods()).toEqual(["answerCallbackQuery"]);
});

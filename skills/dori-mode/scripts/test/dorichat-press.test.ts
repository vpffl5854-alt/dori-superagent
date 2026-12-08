/** 도리방's press path: a backlog button sets the status it names, records the answer, and tells the lead once. */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/cli-dorichat.ts";
import type { DoriConfig } from "../src/config.ts";
import type { DorichatConfig } from "../src/dorichat-bot.ts";
import type { Http, HttpRequest, HttpResponse } from "../src/messenger/http.ts";
import { Telegram } from "../src/messenger/telegram.ts";
import { fakeClock } from "./fakes.ts";

const KEY = "fix-self-20261204";
const LEAD = `[도리방] 지브가 approve 했어: backlog ${KEY}. 레인 시작은 루프가 해 — 직접 start 하지 말고, 끝나면 도리방에 한 줄로 알려줘.`;
const homes: string[] = [];

const ok = (result: unknown): HttpResponse => ({
  status: 200,
  headers: {},
  body: JSON.stringify({ ok: true, result }),
});

const world = () => {
  const home = mkdtempSync(join(tmpdir(), "dorichat-press-"));
  homes.push(home);
  const stateDir = join(home, "state");
  mkdirSync(stateDir, { recursive: true });
  const config = { stateDir, incidents: { harness: ["true"] } } as unknown as DoriConfig;
  return { home, stateDir, config };
};

const press = (action: "go" | "drop") => ({
  update_id: 2,
  callback_query: {
    id: "cb2",
    from: { id: 1 },
    data: `bl:${action}:${KEY}`,
    message: { chat: { id: 1 }, message_id: 66, reply_markup: { inline_keyboard: [] } },
  },
});

const tg = () => {
  const calls: string[] = [];
  const http: Http = async (req: HttpRequest) => {
    calls.push(req.url.split("/").pop() ?? "");
    return ok({ message_id: 10 + calls.length });
  };
  return { calls, tg: new Telegram(http, fakeClock(0), "token") };
};

/** A `dori` stub that records its argv. Bare names go through Bun's own PATH, which a test cannot change, so the config names its absolute path. */
const recordingDori = (home: string) => {
  const bin = join(home, "bin");
  const record = join(home, "dori-calls.txt");
  mkdirSync(bin, { recursive: true });
  const stub = join(bin, "dori");
  const arm = (failed: string[]) => {
    const cases = failed.map((p) => `case "$*" in ${JSON.stringify(p)}*) exit 1 ;; esac`).join("\n");
    writeFileSync(stub, `#!/bin/sh\nprintf '[%s]\\n' "$*" >> ${JSON.stringify(record)}\n${cases}\nexit 0\n`, {
      mode: 0o755,
    });
  };
  arm([]);
  const calls = () =>
    (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter(Boolean) : []).map((l) => l.slice(1, -1));
  return { bin: stub, calls, arm };
};

const wire = (config: DoriConfig, dori: ReturnType<typeof recordingDori>): void => {
  (config as unknown as { incidents: { harness: string[] } }).incidents.harness = [dori.bin];
};

const filed = (home: string) =>
  JSON.parse(readFileSync(join(home, "state", "dorichat-decided.json"), "utf8")) as Record<string, string>;

const quietly = async (f: () => Promise<unknown>) => {
  const said = console.log;
  console.log = () => undefined;
  await f().catch(() => undefined);
  console.log = said;
};

const done = () => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
};
const cfg = { ownerId: 1, chatId: 1 } as unknown as DorichatConfig;

test("a go press approves the item, tells the lead to start it, and a second tap retries it without a second lead line", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  wire(config, dori);
  const calls = [`backlog approve ${KEY}`, `send lead --text ${LEAD}`];
  await quietly(() => handle(config, tg().tg, cfg, press("go")));
  expect(dori.calls()).toEqual(calls);
  expect(filed(home)).toEqual({ [KEY]: "go+lead" });
  const again = tg();
  await quietly(() => handle(config, again.tg, cfg, press("go")));
  expect(dori.calls()).toEqual([...calls, `backlog approve ${KEY}`]);
  expect(again.calls[0]).toBe("answerCallbackQuery");
  done();
});

test("a drop press retires the backlog item, and a new press keeps the answers already recorded", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  wire(config, dori);
  writeFileSync(join(home, "state", "dorichat-decided.json"), JSON.stringify({ earlier: "go" }));
  await quietly(() => handle(config, tg().tg, cfg, press("drop")));
  expect(dori.calls()).toEqual([`backlog drop ${KEY} --text 도리방 버튼으로 버림`]);
  expect(filed(home)).toEqual({ earlier: "go", [KEY]: "drop" });
  done();
});

test("a drop after a go changes the mind: the item is retired and the later answer is the one recorded", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  wire(config, dori);
  await quietly(() => handle(config, tg().tg, cfg, press("go")));
  await quietly(() => handle(config, tg().tg, cfg, press("drop")));
  expect(dori.calls().at(-1)).toBe(`backlog drop ${KEY} --text 도리방 버튼으로 버림`);
  expect(filed(home)).toEqual({ [KEY]: "drop" });
  done();
});

test("a press whose status failed is not filed as answered and the lead is not told, so the next briefing asks again", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  dori.arm([`backlog approve ${KEY}`]);
  wire(config, dori);
  const t = tg();
  await quietly(() => handle(config, t.tg, cfg, press("go")));
  expect(dori.calls()).toEqual([`backlog approve ${KEY}`]);
  expect(existsSync(join(home, "state", "dorichat-decided.json"))).toBe(false);
  expect(t.calls).toEqual(["answerCallbackQuery"]);
  done();
});

test("a go whose status landed but whose lead line failed is filed, and the next tap tells the lead", async () => {
  const { home, config } = world();
  const dori = recordingDori(home);
  dori.arm(["send lead"]);
  wire(config, dori);
  const t = tg();
  await quietly(() => handle(config, t.tg, cfg, press("go")));
  expect(filed(home)[KEY]).toBe("go");
  dori.arm([]);
  await quietly(() => handle(config, t.tg, cfg, press("go")));
  expect(dori.calls().filter((c) => c.startsWith("send lead"))).toHaveLength(2);
  expect(filed(home)[KEY]).toBe("go+lead");
  done();
});

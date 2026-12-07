import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/cli-dorichat.ts";
import type { DoriConfig } from "../src/config.ts";
import type { DorichatConfig } from "../src/dorichat-bot.ts";
import {
  type ApproveDeps,
  askIphone,
  decideIphone,
  ownShot,
  iphoneDecided,
  iphonePending,
  pruneIphone,
} from "../src/iphone-approve.ts";
import type { HttpRequest } from "../src/messenger/http.ts";
import { Telegram } from "../src/messenger/telegram.ts";
import { decidePending, macDir, stopPath } from "../src/mac-jobs.ts";
import { fakeClock } from "./fakes.ts";

const homes: string[] = [];
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});

const world = () => {
  const home = mkdtempSync(join(tmpdir(), "dori-iphone-test-"));
  homes.push(home);
  const config = { stateDir: join(home, "state"), incidents: { harness: ["true"] } } as unknown as DoriConfig;
  const shot = join(home, "screen.png");
  writeFileSync(shot, "PNG");
  return { home, config, shot };
};

const cfg = { ownerId: 1, chatId: 1 } as unknown as DorichatConfig;

/** 도리방 as the listener sees it: a fake Telegram whose answers are recorded. */
const listener = () => {
  const answers: string[] = [];
  const tg = new Telegram(
    async (req: HttpRequest) => {
      const p = JSON.parse(String(req.body ?? "{}")) as { text?: string };
      if (req.url.endsWith("answerCallbackQuery")) answers.push(String(p.text));
      return { status: 200, headers: {}, body: JSON.stringify({ ok: true, result: true }) };
    },
    fakeClock(0),
    "token",
  );
  return { tg, answers };
};

const press = (config: DoriConfig, tg: Telegram, data: string, from = 1) =>
  handle(config, tg, cfg, {
    update_id: 1,
    callback_query: { id: "cb", from: { id: from }, data, message: { chat: { id: 1 }, message_id: 9 } },
  });

const empty = (config: DoriConfig) => {
  expect(readdirSync(iphonePending(config))).toEqual([]);
  expect(readdirSync(iphoneDecided(config))).toEqual([]);
};

type Sent = { text: string; markup?: unknown };
const bot = (onTick: (sent: Sent[], tick: number) => Promise<void> = async () => {}) => {
  const sent: Sent[] = [];
  const photos: string[] = [];
  const cleared: number[] = [];
  let tick = 0;
  const deps: ApproveDeps = {
    say: async (text, markup) => {
      sent.push({ text, ...(markup ? { markup } : {}) });
      return 40 + sent.length;
    },
    photo: async (_b, filename, caption) => void photos.push(`${filename} ${caption}`),
    clear: async (id) => void cleared.push(id),
    sleep: async () => onTick(sent, ++tick),
    waitMs: 10_000,
    tickMs: 1_000,
  };
  return { deps, sent, photos, cleared };
};

const idOf = (sent: Sent[]): string => /\((m[0-9a-z]+)\)/.exec(sent[0]?.text ?? "")?.[1] ?? "";

const quietly = async <T>(f: () => Promise<T>): Promise<T> => {
  const said = console.log;
  console.log = () => {};
  try {
    return await f();
  } finally {
    console.log = said;
  }
};

for (const [action, want] of [
  ["go", true],
  ["drop", false],
] as const)
  test(`도리방 ${action} through the real listener answers the waiting iPhone hand (${want})`, async () => {
    const { config, shot } = world();
    const l = listener();
    const b = bot(async (sent, tick) => {
      if (tick === 2) await press(config, l.tg, `ip:${action}:${idOf(sent)}`);
    });
    const ok = await quietly(() => askIphone(config, { kind: "결제", target: "결제 버튼", shot }, b.deps));
    expect(ok).toBe(want);
    expect(b.photos[0]).toContain("iphone.png");
    expect(existsSync(shot)).toBe(false);
    expect(b.sent[0]?.text).toContain("결제 버튼");
    expect(JSON.stringify(b.sent[0]?.markup)).toContain(`ip:go:${idOf(b.sent)}`);
    expect(l.answers[0]).toBe(
      action === "go" ? `${idOf(b.sent)}: 진행 — 아이폰 손이 할게요` : `${idOf(b.sent)}: 버렸어요`,
    );
    empty(config);
    expect(readdirSync(macDir(config, "queue"))).toEqual([]);
  });

test("only the owner's press counts: another user's 진행 leaves the hold waiting until it times out", async () => {
  const { config } = world();
  const l = listener();
  const b = bot(async (sent, tick) => {
    if (tick === 1) await press(config, l.tg, `ip:go:${idOf(sent)}`, 2);
  });
  expect(await quietly(() => askIphone(config, { kind: "송금", target: "보내기" }, b.deps))).toBe(false);
  expect(l.answers[0]).toBe("주인만 누를 수 있어요");
});

test("ten minutes without a press is a no: the hold is withdrawn and a late 진행 does nothing", async () => {
  const { config } = world();
  const b = bot();
  expect(await quietly(() => askIphone(config, { kind: "삭제", target: "사진 삭제" }, b.deps))).toBe(false);
  expect(b.cleared).toEqual([41]);
  expect(b.sent[1]?.text).toContain("시간이 지나서 거절했어요");
  const l = listener();
  await quietly(() => press(config, l.tg, `ip:go:${idOf(b.sent)}`));
  expect(l.answers[0]).toBe(`${idOf(b.sent)}: 이미 처리했어요`);
  empty(config);
});

test("a 도리방 that cannot be reached, 멈춰, or an aborted wait are all a no", async () => {
  const { config, shot } = world();
  const broken = { ...bot().deps, say: async () => Promise.reject(new Error("502")) };
  expect(await quietly(() => askIphone(config, { kind: "게시", target: "올리기", shot }, broken))).toBe(false);
  expect(existsSync(shot)).toBe(false);
  empty(config);
  const b = bot();
  expect(
    await quietly(() =>
      askIphone(config, { kind: "설정 바꾸기", target: "와이파이" }, { ...b.deps, aborted: () => true }),
    ),
  ).toBe(false);
  expect(b.sent[1]?.text).toContain("그만둬서");
  writeFileSync(stopPath(config), "now");
  const s = bot();
  expect(await quietly(() => askIphone(config, { kind: "메시지 보내기", target: "보내기" }, s.deps))).toBe(false);
  expect(s.sent).toEqual([]);
});

test("only a photo in the hand's own dori-iphone- temp folder is deleted", () => {
  const { shot } = world();
  expect(ownShot(shot)).toBe(true);
  const other = mkdtempSync(join(tmpdir(), "someone-else-"));
  homes.push(other);
  writeFileSync(join(other, "a.png"), "PNG");
  expect(ownShot(join(other, "a.png"))).toBe(false);
  expect(ownShot(join(import.meta.dir, "iphone-approve.test.ts"))).toBe(false);
  expect(ownShot("/nope/missing.png")).toBe(false);
});

for (const fail of ["error", "abort"] as const)
  test(`a 진행 landing while the wait ends on ${fail} is not a yes, and 도리방 is told why`, async () => {
    const { config } = world();
    let stop = false;
    const b = bot(async (sent, tick) => {
      if (tick !== 1) return;
      decideIphone(config, idOf(sent), true);
      if (fail === "abort") stop = true;
      else throw new Error("socket hang up");
    });
    const ok = await quietly(() =>
      askIphone(config, { kind: "송금", target: "보내기" }, { ...b.deps, aborted: () => stop }),
    );
    expect(ok).toBe(false);
    expect(b.sent.at(-1)?.text).toContain("진행을 받았지만");
    empty(config);
  });

test("a 진행 that wins the race against an aborted wait is not a yes, and leaves nothing behind", async () => {
  const { config } = world();
  let stop = false;
  const b = bot(async (sent, tick) => {
    if (tick === 1) {
      decideIphone(config, idOf(sent), true);
      stop = true;
    }
  });
  const ok = await quietly(() =>
    askIphone(config, { kind: "결제", target: "결제 버튼" }, { ...b.deps, aborted: () => stop }),
  );
  expect(ok).toBe(false);
  empty(config);
});

test("a photo 도리방 refuses still asks, and the photo is gone", async () => {
  const { config, shot } = world();
  const l = listener();
  const b = bot(async (sent, tick) => {
    if (tick === 1) await press(config, l.tg, `ip:go:${idOf(sent)}`);
  });
  const deps = { ...b.deps, photo: async () => Promise.reject(new Error("413")) };
  expect(await quietly(() => askIphone(config, { kind: "게시", target: "올리기", shot }, deps))).toBe(true);
  expect(existsSync(shot)).toBe(false);
  empty(config);
});

test("a hold left by a killed waiter: its press is refused as expired, and the next hold sweeps the leftovers", async () => {
  const { config } = world();
  const hold = join(iphonePending(config), "mdead.json");
  const answer = join(iphoneDecided(config), "mold");
  writeFileSync(hold, JSON.stringify({ id: "mdead", iphone: { kind: "결제", target: "결제" } }));
  writeFileSync(join(iphonePending(config), "mdead2.json"), "{}");
  writeFileSync(answer, "go");
  const ago = new Date(Date.now() - 3_600_000);
  for (const f of [hold, answer, join(iphonePending(config), "mdead2.json")]) utimesSync(f, ago, ago);
  const l = listener();
  await quietly(() => press(config, l.tg, "ip:go:mdead"));
  expect(l.answers[0]).toBe("mdead: 시간이 지나 거절됐어요");
  expect(existsSync(hold)).toBe(false);
  expect(existsSync(answer)).toBe(true);
  pruneIphone(config);
  empty(config);
});

test("nothing but 도리방's ip: press answers an iPhone hold: not `mac approve`, not a 맥손 button", async () => {
  const { config } = world();
  const l = listener();
  const b = bot(async (sent, tick) => {
    if (tick !== 1) return;
    const id = idOf(sent);
    expect(decidePending(config, id, true)).toBe(false);
    await press(config, l.tg, `mac:go:${id}`);
  });
  expect(await quietly(() => askIphone(config, { kind: "결제", target: "결제 버튼" }, b.deps))).toBe(false);
  expect(l.answers[0]).toContain("이미 처리했어요");
  expect(readdirSync(macDir(config, "queue"))).toEqual([]);
  empty(config);
});

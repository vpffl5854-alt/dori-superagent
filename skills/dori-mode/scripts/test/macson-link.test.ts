import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/cli-dorichat.ts";
import { macsonSide } from "../src/eval-macson.ts";
import type { DoriConfig } from "../src/config.ts";
import type { DorichatConfig } from "../src/dorichat-bot.ts";
import { macsonDir, openMacson } from "../src/macson.ts";
import type { Telegram } from "../src/messenger/telegram.ts";
import { fakeMacson } from "./macson-fake.ts";

const homes: string[] = [];
const OFF = process.env["DORI_MACSON_DIR"];
afterEach(() => {
  process.env["DORI_MACSON_DIR"] = OFF;
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});
const config = (extra: object = {}): DoriConfig => {
  const home = mkdtempSync(join(tmpdir(), "macson-link-"));
  homes.push(home);
  return { stateDir: join(home, "state"), incidents: { harness: ["true"] }, ...extra } as unknown as DoriConfig;
};

test("맥손 is looked for in DORI_MACSON_DIR, then config macson.dir (~ expanded), then ~/macson", () => {
  const c = config({ macson: { dir: "~/hands/macson" } });
  expect(macsonDir(c, { HOME: "/Users/x", DORI_MACSON_DIR: "/opt/m" })).toBe("/opt/m");
  expect(macsonDir(c, { HOME: "/Users/x" })).toBe("/Users/x/hands/macson");
  expect(macsonDir(config(), { HOME: "/Users/x" })).toBe("/Users/x/macson");
});

test("no 맥손 checkout, or one whose contract differs: not loaded, and the owner reads why", async () => {
  expect(await openMacson(config())).toEqual({ why: expect.stringContaining("맥손이 안 깔려 있어요") });
  const fake = fakeMacson();
  writeFileSync(join(fake.dir, "src", "mac-host.ts"), "// another contract\n");
  expect(await openMacson(config())).toEqual({ why: expect.stringContaining("약속 파일이 달라요") });
});

test("a 맥손 whose contract matches is loaded with 슈퍼도리's host filled in", async () => {
  fakeMacson();
  const c = config();
  const m = await openMacson(c);
  if (!("api" in m)) throw new Error(m.why);
  expect(m.host.stateDir).toBe(c.stateDir);
  expect(m.api.goalOf("맥 계산기 열어")).toBe("계산기 열어");
});

type Sent = { method: string; params: Record<string, unknown> };
const tg = () => {
  const sent: Sent[] = [];
  const t = {
    call: async (method: string, params: Record<string, unknown>) => void sent.push({ method, params }),
    send: async (_to: unknown, text: string) => void sent.push({ method: "send", params: { text } }),
    clearMarkup: async () => undefined,
  } as unknown as Telegram;
  return { t, sent };
};
const owner = { ownerId: 1, chatId: 1 } as unknown as DorichatConfig;
const text = (t: string) => ({ update_id: 1, message: { chat: { id: 1 }, from: { id: 1 }, text: t } });
const press = (data: string) => ({ update_id: 1, callback_query: { id: "q", from: { id: 1 }, data } });

test("도리방 with 맥손: '맥 …' is queued for it, and its 진행 button reaches it", async () => {
  const fake = fakeMacson();
  const c = config();
  const a = tg();
  await handle(c, a.t, owner, text("맥 계산기 열어"));
  expect(fake.queued.map((j) => [j.goal, j.send])).toEqual([["계산기 열어", true]]);
  await handle(c, a.t, owner, press("mac:go:mabc1"));
  expect(fake.calls).toEqual(["decide mabc1 true"]);
});

test("도리방 without 맥손: its buttons say it is not installed, and 멈춰 / 재개 still work (the iPhone hand reads it)", async () => {
  const c = config();
  const a = tg();
  await handle(c, a.t, owner, press("mac:go:mabc1"));
  expect(String(a.sent[0]?.params["text"])).toContain("맥손이 안 깔려 있어요");
  await handle(c, a.t, owner, text("맥 계산기 열어"));
  expect(String(a.sent.at(-1)?.params["text"])).toContain("맥손이 안 깔려 있어요");
  await handle(c, a.t, owner, text("멈춰"));
  expect(existsSync(join(c.stateDir, "mac", "stop"))).toBe(true);
  await handle(c, a.t, owner, text("재개"));
  expect(existsSync(join(c.stateDir, "mac", "stop"))).toBe(false);
});

// On the owner's Mac the real checkout is there: its contract must be this one, or 맥손 would not load. The check is on
// code, not on layout: the contract file lives under src/ here, so prettier's width and quote choices do not make it
// (it joined a union into one line where the checkout keeps one member per line) a different contract.
const code = (text: string): string =>
  text
    .replace(/"([^"\n]*)"/g, "$1")
    .replace(/[\s,|]/g, "")
    .replace(/exporttype(\w+)=/g, "exporttype$1:");
const real = join(homedir(), "macson", "src", "mac-host.ts");
test.skipIf(!existsSync(real))("the real ~/macson keeps the same contract as macson-contract.ts", () => {
  expect(code(readFileSync(real, "utf8"))).toBe(
    code(readFileSync(join(import.meta.dir, "..", "src", "macson-contract.ts"), "utf8")),
  );
});

test.skipIf(!existsSync(real))(
  "the real ~/macson loads through openMacson with every call the contract names",
  async () => {
    process.env["DORI_MACSON_DIR"] = join(homedir(), "macson");
    const m = await openMacson(config());
    if (!("api" in m)) throw new Error(m.why);
    const names = ["cli", "goalOf", "enqueue", "queued", "decidePending", "markSolved", "parsePress"] as const;
    for (const n of names) expect(typeof m.api[n]).toBe("function");
    expect(m.api.goalOf("맥에서 계산기 열어")).toBe("계산기 열어");
  },
);

test("the deploy takes 맥손 along only where it is a git checkout (DORI_MACSON_DIR / macson.dir / ~/macson)", async () => {
  const c = config();
  expect(macsonSide(c)).toBeUndefined();
  const fake = fakeMacson();
  expect(macsonSide(c)).toBeUndefined();
  expect(Bun.spawnSync(["git", "init", "-q", fake.dir]).exitCode).toBe(0);
  expect(macsonSide(c)?.name).toBe("맥손");
});

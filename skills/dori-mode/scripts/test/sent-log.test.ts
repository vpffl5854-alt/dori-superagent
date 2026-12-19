/** The sent log's one line and its one masking rule: a line that mentions a secret word goes whole, any other stays. */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DoriConfig } from "../src/config.ts";
import { logField, maskSecrets, recordSent, sentLogFor, sentLogPath } from "../src/messenger/sent-log.ts";
import { withState } from "./fakes.ts";

const fields = (line: string): string[] => line.split("\t");
const HIDDEN = (n: number) => `«가림 (비밀값 의심, ${n}자)»`;

test("a line that mentions a secret word goes whole, with its length kept, so nothing shaped like a value survives", () => {
  for (const line of [
    "api_token hunter2",
    "맥 암호 창이 떴어요",
    "otp 482911",
    "기억해 암호는 장미꽃 = 장미꽃",
    "token: 값",
  ])
    // oxlint-disable-next-line typescript/no-misused-spread -- the mask counts code points, so the test does too
    expect(maskSecrets(line)).toBe(HIDDEN([...line].length));
});

test("a line with no secret word is recorded as it is; only a pasted 64+ hex key is masked there", () => {
  expect(maskSecrets("평범한 알림 문장")).toBe("평범한 알림 문장");
  expect(maskSecrets("맥손 serve 꺼짐, 다시 시동했다 — commit=0123456789abcdef0123")).toBe(
    "맥손 serve 꺼짐, 다시 시동했다 — commit=0123456789abcdef0123",
  );
  expect(maskSecrets("앞 " + "b".repeat(64) + " 뒤")).toBe("앞 «가림» 뒤");
});

test("a field is cut to its limit, folded onto one line, and a cut secret line stays whole", () => {
  expect(logField("x".repeat(2500) + " password", 2000).length).toBeLessThanOrEqual(2000);
  expect(logField("line one\nline two", 2000)).toBe("line one⏎line two");
  // Even at a limit below the marker, a secret line is one whole marker — never a clipped one — and N is what survived.
  const line = "맥 암호 hunter2 hunter2";
  // oxlint-disable-next-line typescript/no-misused-spread -- the mask cuts by code points, so the test counts them
  for (const max of [5, 12, 23, 40]) expect(logField(line, max)).toBe(HIDDEN(Math.min(max, [...line].length)));
});

test("every field of the line is masked, and where and chat are not bodies", () => {
  const state = withState();
  try {
    const path = join(state.dir, "dorichat-sent.jsonl");
    recordSent(
      { chat: -1001, where: "reports.ts:12", text: "password hunter2" },
      path,
      new Date("2026-12-08T01:02:03Z"),
    );
    expect(fields(readFileSync(path, "utf8").trim())).toEqual([
      "2026-12-08T01:02:03.000Z",
      "-1001",
      "reports.ts:12",
      HIDDEN("password hunter2".length),
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    state.done();
  }
});

test("a line the owner typed through 기억해 reaches the log through the same mask", () => {
  // The decision reply (`기억했어요: <text>`) is a Telegram post like any other and goes through recordSent.
  const state = withState();
  try {
    const path = join(state.dir, "sent.log");
    recordSent(
      { chat: 1, where: "cli-dorichat.ts:179", text: "기억했어요: 암호는 장미꽃\n(모든 판이 일하기 전에 읽어요)" },
      path,
    );
    const body = fields(readFileSync(path, "utf8").trim())[3] ?? "";
    expect(body).toMatch(/^«가림 \(비밀값 의심, \d+자\)»$/);
    expect(readFileSync(path, "utf8")).not.toContain("장미꽃");
  } finally {
    state.done();
  }
});

test("a line cut at the limit ends on whole text, never on half a «가림» marker", () => {
  const out = logField("x".repeat(8) + " password hunter2", 9);
  expect(out.includes("«") === out.includes("»") || out.includes("«") === false).toBe(true);
});

test("a 0600 file even when it was world-readable, a 0700 folder it makes, and a logs folder that exists keeps its mode", () => {
  const state = withState();
  try {
    const path = join(state.dir, "fresh", "logs", "dorichat-sent.jsonl");
    mkdirSync(join(state.dir, "fresh", "logs"), { recursive: true, mode: 0o755 });
    writeFileSync(path, "earlier\n", { mode: 0o644 });
    recordSent({ chat: 1, text: "sent after the mode fix" }, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    recordSent({ chat: 1, text: "first in a new folder" }, join(state.dir, "made", "logs", "dorichat-sent.jsonl"));
    expect(statSync(join(state.dir, "made", "logs")).mode & 0o777).toBe(0o700);
    const shared = join(state.dir, "shared");
    mkdirSync(shared, { mode: 0o755 });
    chmodSync(shared, 0o755);
    recordSent({ chat: 1, text: "hello" }, join(shared, "dorichat-sent.jsonl"));
    expect(statSync(shared).mode & 0o777).toBe(0o755);
  } finally {
    state.done();
  }
});

test("a symlink at the log path is never followed, and a device never gets the line", () => {
  const state = withState();
  try {
    const target = join(state.dir, "authorized_keys");
    writeFileSync(target, "");
    const link = join(state.dir, "sent.log");
    symlinkSync(target, link);
    recordSent({ chat: 1, text: "post that must not land" }, link);
    expect(readFileSync(target, "utf8")).toBe("");
    expect(() => recordSent({ chat: 1, text: "x" }, "/dev/null")).not.toThrow();
  } finally {
    state.done();
  }
});

test("a file at 5 MB is moved to .1 before the new line, a failed rotation keeps it, and a bad path never throws", () => {
  const state = withState();
  try {
    const path = join(state.dir, "dorichat-sent.jsonl");
    writeFileSync(path, "", { mode: 0o644 });
    writeFileSync(path, "x".repeat(5 * 1024 * 1024));
    recordSent({ chat: 1, text: "after rotation" }, path, new Date("2026-12-08T01:02:03Z"));
    expect(readFileSync(path + ".1", "utf8")).toHaveLength(5 * 1024 * 1024);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const blocked = join(state.dir, "locked", "sent.log");
    mkdirSync(join(blocked, ".."), { recursive: true });
    writeFileSync(blocked, "x".repeat(5 * 1024 * 1024));
    mkdirSync(blocked + ".1");
    recordSent({ chat: 1, text: "still appended" }, blocked);
    expect(readFileSync(blocked, "utf8").endsWith("\tstill appended\n")).toBe(true);
    const notADir = join(state.dir, "not-a-dir");
    writeFileSync(notADir, "");
    for (const p of [join(notADir, "sent.log"), undefined])
      expect(() => recordSent({ chat: 1, text: "x" }, p)).not.toThrow();
  } finally {
    state.done();
  }
});

test("the log sits beside the other dori logs, and DORI_SENT_LOG is a test-only knob resolved against the cwd", () => {
  const state = withState();
  const [home, override, node] = [process.env["DORI_HOME"], process.env["DORI_SENT_LOG"], process.env["NODE_ENV"]];
  try {
    process.env["DORI_HOME"] = join(state.dir, "home");
    delete process.env["DORI_SENT_LOG"];
    expect([sentLogPath("/x/.dori/state"), sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)]).toEqual([
      "/x/.dori/logs/dorichat-sent.jsonl",
      "/x/.dori/logs/dorichat-sent.jsonl",
    ]);
    process.env["DORI_SENT_LOG"] = "/tmp/override.log";
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe("/tmp/override.log");
    process.env["DORI_SENT_LOG"] = "logs/sent.log";
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe(join(process.cwd(), "logs/sent.log"));
    delete process.env["NODE_ENV"];
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe("/x/.dori/logs/dorichat-sent.jsonl");
  } finally {
    if (home === undefined) delete process.env["DORI_HOME"];
    else process.env["DORI_HOME"] = home;
    if (override === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = override;
    if (node === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = node;
    state.done();
  }
});

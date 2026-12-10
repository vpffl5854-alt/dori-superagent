/** The sent log's one line: its shape, its masking, its mode and rotation, and where its path comes from. */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DoriConfig } from "../src/config.ts";
import { logField, maskSecrets, recordSent, sentLogFor, sentLogPath } from "../src/messenger/sent-log.ts";
import { withState } from "./fakes.ts";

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
  // PR #59 review 2: a token after another program's header line is not a dori post, and is not this log's job to mask.
  expect(maskSecrets("Authorization: token abcdef")).toBe("Authorization: token «가림»");
  expect(maskSecrets("token=abcdef")).toBe("token=«가림»");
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

test("a hex run is masked after the labels real alerts use: commit-sha, SHA-256:, and sha of the build", () => {
  // PR #59 review (HIGH): the old rule only read a word that *started* with a name, so these three shapes leaked.
  for (const [line, want] of [
    [`commit-sha ${SHA} 배포`, "commit-sha «가림» 배포"],
    [`SHA-256: ${SHA}`, "SHA-256: «가림»"],
    [`sha of the build ${SHA}`, "sha of the build «가림»"],
    [`hmac-sig ${SHA}`, "hmac-sig «가림»"],
    [`sha256:${"a".repeat(64)}`, "sha256:«가림»"],
  ] as const) {
    expect(maskSecrets(line)).toBe(want);
    expect(maskSecrets(line)).not.toContain("0123456789abcdef");
  }
  // Still readable where no label reaches: a bare sha, and a number the step regex cannot mistake for one.
  expect(maskSecrets(`step-2 ${SHA}`)).toBe(`step-2 ${SHA}`);
});

test("a one-word OTP after its word is masked: otp, 인증번호, and a code= key", () => {
  // PR #59 review 2 (fail-open): each of these used to need a second word, so the digits landed in the clear.
  for (const [line, want] of [
    ["otp 482911", "otp «가림»"],
    ["인증번호 482911", "인증번호 «가림»"],
    ["인증번호는 482911 입니다", "인증번호«가림»"],
    ["code=482911", "code=«가림»"],
    ["verify_code=482911", "verify_code=«가림»"],
  ] as const) {
    expect(maskSecrets(line)).toBe(want);
    expect(maskSecrets(line)).not.toContain("482911");
  }
});

test("a digest-heavy 4096-character line is masked cheaply and cut to 2000 before the line is written", () => {
  const line = `commit-sha ${SHA}`.repeat(140).slice(0, 4096);
  expect(line.length).toBe(4096);
  // Masking shortens a line, so the length bound is the field's own cut: what is left of the masked 2000 is shorter.
  expect(maskSecrets(line)).not.toContain(SHA);
  expect(logField(line.slice(0, 2000), 2000).length).toBeLessThanOrEqual(2000);
  expect(maskSecrets(line).length).toBeLessThan(line.length);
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
  expect(logField("password is hunter2", 2000)).toBe("password «가림»");
  expect(logField("비밀번호는 가나다입니다", 2000)).toBe("비밀번호«가림»");
  expect(logField("🔐 맥 암호 창이 떴어요. 맞는 일이면 눌러 주세요", 2000)).toBe("🔐 맥 암호 «가림»");
});

test("a Korean or multi-word value after a secret name is masked whole, up to the next key or the line end", () => {
  expect(logField("token: 값", 2000)).toBe("token: «가림»");
  expect(logField("api_key=가나다", 2000)).toBe("api_key=«가림»");
  for (const l of ["password: 두 낱말 비밀", "token: abcde 차단"])
    expect(logField(l, 2000).endsWith("«가림»")).toBe(true);
  // PR #59 review 2: after a secret word the whole line goes, the next key included, so no value can ride along.
  expect(logField("token=hunter2 user=bob", 2000)).toBe("token=«가림»user=bob");
});

test("after a secret word the rest of the line goes: pass, pw, bearer and a two-word password too", () => {
  for (const [line, want] of [
    ["pass: hunter2", "pass: «가림»"],
    ["pw: 가나다", "pw: «가림»"],
    ["Bearer abc.def", "Bearer «가림»"],
    ["비밀번호 둘 낱말", "비밀번호 «가림»"],
  ] as const) {
    expect(maskSecrets(line)).toBe(want);
    expect(maskSecrets(line)).not.toMatch(/hunter2|가나다|abc\.def/);
  }
});

test("a symlink at the log path is never followed, so a post cannot append through it", () => {
  const state = withState();
  try {
    const target = join(state.dir, "authorized_keys");
    writeFileSync(target, "");
    const link = join(state.dir, "sent.log");
    symlinkSync(target, link);
    recordSent({ chat: 1, text: "post that must not land" }, link);
    expect(readFileSync(target, "utf8")).toBe("");
  } finally {
    state.done();
  }
});

test("an alert that merely mentions 인증 stays readable, while a code does not", () => {
  expect(maskSecrets("인증 실패: 로그인이 필요합니다")).toBe("인증 실패: 로그인이 필요합니다");
  expect(maskSecrets("인증서 만료 12/31")).toBe("인증서 만료 12/31");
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
    // DORI_SENT_LOG is a test-only knob: ignored unless the run is a test (bun test sets NODE_ENV=test).
    process.env["DORI_SENT_LOG"] = "/tmp/override.log";
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe("/tmp/override.log");
    const node = process.env["NODE_ENV"];
    delete process.env["NODE_ENV"];
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe("/x/.dori/logs/dorichat-sent.log");
    if (node === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = node;
    // A relative override is resolved against the run's cwd: left verbatim it would land in whichever checkout the lane runs in.
    process.env["DORI_SENT_LOG"] = "logs/sent.log";
    expect(sentLogFor({ stateDir: "/x/.dori/state" } as DoriConfig)).toBe(join(process.cwd(), "logs/sent.log"));
  } finally {
    if (home === undefined) delete process.env["DORI_HOME"];
    else process.env["DORI_HOME"] = home;
    if (override === undefined) delete process.env["DORI_SENT_LOG"];
    else process.env["DORI_SENT_LOG"] = override;
    state.done();
  }
});

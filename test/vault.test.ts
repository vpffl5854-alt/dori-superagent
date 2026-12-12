import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type Security,
  hasSecret,
  keychainVault,
  parseFindPassword,
  readSecretValue,
  SecretFileError,
  secretCandidates,
  vaultDir,
  vaultOff,
  SECURITY_LINE_MAX,
  writeSecret,
} from "../src/vault.ts";
import { keychainItems, vaultFiles, vaultNames } from "../src/vault-list.ts";

import { fakeSecurity } from "./vault-fake.ts";
const FAKE = "fake-token-1234";

test("the keychain is read before the file, and the file is the fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  writeFileSync(join(dir, "discord-token"), `${FAKE}-file\n`, { mode: 0o600 });
  expect(readSecretValue(dir, "discord-token", keychainVault(fakeSecurity(), "darwin"), dir)).toBe(`${FAKE}-file`);
  const stored = { "dori-discord-token": "from-keychain" };
  expect(readSecretValue(dir, "discord-token", keychainVault(fakeSecurity(stored), "darwin"), dir)).toBe(
    "from-keychain",
  );
  expect(readSecretValue(dir, "missing", keychainVault(fakeSecurity(), "darwin"), dir)).toBeUndefined();
  expect(readSecretValue(dir, "discord-token", keychainVault(fakeSecurity(stored), "linux"), dir)).toBe(`${FAKE}-file`);
});

test("a value goes only on security -i's stdin, never on argv; the 2 KB key fits as quoted text", () => {
  const stored: Record<string, string> = {};
  const security = fakeSecurity(stored);
  writeSecret(security, "cheapllm-key", FAKE);
  expect(stored["dori-cheapllm-key"]).toBe(FAKE);
  // On 2026-12-07 the 2 KB mac-password.key as hex overflowed security -i's 4 KB line (`unknown command "5657..."`);
  // printable text is quoted instead of hexed, so it fits, and quotes and backslashes come back as they went in.
  const big = JSON.stringify({ priv: "M".repeat(2000), q: 'a "b" \\c' });
  writeSecret(security, "mac-password.key", big);
  expect(stored["dori-mac-password.key"]).toBe(big);
  writeSecret(security, "multi", "line one\nline two");
  expect(stored["dori-multi"]).toBe("line one\nline two");
  expect(security.lines[2]).toContain(`-X ${Buffer.from("line one\nline two").toString("hex")}`);
  // bash's double quotes still expand $var and a backtick, so a JSON-looking secret must come back exactly as it went in
  // (2026-12-10 review).
  const dollar = JSON.stringify({ a: "$HOME", b: "$PATH", c: "`id`" });
  writeSecret(security, "dollar", dollar);
  expect(stored["dori-dollar"]).toBe(dollar);
  expect(security.calls).toEqual([]);
  expect(hasSecret(security, "cheapllm-key")).toBe(true);
  expect(hasSecret(security, "nope")).toBe(false);
  const argv = security.calls.join(" ");
  for (const v of [FAKE, big]) {
    expect(argv).not.toContain(v);
    expect(argv).not.toContain(Buffer.from(v).toString("hex"));
  }
  expect(() => writeSecret(security, "empty", "")).toThrow();
});

test("a value too long for the security -i line is refused, never moved to a command line", () => {
  const security = fakeSecurity();
  expect(() => writeSecret(security, "huge", "x".repeat(SECURITY_LINE_MAX))).toThrow("too long for security -i");
  expect(() => writeSecret(security, "huge", "\n".repeat(SECURITY_LINE_MAX / 2))).toThrow("not stored");
  expect(security.lines).toEqual([]);
  expect(security.calls).toEqual([]);
});

test("a -g answer is read as text or as the hex security uses for anything else", () => {
  expect(parseFindPassword(`password: "${FAKE}"\n`)).toBe(FAKE);
  expect(parseFindPassword(`password: 0x${Buffer.from("a\nb").toString("hex")}  "a\\012b"\n`)).toBe("a\nb");
  expect(parseFindPassword(`password: "${FAKE.replace("-", "\\134")}"\n`)).toBe(FAKE.replace("-", "\\"));
  expect(parseFindPassword("no password line")).toBeUndefined();
});

test("the keychain lists dori-* services and leaves other items alone", () => {
  const dump = [
    `keychain: "/x/login.keychain-db"`,
    `    0x00000007 <blob>="dori-discord-token"`,
    `    0x00000008 <blob>=<NULL>`,
    `    "acct"<blob>="dori"`,
    `    "desc"<blob>="a token"`,
    `    "svce"<blob>="dori-discord-token"`,
    `keychain: "/x/login.keychain-db"`,
    `    0x00000007 <blob>="com.apple.something"`,
    `    "acct"<blob>="dori"`,
    `    "svce"<blob>="com.apple.something"`,
    `keychain: "/x/login.keychain-db"`,
    `    0x00000007 <blob>="7B3C2F10-0A4D-4E5F-9A6B-1C2D3E4F5A6B"`,
    `    "acct"<blob>="dori"`,
    `    "svce"<blob>="7B3C2F10-0A4D-4E5F-9A6B-1C2D3E4F5A6B"`,
  ].join("\n");
  expect(keychainItems(dump)).toEqual([
    ["dori-discord-token", "dori"],
    ["com.apple.something", "dori"],
    ["7B3C2F10-0A4D-4E5F-9A6B-1C2D3E4F5A6B", "dori"],
  ]);
  const { names, unread } = vaultNames(fakeSecurity({ "dori-browser-bridge.token": "x", other: "y" }));
  expect(names).toEqual(["browser-bridge.token"]);
  expect(unread).toBe(0);
});

test("migrate sees regular files only, never a backup or a half-written temp", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  mkdirSync(join(dir, "nested"));
  for (const name of ["b-key", "a-key.bak-vault", "c.tmp", "youtube-token.json", "nested"])
    if (name !== "nested") writeFileSync(join(dir, name), "x");
  expect(vaultFiles(dir)).toEqual(["b-key", "youtube-token.json"]);
  expect(vaultFiles(join(dir, "absent"))).toEqual([]);
});

test("only the vault's own directory asks the keychain; another home's copy reads its own file", () => {
  const home = mkdtempSync(join(tmpdir(), "vault-home-"));
  const far = mkdtempSync(join(tmpdir(), "vault-far-"));
  writeFileSync(join(far, "discord-token"), `${FAKE}-far`, { mode: 0o600 });
  const security = fakeSecurity({ "dori-discord-token": "default-home-value" });
  expect(readSecretValue(far, "discord-token", keychainVault(security, "darwin"), home)).toBe(`${FAKE}-far`);
  expect(security.calls).toEqual([]);
  expect(readSecretValue(home, "discord-token", keychainVault(security, "darwin"), home)).toBe("default-home-value");
  expect(vaultDir({ DORI_VAULT_DIR: far })).toBe(far);
});

test("a keychain that holds the item but will not hand it over is never read as absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  const denied: Security = {
    call: () => ({ code: 51, out: "", err: "User interaction is not allowed." }),
    script: () => ({ code: 0, out: "", err: "" }),
  };
  expect(() => readSecretValue(dir, "mac-password.key", keychainVault(denied, "darwin"), dir)).toThrow(
    "the keychain did not hand over dori-mac-password.key (security exit 51)",
  );
  writeFileSync(join(dir, "mac-password.key"), `${FAKE}-file`, { mode: 0o600 });
  expect(readSecretValue(dir, "mac-password.key", keychainVault(denied, "darwin"), dir)).toBe(`${FAKE}-file`);
});

test("a file open to others or owned by someone else is refused, not read as a secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-guard-"));
  const file = join(dir, "discord-token");
  const vault = keychainVault(fakeSecurity(), "darwin");
  writeFileSync(file, FAKE, { mode: 0o644 });
  chmodSync(file, 0o644);
  expect(() => readSecretValue(dir, "discord-token", vault, dir)).toThrow(SecretFileError);
  expect(() => readSecretValue(dir, "discord-token", vault, dir)).toThrow("open to group or others (mode 644)");
  chmodSync(file, 0o640);
  expect(() => secretCandidates(file, vault, dir)).toThrow("mode 640");
  chmodSync(file, 0o600);
  expect(readSecretValue(dir, "discord-token", vault, dir)).toBe(FAKE);
});

test("a linked secret is refused like the shell check refuses it, and so is one this user cannot open", () => {
  const home = mkdtempSync(join(tmpdir(), "vault-link-"));
  const vault = keychainVault(fakeSecurity(), "darwin");
  writeFileSync(join(home, "real"), FAKE, { mode: 0o600 });
  symlinkSync(join(home, "real"), join(home, "discord-token"));
  symlinkSync(join(home, "absent"), join(home, "dangling"));
  for (const name of ["discord-token", "dangling"]) {
    expect(() => readSecretValue(home, name, vault, home)).toThrow(SecretFileError);
    expect(() => readSecretValue(home, name, vault, home)).toThrow("symbolic link");
  }
  writeFileSync(join(home, "locked"), FAKE);
  chmodSync(join(home, "locked"), 0o000);
  expect(readSecretValue(home, "locked", vault, home)).toBeUndefined();
});

test("DORI_VAULT=off, 0, false, no or unattended keeps reads to the files", () => {
  for (const v of ["off", "OFF", "0", "false", "no", "unattended", " Unattended "])
    expect(vaultOff({ DORI_VAULT: v })).toBe(true);
  for (const v of ["", "on", undefined]) expect(vaultOff({ DORI_VAULT: v })).toBe(false);
});

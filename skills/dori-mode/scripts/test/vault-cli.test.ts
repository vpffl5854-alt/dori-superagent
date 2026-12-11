import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { rig } from "./vault-cli-rig.ts";

const FAKE = "fake-value-9876";

test("migrate --dry-run names what it would move and moves nothing; migrate stores, then renames to .bak-vault", async () => {
  const r = rig();
  r.secret("discord-token", FAKE);
  r.secret("empty-key", "  \n");
  r.secret("youtube-token.json", '{"t":1}');

  const dry = await r.vault(["migrate", "--dry-run", "--outside", "/nonexistent"]);
  expect(dry.code).toBe(0);
  expect(dry.out).toContain(`VAULT_WOULD_STORE discord-token\t${FAKE.length} chars`);
  expect(dry.out).toMatch(/VAULT_(EMPTY empty-key\tleft in place|REFUSED empty-key\t.*chmod 600)/);
  expect(dry.out).toContain("VAULT_WOULD_STORE youtube-token.json\t7 chars");
  expect(dry.out).toContain("VAULT_DRY_RUN 2 of 3 would move");
  expect(dry.out).not.toContain(FAKE);
  expect(existsSync(join(r.secrets, "discord-token"))).toBe(true);
  expect(r.stored()).toEqual({});

  const migrated = await r.vault(["migrate", "--outside", "/nonexistent", "--keep", "empty-key,youtube-token.json"]);
  expect(migrated.code).toBe(0);
  expect(migrated.out).toContain("VAULT_STORED discord-token");
  expect(migrated.out).toContain("VAULT_KEEP empty-key");
  expect(migrated.out).toContain("VAULT_KEEP youtube-token.json");
  expect(migrated.out).toContain("VAULT_MIGRATED 1 of 3");
  expect(migrated.out).not.toContain(FAKE);
  expect(r.stored()).toEqual({ "dori-discord-token": FAKE });
  expect(existsSync(join(r.secrets, "discord-token"))).toBe(false);
  expect(readFileSync(join(r.secrets, "discord-token.bak-vault"), "utf8")).toBe(FAKE);
  expect(existsSync(join(r.secrets, "youtube-token.json"))).toBe(true);
});

test("a file that a script outside this repo opens stays where it is, and the script is named", async () => {
  const r = rig();
  r.secret("discord-token", FAKE);
  r.secret("instinct-token", `${FAKE}-2`);
  mkdirSync(join(r.home, "bin"), { recursive: true });
  writeFileSync(join(r.home, "bin", "discord-verify-once"), "cat $HOME/.dori-superagent/secrets/discord-token\n");

  const dry = await r.vault(["migrate", "--dry-run"]);
  expect(dry.out).toContain("VAULT_STAY discord-token\tread by");
  expect(dry.out).toContain("discord-verify-once");
  expect(dry.out).toContain("VAULT_WOULD_STORE instinct-token");

  const done = await r.vault(["migrate"]);
  expect(done.out).toContain("VAULT_MIGRATED 1 of 2");
  expect(existsSync(join(r.secrets, "discord-token"))).toBe(true);
  expect(existsSync(join(r.secrets, "instinct-token.bak-vault"))).toBe(true);
  expect(r.stored()).toEqual({ "dori-instinct-token": `${FAKE}-2` });
});

test("after a migrate the keychain answers for get and list, and the .bak-vault is never read as a secret", async () => {
  const r = rig();
  r.secret("instinct-token", FAKE);
  expect((await r.vault(["migrate", "--outside", "/nonexistent"])).code).toBe(0);

  const got = await r.vault(["get", "instinct-token"]);
  expect(got.code).toBe(0);
  expect(got.out).toBe(`${FAKE}\n`);
  expect(got.err).toBe("");

  const list = await r.vault(["list"]);
  expect(list.out).toContain("instinct-token\tkeychain");
  expect(list.out).toContain("VAULT_LIST 1 keychain, 0 file");
  expect(list.out).not.toContain(FAKE);

  const missing = await r.vault(["get", "nope"]);
  expect(missing.code).toBe(1);
  expect(missing.err).toContain('no secret "nope"');
});

test("a 0644 token is turned to 0600 and moved, never left on disk for others to read, and a refused one says why", async () => {
  const r = rig();
  writeFileSync(join(r.secrets, "cheapllm-key"), FAKE);
  chmodSync(join(r.secrets, "cheapllm-key"), 0o644);
  r.secret("instinct-token", `${FAKE}-2`);
  symlinkSync(join(r.secrets, "instinct-token"), join(r.secrets, "linked-token"));

  const dry = await r.vault(["migrate", "--dry-run", "--outside", "/nonexistent"]);
  expect(dry.out).toMatch(
    /VAULT_(WOULD_STORE cheapllm-key\t15 chars\tchmod 600|REFUSED cheapllm-key\t.*mode 644.*chmod 600)/,
  );
  expect(dry.out).toMatch(/VAULT_REFUSED linked-token\t.*symbolic link.*left in place/);
  expect(dry.out).toMatch(/VAULT_DRY_RUN [12] of 3 would move/);

  const done = await r.vault(["migrate", "--outside", "/nonexistent"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain("VAULT_STORED cheapllm-key");
  expect(done.out).toContain("VAULT_STORED instinct-token");
  expect(r.stored()).toEqual({ "dori-cheapllm-key": FAKE, "dori-instinct-token": `${FAKE}-2` });
  expect(existsSync(join(r.secrets, "cheapllm-key"))).toBe(false);
});

test("set writes the keychain and get reads it back; a name that could reach a command line is refused", async () => {
  const r = rig();
  const set = await r.vault(["set", "cheapllm-key", "--value", FAKE]);
  expect(set.code).toBe(0);
  expect(set.out).toBe("VAULT_SET dori-cheapllm-key\n");
  expect(r.stored()).toEqual({ "dori-cheapllm-key": FAKE });
  const calls = readFileSync(join(r.sys, "calls.log"), "utf8");
  expect(calls).toContain("script add-generic-password -U -a dori -s dori-cheapllm-key -T /usr/bin/security -w ");
  expect(calls).not.toContain("call add-generic-password");
  expect((await r.vault(["get", "cheapllm-key"])).out).toBe(`${FAKE}\n`);

  for (const bad of ["a b", "-x", "a;rm", ""]) expect((await r.vault(["get", bad])).code).toBe(1);
});

test("a file locked to mode 000 is named and left alone; the rest of the migrate goes on", async () => {
  const r = rig();
  r.secret("cheapllm-key", FAKE);
  r.secret("instinct-token", `${FAKE}-locked`);
  chmodSync(join(r.secrets, "instinct-token"), 0o000);

  const dry = await r.vault(["migrate", "--dry-run", "--outside", "/nonexistent"]);
  expect(dry.code).toBe(0);
  expect(dry.out).toMatch(
    /VAULT_(LOCKED instinct-token\tnot readable, left in place|REFUSED instinct-token\t.*chmod 600)/,
  );
  expect(dry.out).toContain("VAULT_DRY_RUN 1 of 2 would move");

  const done = await r.vault(["migrate", "--outside", "/nonexistent"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain("VAULT_MIGRATED 1 of 2");
  expect(r.stored()).toEqual({ "dori-cheapllm-key": FAKE });
  expect(existsSync(join(r.secrets, "instinct-token"))).toBe(true);
  chmodSync(join(r.secrets, "instinct-token"), 0o600);
});

test("a value the keychain does not read back as stored leaves the file where it is", async () => {
  const r = rig();
  r.secret("cheapllm-key", FAKE);
  const done = await r.vault(["migrate", "--outside", "/nonexistent"], ["FAKE_SYS_DROP=1"]);
  expect(done.code).toBe(1);
  expect(done.err).toContain("dori-cheapllm-key did not read back as stored");
  expect(done.err).not.toContain(FAKE);
  expect(readFileSync(join(r.secrets, "cheapllm-key"), "utf8")).toBe(FAKE);
  expect(existsSync(join(r.secrets, "cheapllm-key.bak-vault"))).toBe(false);
});

test("migrate refuses a secrets directory that is not the vault's own", async () => {
  const r = rig();
  r.secret("cheapllm-key", FAKE);
  const done = await r.vault(["migrate"], [`DORI_VAULT_DIR=${join(r.home, "elsewhere")}`]);
  expect(done.code).toBe(1);
  expect(done.err).toContain("is not the vault's directory");
  expect(existsSync(join(r.secrets, "cheapllm-key"))).toBe(true);
  expect(r.stored()).toEqual({});
});

test("a value already in the keychain is only renamed; a different one is never overwritten", async () => {
  const r = rig();
  r.secret("cheapllm-key", FAKE);
  r.secret("browser-hand.token", `${FAKE}-old`);
  r.put("dori-cheapllm-key", FAKE);
  r.put("dori-browser-hand.token", `${FAKE}-new`);

  const dry = await r.vault(["migrate", "--dry-run", "--outside", "/nonexistent"]);
  expect(dry.out).toContain("VAULT_WOULD_RENAME cheapllm-key\talready in the keychain with this value");
  expect(dry.out).toContain("VAULT_CONFLICT browser-hand.token\tthe keychain holds a different value");
  expect(dry.out).toContain("VAULT_DRY_RUN 1 of 2 would move");

  const done = await r.vault(["migrate", "--outside", "/nonexistent"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain("VAULT_ALREADY cheapllm-key");
  expect(done.out).toContain("VAULT_MIGRATED 1 of 2");
  expect(done.out).not.toContain(FAKE);
  expect(existsSync(join(r.secrets, "cheapllm-key.bak-vault"))).toBe(true);
  expect(readFileSync(join(r.secrets, "browser-hand.token"), "utf8")).toBe(`${FAKE}-old`);
  expect(r.stored()["dori-browser-hand.token"]).toBe(`${FAKE}-new`);
  expect(readFileSync(join(r.sys, "calls.log"), "utf8")).not.toContain("call add-generic-password");
});

test("a store security refuses fails the command and leaves the file in place", async () => {
  const r = rig();
  r.secret("cheapllm-key", FAKE);
  const set = await r.vault(["set", "cheapllm-key", "--value", FAKE], ["FAKE_SYS_FAIL=1"]);
  expect(set.code).not.toBe(0);
  expect(set.err).toContain("security could not store dori-cheapllm-key");
  expect(set.err).not.toContain(FAKE);
  const done = await r.vault(["migrate", "--outside", "/nonexistent"], ["FAKE_SYS_FAIL=1"]);
  expect(done.code).not.toBe(0);
  expect(existsSync(join(r.secrets, "cheapllm-key"))).toBe(true);
  expect(r.stored()).toEqual({});
});

test("migrate moves a 2 KB key whole through security -i's stdin; nothing reaches a command line", async () => {
  const r = rig();
  const key = JSON.stringify({ kty: "RSA", d: "M".repeat(1990), q: 'a "b" \\c' });
  r.secret("mac-password.key", key);
  const done = await r.vault(["migrate", "--outside", "/nonexistent"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain("VAULT_MIGRATED 1 of 1");
  expect(r.stored()).toEqual({ "dori-mac-password.key": key });
  const argv = readFileSync(join(r.sys, "calls.log"), "utf8")
    .split("\n")
    .filter((l) => l.startsWith("call "))
    .join("\n");
  expect(argv).not.toContain("M".repeat(100));
  expect(argv).not.toContain(Buffer.from("M".repeat(100)).toString("hex"));
});

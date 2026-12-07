import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  cachedVault,
  type Ran,
  type Security,
  hasSecret,
  keychainVault,
  parseFindPassword,
  readSecretPath,
  readSecretValue,
  vaultDir,
  vaultOff,
  writeSecret,
  writeSecretOnce,
} from "../src/vault.ts";
import { keychainItems, vaultFiles, vaultNames } from "../src/vault-list.ts";

const FAKE = "fake-token-1234";

/** A recorder standing in for `security`: values by service, every line it was given. */
const fakeSecurity = (
  stored: Record<string, string> = {},
): Security & { readonly lines: string[]; readonly calls: string[] } => {
  const lines: string[] = [];
  const calls: string[] = [];
  return {
    lines,
    calls,
    call: (args) => {
      calls.push(args.join(" "));
      if (args[0] === "find-generic-password") {
        const service = args[args.indexOf("-s") + 1] ?? "";
        const value = stored[service];
        if (value === undefined) return { code: 44, out: "", err: "The specified item could not be found" } as Ran;
        const quoted = /^[\x20-\x7e]*$/.test(value)
          ? `"${value}"`
          : `0x${Buffer.from(value).toString("hex").toUpperCase()}  "x"`;
        return { code: 0, out: args.includes("-g") ? "" : `${value}\n`, err: `password: ${quoted}\n` } as Ran;
      }
      const dump = Object.entries(stored)
        .map(
          ([service]) => `keychain: "/x/login.keychain-db"\n    "svce"<blob>="${service}"\n    "acct"<blob>="dori"\n`,
        )
        .join("");
      return { code: 0, out: dump, err: "" } as Ran;
    },
    script: (text) => {
      lines.push(text);
      const add = text.match(/add-generic-password -U -a dori -s (\S+) -X ([0-9a-f]*)/);
      if (!add) return { code: 1, out: "", err: "bad line" } as Ran;
      stored[add[1] ?? ""] = Buffer.from(add[2] ?? "", "hex").toString("utf8");
      return { code: 0, out: "", err: "" } as Ran;
    },
  };
};

test("the keychain is read before the file, and the file is the fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  writeFileSync(join(dir, "discord-token"), `${FAKE}-file\n`);
  expect(readSecretValue(dir, "discord-token", keychainVault(fakeSecurity(), "darwin"), dir)).toBe(`${FAKE}-file`);
  const stored = { "dori-discord-token": "from-keychain" };
  expect(readSecretValue(dir, "discord-token", keychainVault(fakeSecurity(stored), "darwin"), dir)).toBe(
    "from-keychain",
  );
  expect(readSecretValue(dir, "missing", keychainVault(fakeSecurity(), "darwin"), dir)).toBeUndefined();
  expect(readSecretValue(dir, "discord-token", keychainVault(fakeSecurity(stored), "linux"), dir)).toBe(`${FAKE}-file`);
});

test("a value goes to security -i as hex on stdin, never on a command line", () => {
  const stored: Record<string, string> = {};
  const security = fakeSecurity(stored);
  writeSecret(security, "cheapllm-key", FAKE);
  expect(stored["dori-cheapllm-key"]).toBe(FAKE);
  expect(security.lines).toHaveLength(1);
  expect(security.lines[0]).toContain(`-X ${Buffer.from(FAKE).toString("hex")}`);
  expect(security.calls).toEqual([]);
  expect(hasSecret(security, "cheapllm-key")).toBe(true);
  expect(hasSecret(security, "nope")).toBe(false);
  expect(() => writeSecret(security, "empty", "")).toThrow();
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
  writeFileSync(join(far, "discord-token"), `${FAKE}-far`);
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
  writeFileSync(join(dir, "mac-password.key"), `${FAKE}-file`);
  expect(readSecretValue(dir, "mac-password.key", keychainVault(denied, "darwin"), dir)).toBe(`${FAKE}-file`);
});

test("DORI_VAULT=off, 0, false or no keeps reads to the files", () => {
  for (const v of ["off", "OFF", "0", "false", "no"]) expect(vaultOff({ DORI_VAULT: v })).toBe(true);
  for (const v of ["", "on", undefined]) expect(vaultOff({ DORI_VAULT: v })).toBe(false);
});

test("a found value is kept for the ttl, a miss is asked again, and a rotated value shows after the ttl", () => {
  let t = 0;
  const stored: Record<string, string> = { "dori-a": "one" };
  const security = fakeSecurity(stored);
  const vault = cachedVault(keychainVault(security, "darwin"), 60_000, () => t);
  expect(vault.get("dori-a")).toBe("one");
  stored["dori-a"] = "two";
  t = 59_000;
  expect(vault.get("dori-a")).toBe("one");
  t = 60_000;
  expect(vault.get("dori-a")).toBe("two");
  expect(vault.get("dori-b")).toBeUndefined();
  stored["dori-b"] = "late";
  expect(vault.get("dori-b")).toBe("late");
  expect(security.calls.filter((c) => c.includes("dori-a"))).toHaveLength(2);
});

test("a name that could break the security -i line is refused before anything is sent", () => {
  const security = fakeSecurity();
  for (const bad of ["a b", "a\nb", "-x", "", "a;b"]) expect(() => writeSecret(security, bad, FAKE)).toThrow();
  expect(security.lines).toEqual([]);
});

test("a token file named by any path is that same file (the live-eval discordTokenFile setting)", () => {
  const home = mkdtempSync(join(tmpdir(), "vault-home-"));
  const far = mkdtempSync(join(tmpdir(), "vault-far-"));
  writeFileSync(join(far, "tok"), `${FAKE}-custom\n`);
  const security = fakeSecurity({ "dori-tok": "keychain-value" });
  expect(readSecretPath(join(far, "tok"), keychainVault(security, "darwin"), home)).toBe(`${FAKE}-custom`);
  expect(security.calls).toEqual([]);
  writeFileSync(join(home, "tok"), "stale-file");
  expect(readSecretPath(join(home, "tok"), keychainVault(security, "darwin"), home)).toBe("keychain-value");
});

test("names that share a beginning are separate items: security -s matches the whole service", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  const stored = {
    "dori-discord-token": "a",
    "dori-discord-insta-token": "b",
    "dori-browser-bridge.token": "c",
    "dori-browser-hand.token": "d",
  };
  const vault = keychainVault(fakeSecurity(stored), "darwin");
  expect(readSecretValue(dir, "discord-token", vault, dir)).toBe("a");
  expect(readSecretValue(dir, "discord-insta-token", vault, dir)).toBe("b");
  expect(readSecretValue(dir, "browser-bridge.token", vault, dir)).toBe("c");
  expect(readSecretValue(dir, "browser-hand.token", vault, dir)).toBe("d");
  expect(readSecretValue(dir, "instinct-token", vault, dir)).toBeUndefined();
});

test("a new secret file is made once: a second first run keeps the first value", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  const f = join(dir, "sub", "browser-bridge.token");
  expect(writeSecretOnce(f, "first")).toBe(true);
  expect(writeSecretOnce(f, "second")).toBe(false);
  expect(readFileSync(f, "utf8")).toBe("first");
  expect(statSync(f).mode & 0o777).toBe(0o600);
});

test("security -g's real stderr (macOS, captured with fake values) parses, quoted and hex, at column 0 or indented", () => {
  // Captured 2026-12-07 on this Mac: `security find-generic-password -a dori -s dori-fmt-selftest -g 2>&1 >/dev/null`.
  const quoted =
    'keychain: "/Users/x/Library/Keychains/login.keychain-db"\nclass: "genp"\nattributes:\n    "svce"<blob>="dori-fmt-selftest"\npassword: "fake-abc"\n';
  const hex = 'password: 0x66616B6501EAB080  "fake\\001\\352\\260\\200"\n';
  expect(parseFindPassword(quoted)).toBe("fake-abc");
  expect(parseFindPassword(hex)).toBe("fake\u0001가");
  expect(parseFindPassword('    password: "fake-abc"\n')).toBe("fake-abc");
  expect(parseFindPassword(`    ${hex}`)).toBe("fake\u0001가");
});

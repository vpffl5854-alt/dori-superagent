import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  cachedVault,
  type Security,
  keychainVault,
  parseFindPassword,
  readSecretPath,
  readSecretValue,
  secretCandidates,
  writeSecret,
  writeSecretOnce,
} from "../src/vault.ts";
import { keychainItems, vaultNames } from "../src/vault-list.ts";

import { fakeSecurity } from "./vault-fake.ts";
const FAKE = "fake-token-1234";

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
  expect(security.calls).toEqual([]);
});

test("a token file named by any path is that same file (the live-eval discordTokenFile setting)", () => {
  const home = mkdtempSync(join(tmpdir(), "vault-home-"));
  const far = mkdtempSync(join(tmpdir(), "vault-far-"));
  writeFileSync(join(far, "tok"), `${FAKE}-custom\n`, { mode: 0o600 });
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

test("a refused keychain read backs off and recovers, never for good: an unlock is noticed without a restart", () => {
  // A locked login keychain does not answer with a code: security waits (107 s measured 2026-12-12, killed by hand), so
  // realSecurity's timeout kills it and the read is the refusal it reports (127). #42 LOW 2 is that wait returning every
  // ttl; the fix must not leave a daemon that never asks again once its screen was briefly locked.
  let t = 0;
  let asked = 0;
  let locked = true;
  const keychain: Security = {
    call: () => {
      asked += 1;
      return locked ? { code: 127, out: "", err: "" } : { code: 0, out: "", err: 'password: "now-unlocked"\n' };
    },
    script: () => ({ code: 0, out: "", err: "" }),
  };
  const vault = cachedVault(keychainVault(keychain, "darwin"), 60_000, () => t);
  const read = () => {
    try {
      return vault.get("dori-a");
    } catch {
      return "refused";
    }
  };
  // after a refusal at `from`, ticks a second at a time until the vault asks the keychain again
  const waitAfter = (from: number): number => {
    t = from;
    for (let step = 0; step < 600_000; step++) {
      const before = asked;
      read();
      if (asked > before) return t - from;
      t += 1_000;
    }
    throw new Error("the vault never asked the keychain again");
  };
  expect(read()).toBe("refused");
  // Within the ttl the refusal is reused: one wait, not one per read, and the unlocked screen is not noticed yet.
  locked = false;
  t = 59_000;
  expect(read()).toBe("refused");
  expect(asked).toBe(1);
  // Past the ttl it asks again (backoff step one is the ttl), and the screen is unlocked: the value comes back.
  t = 60_000;
  expect(read()).toBe("now-unlocked");
  expect(asked).toBe(2);
  // Back to locked: refusals are told again after 60s, 2m, 4m, 8m, 16m, then never past the 30-minute cap.
  locked = true;
  const waits: number[] = [];
  // The value read clears the backoff: the first refusal (when the value expires) is told again after one ttl.
  expect(waitAfter(120_000)).toBe(0);
  t += 1;
  waits.push(waitAfter(t));
  for (let i = 1; i < 6; i++) {
    const from = t;
    waits.push(waitAfter(from));
    t = from + waits[i]!;
  }
  expect(waits).toEqual([60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000]);
  expect(waits.at(-1)).toBeLessThanOrEqual(30 * 60_000);
});

test("a cached refusal never hides the file: readSecretValue falls back to it on both reads", () => {
  // readSecretValue throws when the keychain refuses and there is no file; with a file it must answer from the file, even
  // through the cache, and the refusal is reused (asked stays 1) instead of waiting again.
  let asked = 0;
  const refused: Security = {
    call: () => {
      asked += 1;
      return { code: 127, out: "", err: "" };
    },
    script: () => ({ code: 0, out: "", err: "" }),
  };
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  writeFileSync(join(dir, "browser-bridge.token"), "from-the-file\n", { mode: 0o600 });
  const vault = cachedVault(keychainVault(refused, "darwin"), 60_000);
  expect(readSecretValue(dir, "browser-bridge.token", vault, dir)).toBe("from-the-file");
  expect(readSecretValue(dir, "browser-bridge.token", vault, dir)).toBe("from-the-file");
  expect(asked).toBe(1);
});

test("a refusal for one service does not block another: the cache is per service", () => {
  let asked = 0;
  const halfBroken: Security = {
    call: (args) => {
      asked += 1;
      return args.includes("dori-broken")
        ? { code: 127, out: "", err: "" }
        : { code: 0, out: "", err: 'password: "fine"\n' };
    },
    script: () => ({ code: 0, out: "", err: "" }),
  };
  const vault = cachedVault(keychainVault(halfBroken, "darwin"), 60_000);
  expect(() => vault.get("dori-broken")).toThrow("security exit 127");
  expect(vault.get("dori-fine")).toBe("fine");
  expect(() => vault.get("dori-broken")).toThrow("security exit 127");
  expect(asked).toBe(2);
});

test("an answer that cannot be read is a refusal, never a miss: no caller mints a token the keychain holds", () => {
  // Exit 0 with no password line is not "absent": readSecretValue's contract is to throw there, so browser-bridge and the
  // sealed page key never issue a new token in its place while the item is still in the keychain.
  const unreadable: Security = {
    call: () => ({ code: 0, out: "", err: "" }),
    script: () => ({ code: 0, out: "", err: "" }),
  };
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  // Through the cache every production read goes through: both reads refuse, and the second one waits on nothing.
  const vault = cachedVault(keychainVault(unreadable, "darwin"), 60_000);
  expect(() => readSecretValue(dir, "a", vault, dir)).toThrow("security exit 0");
  expect(() => readSecretValue(dir, "a", vault, dir)).toThrow("security exit 0");
});

test("the Cue guard's candidates are the file and the keychain both; a refused keychain still leaves the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  writeFileSync(join(dir, "discord-token"), "file-value");
  chmodSync(join(dir, "discord-token"), 0o600);
  const both = keychainVault(fakeSecurity({ "dori-discord-token": "keychain-value" }), "darwin");
  expect(secretCandidates(join(dir, "discord-token"), both, dir).sort()).toEqual(["file-value", "keychain-value"]);
  const denied: Security = {
    call: () => ({ code: 51, out: "", err: "" }),
    script: () => ({ code: 0, out: "", err: "" }),
  };
  expect(secretCandidates(join(dir, "discord-token"), keychainVault(denied, "darwin"), dir)).toEqual(["file-value"]);
  expect(secretCandidates(join(dir, "nope"), both, dir)).toEqual([]);
});

test("list reads only service and account: a dump with a password line never yields the value", () => {
  const dump = [
    'keychain: "/x/login.keychain-db"',
    '    "acct"<blob>="dori"',
    '    "svce"<blob>="dori-cheapllm-key"',
    `password: "${FAKE}"`,
    `data:\n"${FAKE}"`,
  ].join("\n");
  const security: Security = {
    call: () => ({ code: 0, out: dump, err: "" }),
    script: () => ({ code: 0, out: "", err: "" }),
  };
  const listed = vaultNames(security);
  expect(listed.names).toEqual(["cheapllm-key"]);
  expect(JSON.stringify(listed)).not.toContain(FAKE);
  expect(JSON.stringify(keychainItems(dump))).not.toContain(FAKE);
});

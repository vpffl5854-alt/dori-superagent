/** The page round trip: the Mac's key, what Telegram sends back, and nothing else in the clear. */
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";

import { openSealed, pageUrl, parseSealed, publicKey } from "../src/mac-password.ts";
import { cfg, seal } from "./mac-password.test.ts";

test("the page seals with the Mac's public key and only this Mac opens it; the key file is the owner's alone", async () => {
  const c = cfg();
  const pub = await publicKey(c);
  expect(await publicKey(c)).toBe(pub);
  expect(statSync(join(c.stateDir, "..", "secrets", "mac-password.key")).mode & 0o777).toBe(0o600);
  const body = { id: "abc123", n: "nonce", pw: "fake1234" };
  expect(await openSealed(c, await seal(pub, body))).toEqual(body);
  await expect(openSealed(cfg(), await seal(pub, body))).rejects.toThrow();
});

test("what comes back through Telegram is a request id and sealed text, nothing else", () => {
  expect(parseSealed('{"id":"mmx6abc","c":"QUJD"}')).toEqual({ id: "mmx6abc", c: "QUJD" });
  expect(parseSealed('{"id":"../../x","c":"QUJD"}')).toBeUndefined();
  expect(parseSealed("fake1234")).toBeUndefined();
  expect(parseSealed(undefined)).toBeUndefined();
  expect(pageUrl("https://p/pw", "id1", "n1", "K")).toBe("https://p/pw#id=id1&n=n1&k=K");
});

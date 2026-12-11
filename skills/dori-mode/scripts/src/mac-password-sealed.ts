/**
 * The sealed page round trip of the Mac password (mac-password.ts): the Mac's key pair, what the page sends back through
 * 도리방, and the file the sealed text waits in. Kept apart so each file stays under the 250-line cap.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readSecretValue, writeSecretOnce } from "../../../../src/vault.ts";
import type { DoriConfig } from "./config.ts";
import { macDir } from "./mac-jobs.ts";

export const PAGE = "https://doritalk.lsh5854.workers.dev/pw";
const RSA = { name: "RSA-OAEP", hash: "SHA-256" } as const;
export const b64u = (b: ArrayBuffer | Uint8Array): string => Buffer.from(b as ArrayBuffer).toString("base64url");

const KEY_NAME = "mac-password.key";
const keyFile = (config: DoriConfig): string => join(dirname(config.stateDir), "secrets", KEY_NAME);
/** The Mac's key pair: keychain `dori-mac-password.key` first, else the 0600 file. */
const readKey = (config: DoriConfig): string => {
  const value = readSecretValue(dirname(keyFile(config)), KEY_NAME);
  if (!value) throw new Error(`no Mac password key (keychain dori-${KEY_NAME}, or ${keyFile(config)})`);
  return value;
};

/** The Mac's key pair, made once: the private half in a 0600 file next to the other secrets, the public half returned. */
export const publicKey = async (config: DoriConfig): Promise<string> => {
  const f = keyFile(config);
  if (!readSecretValue(dirname(f), KEY_NAME)) {
    const k = await crypto.subtle.generateKey(
      { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["encrypt", "decrypt"],
    );
    const pair = {
      priv: b64u(await crypto.subtle.exportKey("pkcs8", k.privateKey)),
      pub: b64u(await crypto.subtle.exportKey("spki", k.publicKey)),
    };
    writeSecretOnce(f, JSON.stringify(pair));
  }
  return (JSON.parse(readKey(config)) as { pub: string }).pub;
};

export const openSealed = async (
  config: DoriConfig,
  sealed: string,
): Promise<{ id?: string; n?: string; pw?: string }> => {
  const { priv } = JSON.parse(readKey(config)) as { priv: string };
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(priv, "base64url"), RSA, false, ["decrypt"]);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(RSA, key, Buffer.from(sealed, "base64"))));
};

/** What the page sends back through Telegram: the request id in the clear, the rest sealed. */
export const parseSealed = (data: string | undefined): { id: string; c: string } | undefined => {
  try {
    const d = JSON.parse(data ?? "") as { id?: unknown; c?: unknown };
    return typeof d.id === "string" && /^[a-z0-9]{6,20}$/.test(d.id) && typeof d.c === "string" && d.c.length < 2000
      ? { id: d.id, c: d.c }
      : undefined;
  } catch {
    return undefined;
  }
};
export const inbox = (config: DoriConfig, id: string): string => {
  mkdirSync(macDir(config, "password"), { recursive: true, mode: 0o700 });
  return macDir(config, "password", id);
};
/** 도리방's listener drops the sealed text here for the task that asked (only the owner's message counts). */
export const keepSealed = (config: DoriConfig, s: { id: string; c: string }): void =>
  writeFileSync(inbox(config, s.id), s.c, { mode: 0o600 });

export const pageUrl = (base: string, id: string, n: string, pub: string): string => `${base}#id=${id}&n=${n}&k=${pub}`;

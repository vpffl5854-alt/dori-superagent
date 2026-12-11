import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run } from "../src/run.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

/** A stand-in `security` (node): generic passwords in $FAKE_SYS_HOME/db.json, every invocation appended to calls.log. */
const securityScript = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const home = process.env.FAKE_SYS_HOME;
const db = path.join(home, "db.json");
const load = () => (fs.existsSync(db) ? JSON.parse(fs.readFileSync(db, "utf8")) : {});
const save = (d) => fs.writeFileSync(db, JSON.stringify(d));
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(path.join(home, "calls.log"), line + "\n");
if (args[0] === "-i") {
  const line = fs.readFileSync(0, "utf8").split("\n")[0];
  log("script " + line);
  // Like the real reader: past its 4 KB line buffer the tail runs as a command and fails.
  if (line.length > 4095) { console.error('security: unknown command "5657"'); process.exit(1); }
  if (process.env.FAKE_SYS_FAIL) { console.error("security: SecKeychainItemCreateFromContent: write failed"); process.exit(1); }
  const m = /^add-generic-password -U -a (\S+) -s (\S+) -T \/usr\/bin\/security (?:-X ([0-9a-f]*)|-w "((?:[^"\\]|\\.)*)")$/.exec(line);
  if (!m) process.exit(1);
  const value = m[3] !== undefined ? Buffer.from(m[3], "hex").toString("utf8") : m[4].replace(/\\(.)/g, "$1");
  if (!process.env.FAKE_SYS_DROP) { const d = load(); d[m[2]] = { acct: m[1], value }; save(d); }
  process.exit(0);
}
log("call " + args.join(" "));
if (args[0] === "add-generic-password") { console.error("a value never goes on argv"); process.exit(1); }
const svce = args[args.indexOf("-s") + 1];
const acct = args[args.indexOf("-a") + 1];
if (args[0] === "find-generic-password") {
  const e = load()[svce];
  if (!e || (acct && e.acct !== acct)) { console.error("The specified item could not be found."); process.exit(44); }
  if (args.includes("-g")) console.error('password: "' + e.value + '"');
  else process.stdout.write(e.value + "\n");
  process.exit(0);
}
if (args[0] === "dump-keychain") {
  for (const [s, e] of Object.entries(load()))
    console.log('keychain: "/fake/login.keychain-db"\n    "svce"<blob>="' + s + '"\n    "acct"<blob>="' + e.acct + '"');
  process.exit(0);
}
process.exit(1);
`;

export const rig = () => {
  const home = mkdtempSync(join(tmpdir(), "vault-cli-"));
  const sys = join(home, "sys");
  const bin = join(sys, "bin");
  const secrets = join(home, "secrets");
  mkdirSync(bin, { recursive: true });
  mkdirSync(secrets, { recursive: true });
  const security = join(bin, "security");
  writeFileSync(security, securityScript);
  chmodSync(security, 0o755);
  writeFileSync(join(home, "config.json"), JSON.stringify({ stateDir: join(home, "state"), hooks: {} }));
  const env = [
    `PATH=${bin}:${process.env["PATH"] ?? ""}`,
    `FAKE_SYS_HOME=${sys}`,
    `DORI_CONFIG=${join(home, "config.json")}`,
    `DORI_HOME=${home}`,
    `DORI_VAULT_DIR=${secrets}`,
    "DORI_VAULT=",
  ];
  const vault = async (args: string[], extra: string[] = []) =>
    run(["env", ...env, ...extra, process.execPath, cli, "vault", ...args], {
      timeoutMs: 20_000,
      preserveOutput: true,
    });
  const stored = (): Record<string, string> => {
    const file = join(sys, "db.json");
    if (!existsSync(file)) return {};
    const db = JSON.parse(readFileSync(file, "utf8")) as Record<string, { value: string }>;
    return Object.fromEntries(Object.entries(db).map(([k, v]) => [k, v.value]));
  };
  const put = (service: string, value: string): void =>
    writeFileSync(
      join(sys, "db.json"),
      JSON.stringify({
        ...JSON.parse(existsSync(join(sys, "db.json")) ? readFileSync(join(sys, "db.json"), "utf8") : "{}"),
        [service]: { acct: "dori", value },
      }),
    );
  /** A secrets file as it is meant to be: readable by this user, 0600, so the permission check (`src/secret-file.ts`) reads it. */
  const secret = (name: string, value: string): void => writeFileSync(join(secrets, name), value, { mode: 0o600 });
  return { home, secrets, sys, vault, stored, put, secret };
};

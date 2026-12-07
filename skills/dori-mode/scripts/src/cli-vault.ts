/** dori vault get|set|list|migrate: the Mac keychain as dori's one place for secrets (src/vault.ts). */
import { existsSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type Security,
  hasSecret,
  keychainVault,
  readSecretValue,
  realSecurity,
  vaultFiles,
  vaultDir,
  vaultNames,
  writeSecret,
} from "../../../../src/vault.ts";
import { type Command, die } from "./cli-context.ts";
import type { DoriConfig } from "./config.ts";

/** The secrets directory next to the state dir (`~/.dori-superagent/state` -> `~/.dori-superagent/secrets`). */
export const secretsDir = (stateDir: string): string => join(dirname(stateDir), "secrets");

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const checkName = (raw: string | undefined): string => {
  const name = raw?.trim() ?? "";
  return NAME.test(name) ? name : die("--name must be 1-64 characters of letters, digits, dot, dash or underscore");
};

async function* stdinLines(): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of Bun.stdin.stream()) {
    rest += decoder.decode(chunk, { stream: true });
    while (rest.includes("\n")) {
      const at = rest.indexOf("\n");
      yield rest.slice(0, at).replace(/\r$/, "");
      rest = rest.slice(at + 1);
    }
  }
  rest += decoder.decode();
  if (rest) yield rest.replace(/\r$/, "");
}

/** The new value: `--value V`, or `--value -` / no `--value` reads stdin's first line (a pipe never lands in a log). */
export const valueIn = async (value: string | undefined): Promise<string> => {
  if (value !== undefined && value !== "-") return value || die("a vault value cannot be empty");
  for await (const line of stdinLines()) return line || die("the value on stdin is empty");
  return die("no value on stdin");
};

/** Which scripts outside this repo open a `secrets/<name>`, so migrate does not strand a file they still read. */
export const outsideReaders = (dirs: readonly string[]): Record<string, string[]> => {
  const found: Record<string, string[]> = {};
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      let text: string;
      try {
        text = readFileSync(join(dir, file.name), "utf8");
      } catch {
        continue;
      }
      for (const match of text.matchAll(/secrets\/([A-Za-z0-9._-]+)/g)) {
        const name = match[1] ?? "";
        found[name] = [...(found[name] ?? []), join(dir, file.name)];
      }
    }
  }
  return found;
};

export type Plan = {
  readonly name: string;
  readonly path: string;
  readonly action: "store" | "keep" | "stay" | "empty" | "locked";
  readonly readers: readonly string[];
};

/** The file's trimmed text, or undefined when this user may not read it (a token locked to mode 000 on purpose). */
const readable = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return undefined;
  }
};

/** What migrate would do with each file of `dir`: keep (--keep), stay (read outside the repo), locked, empty, or store. */
export const migratePlan = (dir: string, outside: Record<string, string[]>, keep: readonly string[]): Plan[] =>
  vaultFiles(dir).map((name) => {
    const path = join(dir, name);
    const readers = outside[name] ?? [];
    if (keep.includes(name)) return { name, path, action: "keep", readers };
    if (readers.length) return { name, path, action: "stay", readers };
    const value = readable(path);
    const action = value === undefined ? "locked" : value ? "store" : "empty";
    return { name, path, action, readers };
  });

/** Stores one file's value, reads it back from the keychain, and only then renames the file to `.bak-vault`. */
export const migrateOne = (security: Security, p: Plan): string => {
  const value = readFileSync(p.path, "utf8").trim();
  const known = hasSecret(security, p.name) ? " (already in keychain, overwritten)" : "";
  writeSecret(security, p.name, value);
  if (keychainVault(security, "darwin").get(`dori-${p.name}`) !== value)
    return die(`dori-${p.name} did not read back as stored; ${p.path} left in place`);
  renameSync(p.path, `${p.path}.bak-vault`);
  return `VAULT_STORED ${p.name}\t${value.length} chars${known}\t${p.path}.bak-vault`;
};

export const describePlan = (security: Security, p: Plan): string => {
  if (p.action === "keep") return `VAULT_KEEP ${p.name}\t--keep`;
  if (p.action === "stay") return `VAULT_STAY ${p.name}\tread by ${p.readers.join(", ")}`;
  if (p.action === "empty") return `VAULT_EMPTY ${p.name}\tleft in place`;
  if (p.action === "locked") return `VAULT_LOCKED ${p.name}\tnot readable, left in place`;
  const known = hasSecret(security, p.name) ? " (already in keychain, overwritten)" : "";
  return `VAULT_WOULD_STORE ${p.name}\t${readFileSync(p.path, "utf8").trim().length} chars${known}`;
};

const DEFAULT_OUTSIDE = (stateDir: string): string[] => [join(dirname(stateDir), "bin")];

export const runVault = async (cli: {
  readonly positionals: readonly string[];
  readonly opt: (name: string) => string | undefined;
  readonly values: Readonly<Record<string, unknown>>;
  readonly config: DoriConfig;
  readonly security?: Security;
}): Promise<void> => {
  const security = cli.security ?? realSecurity;
  const sub = cli.positionals[0];
  const dir = secretsDir(cli.config.stateDir);
  if (sub === "get") {
    const name = checkName(cli.positionals[1] ?? cli.opt("name"));
    const value = readSecretValue(dir, name);
    if (value === undefined) return die(`no secret "${name}" (keychain dori-${name}, or ${join(dir, name)})`);
    process.stdout.write(`${value}\n`);
    return;
  }
  if (sub === "set") {
    const name = checkName(cli.positionals[1] ?? cli.opt("name"));
    writeSecret(security, name, await valueIn(cli.opt("value")));
    console.log(`VAULT_SET dori-${name}`);
    return;
  }
  if (sub === "list") {
    const { names, unread } = vaultNames(security);
    const files = vaultFiles(dir);
    for (const name of [...new Set([...names, ...files])].sort()) {
      const where = [names.includes(name) ? "keychain" : "", files.includes(name) ? "file" : ""].filter(Boolean);
      console.log(`${name}\t${where.join("+") || "missing"}`);
    }
    if (unread) console.log(`VAULT_UNREAD ${unread}`);
    console.log(`VAULT_LIST ${names.length} keychain, ${files.length} file`);
    return;
  }
  if (sub === "migrate") {
    if (!existsSync(dir)) return die(`no secrets directory at ${dir}`);
    if (resolve(dir) !== vaultDir())
      return die(`${dir} is not the vault's directory (${vaultDir()}; DORI_VAULT_DIR changes it), nothing moved`);
    const outside = outsideReaders(
      cli
        .opt("outside")
        ?.split(",")
        .map((p) => p.trim())
        .filter(Boolean) ?? DEFAULT_OUTSIDE(cli.config.stateDir),
    );
    const plan = migratePlan(dir, outside, (cli.opt("keep") ?? "").split(",").filter(Boolean));
    const dryRun = cli.values["dry-run"] === true;
    for (const p of plan)
      console.log(dryRun || p.action !== "store" ? describePlan(security, p) : migrateOne(security, p));
    const stored = plan.filter((p) => p.action === "store").length;
    console.log(
      dryRun ? `VAULT_DRY_RUN ${stored} of ${plan.length} would move` : `VAULT_MIGRATED ${stored} of ${plan.length}`,
    );
    return;
  }
  return die(
    "vault get <name> | set <name> [--value V|-] | list | migrate [--dry-run] [--outside DIR,..] [--keep N,..]",
  );
};

export const vaultCommands: Readonly<Record<string, Command>> = {
  vault: (cli) => runVault(cli),
};

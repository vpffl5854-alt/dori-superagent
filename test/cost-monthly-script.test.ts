import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const NO_OWNER = Symbol("no-owner");

// The real ops/host/cost-monthly over a throwaway HOME with stub dori-skill and agent-telegrambot: which config file
// the recipient (dorichat.ownerId) is read from. The script stands in for the skill (config.ts configPath), so its
// default is ~/.dori/config.json; a host's ~/.dori-superagent config is only a last fallback that yields the owner.
const script = resolve(import.meta.dir, "../ops/host/cost-monthly");
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const run = (opts: {
  configs: Record<string, string | typeof NO_OWNER | undefined>;
  env?: Record<string, string | undefined | ((home: string) => string)>;
}) => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-"));
  roots.push(home);
  const bin = join(home, ".local", "bin");
  const report = join(home, "cost-2026-11.md");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "dori-skill"), `#!/bin/bash\necho "COST_REPORT ${report}"\n`);
  writeFileSync(join(bin, "agent-telegrambot"), `#!/bin/bash\necho "$@"\n`);
  for (const f of ["dori-skill", "agent-telegrambot"]) chmodSync(join(bin, f), 0o755);
  for (const [path, owner] of Object.entries(opts.configs)) {
    if (owner === undefined) continue;
    const abs = path.startsWith("~/") ? join(home, path.slice(2)) : path;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, JSON.stringify({ dorichat: owner === NO_OWNER ? {} : { ownerId: owner } }));
  }
  // Every DORI_* this script reads is decided here, so a real environment that already names one of them cannot pick
  // the config a case claims is missing; the entries are the only ones that get set.
  const env: Record<string, string> = { HOME: home, PATH: process.env["PATH"] ?? "", LC_ALL: "C" };
  for (const [k, v] of Object.entries(opts.env ?? {})) {
    if (v === undefined) continue;
    env[k] = typeof v === "function" ? v(home) : v;
  }
  const r = Bun.spawnSync(["/bin/bash", script], { env });
  return { out: `${r.stdout}${r.stderr}`.trim(), code: r.exitCode, home };
};

test("DORI_CONFIG is final: a config without an owner drops the report instead of reading another store", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-cfg-ownerless-"));
  roots.push(home);
  const custom = join(home, "custom.json");
  writeFileSync(custom, JSON.stringify({ dorichat: {} }));
  const r = run({
    configs: {
      "~/.dori/config.json": "default-owner",
      "~/.dori-superagent/config.json": "superagent-owner",
    },
    env: { DORI_CONFIG: custom },
  });
  expect(r.out).toContain("no telegram recipient");
  expect(r.code).toBe(1);
});

test("DORI_CONFIG naming a missing file drops the report instead of falling back", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-cfg-missing-"));
  roots.push(home);
  const r = run({
    configs: { "~/.dori-superagent/config.json": "superagent-owner" },
    env: { DORI_CONFIG: join(home, "nowhere.json") },
  });
  expect(r.out).toContain("no telegram recipient");
  expect(r.code).toBe(1);
});

test("with DORI_HOME set and no owner there, the host's ~/.dori-superagent config is still read", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-dh-fallthrough-"));
  const store = mkdtempSync(join(tmpdir(), "cost-monthly-dh-store-"));
  roots.push(home, store);
  const r = run({
    configs: { "~/.dori-superagent/config.json": "superagent-owner" },
    env: { DORI_HOME: store },
  });
  expect(r.out).toContain("upload superagent-owner");
});

test("DORI_HOME pointing at the skill's own ~/.dori does not probe it twice", () => {
  const r = run({
    configs: { "~/.dori/config.json": NO_OWNER },
    env: { DORI_HOME: (home) => join(home, ".dori") },
  });
  const probed = (r.out.match(/^cost-monthly: (.*) yielded no dorichat\.ownerId$/gm) ?? []).sort();
  expect(probed).toEqual([
    `cost-monthly: ${join(r.home, ".dori-superagent", "config.json")} yielded no dorichat.ownerId`,
    `cost-monthly: ${join(r.home, ".dori", "config.json")} yielded no dorichat.ownerId`,
  ]);
  expect(r.code).toBe(1);
});

test("DORI_CONFIG wins over every other config", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-cfg-"));
  roots.push(home);
  const custom = join(home, "custom.json");
  writeFileSync(custom, JSON.stringify({ dorichat: { ownerId: "custom-owner" } }));
  const r = run({
    configs: {
      "~/.dori/config.json": "default-owner",
      "~/.dori-superagent/config.json": "superagent-owner",
      [custom]: "custom-owner",
    },
    env: { DORI_CONFIG: custom },
  });
  expect(r.out).toContain("upload custom-owner");
  expect(r.code).toBe(0);
});

test("when no DORI_* is set, the skill's default ~/.dori/config.json is read ahead of the host config", () => {
  const r = run({
    configs: {
      "~/.dori/config.json": "default-owner",
      "~/.dori-superagent/config.json": "superagent-owner",
    },
  });
  expect(r.out).toContain("upload default-owner");
  expect(r.out).not.toContain("upload superagent-owner");
});

test("a host ~/.dori-superagent owner is used only when the skill's default has none", () => {
  const r = run({
    configs: {
      "~/.dori/config.json": NO_OWNER,
      "~/.dori-superagent/config.json": "superagent-owner",
    },
  });
  expect(r.out).toContain("upload superagent-owner");
});

test("with DORI_HOME and no owner in the DORI_* config, the job's own home config is read", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-dh-"));
  roots.push(home);
  writeFileSync(join(home, "config.json"), JSON.stringify({ dorichat: { ownerId: "home-owner" } }));
  const r = run({
    configs: {
      "~/.dori/config.json": NO_OWNER,
      "~/.dori-superagent/config.json": "superagent-owner",
    },
    env: { DORI_HOME: home },
  });
  expect(r.out).toContain("upload home-owner");
});

test("DORI_HOME alone is read from $DORI_HOME/config.json before the host ~/.dori-superagent config", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-dh-alone-"));
  const store = mkdtempSync(join(tmpdir(), "cost-monthly-dh-alone-store-"));
  roots.push(home, store);
  writeFileSync(join(store, "config.json"), JSON.stringify({ dorichat: { ownerId: "dori-home-owner" } }));
  // No $HOME/.dori/config.json at all: the only covered run where the skill's default is absent, so the store is the
  // one file to send from and the host config must stay unread.
  const r = run({ configs: { "~/.dori-superagent/config.json": "superagent-owner" }, env: { DORI_HOME: store } });
  expect(r.out).toContain("upload dori-home-owner");
  expect(r.out).not.toContain("upload superagent-owner");
  expect(r.out).not.toContain(`cost-monthly: ${join(home, ".dori", "config.json")} yielded no dorichat.ownerId`);
  expect(r.code).toBe(0);
});

test("DORI_TELEGRAM_CHAT_ID still wins over any config", () => {
  const r = run({
    configs: { "~/.dori/config.json": "default-owner" },
    env: { DORI_TELEGRAM_CHAT_ID: "env-owner" },
  });
  expect(r.out).toContain("upload env-owner");
});

test("no config yields an owner: the report is dropped loudly", () => {
  const r = run({ configs: {} });
  expect(r.out).toContain("no telegram recipient");
  expect(r.code).toBe(1);
});

test("when dori notify delivers to 키키, nothing is uploaded to Telegram", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-kiki-"));
  roots.push(home);
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "dori-skill"),
    '#!/bin/bash\nif [ "$1" = notify ]; then echo NOTIFY_DORITALK_SENT; else echo "COST_REPORT /tmp/cost-2026-11.md"; fi\n',
  );
  writeFileSync(join(bin, "agent-telegrambot"), '#!/bin/bash\necho "$@"\n');
  for (const f of ["dori-skill", "agent-telegrambot"]) chmodSync(join(bin, f), 0o755);
  const r = Bun.spawnSync(["/bin/bash", script], { env: { HOME: home, PATH: process.env["PATH"] ?? "", LC_ALL: "C" } });
  expect(`${r.stdout}`).toContain("NOTIFY_DORITALK_SENT");
  expect(`${r.stdout}`).not.toContain("upload");
  expect(r.exitCode).toBe(0);
});

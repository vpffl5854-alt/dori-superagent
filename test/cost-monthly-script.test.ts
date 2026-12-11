import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// The real ops/host/cost-monthly over a throwaway HOME with stub dori-skill and agent-telegrambot: which config file
// the recipient (dorichat.ownerId) is read from, i.e. the skill's own default ~/.dori/config.json unless DORI_CONFIG.
const script = resolve(import.meta.dir, "../ops/host/cost-monthly");
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const run = (opts: { configs: Record<string, string | undefined>; env?: Record<string, string | undefined> }) => {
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
    writeFileSync(abs, JSON.stringify({ dorichat: { ownerId: owner } }));
  }
  const env: Record<string, string> = { HOME: home, PATH: process.env["PATH"] ?? "", LC_ALL: "C" };
  for (const [k, v] of Object.entries(opts.env ?? {})) if (v !== undefined) env[k] = v;
  const r = Bun.spawnSync(["/bin/bash", script], { env });
  return { out: `${r.stdout}${r.stderr}`.trim(), code: r.exitCode, home };
};

test("DORI_CONFIG wins over both the default and DORI_HOME", () => {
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

test("without DORI_CONFIG or DORI_HOME the host's existing ~/.dori-superagent config is read", () => {
  const r = run({
    configs: {
      "~/.dori-superagent/config.json": "superagent-owner",
      "~/.dori/config.json": "default-owner",
    },
    env: { DORI_CONFIG: undefined, DORI_HOME: undefined },
  });
  expect(r.out).toContain("upload superagent-owner");
});

test("with only the skill's own config, no DORI_* set, the skill default ~/.dori/config.json is read", () => {
  const r = run({
    configs: { "~/.dori/config.json": "default-owner" },
    env: { DORI_CONFIG: undefined, DORI_HOME: undefined },
  });
  expect(r.out).toContain("upload default-owner");
});

test("DORI_HOME names the home the jobs run in, above the host's legacy config", () => {
  const home = mkdtempSync(join(tmpdir(), "cost-monthly-dh-"));
  roots.push(home);
  writeFileSync(join(home, "config.json"), JSON.stringify({ dorichat: { ownerId: "home-owner" } }));
  const r = run({
    configs: { "~/.dori-superagent/config.json": "superagent-owner" },
    env: { DORI_CONFIG: undefined, DORI_HOME: home },
  });
  expect(r.out).toContain("upload home-owner");
});

test("DORI_TELEGRAM_CHAT_ID still wins over any config", () => {
  const r = run({
    configs: { "~/.dori/config.json": "default-owner" },
    env: { DORI_TELEGRAM_CHAT_ID: "env-owner" },
  });
  expect(r.out).toContain("upload env-owner");
});

test("the shipped script ends its config search at the skill's default ~/.dori/config.json", () => {
  const body = readFileSync(script, "utf8");
  const branches = body.split("\n").filter((line) => line.includes("printf '%s'") || line.includes("printf '%s "));
  const last = branches.findLast((line) => line.includes("config.json")) ?? "";
  expect(last.trim().endsWith('"$HOME/.dori/config.json"')).toBe(true);
  expect(body).not.toContain("${DORI_CONFIG:-${DORI_HOME");
});

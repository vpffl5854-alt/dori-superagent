/**
 * The three host jobs each carry their own copy of the config resolution, so they can drift apart without any single
 * test noticing. This one runs all three against the same home and demands one answer (2026-12-10 review).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const host = join(import.meta.dir, "..", "ops", "host");

/**
 * Each script's own resolution, run as the script runs it: install-host spells the order as one parameter expansion,
 * the other two as a `config_path` function, so both shapes are evaluated rather than copied here.
 */
const resolve = (script: string, home: string): string => {
  const text = readFileSync(join(host, script), "utf8");
  const env = Object.fromEntries(Object.entries(Bun.env).filter(([k]) => !k.startsWith("DORI_")));
  const run = (body: string) =>
    Bun.spawnSync(["bash", "-s"], {
      env: { ...env, HOME: home },
      stdin: new TextEncoder().encode(body),
    })
      .stdout.toString()
      .trim();
  const fn = text.indexOf("config_path() {");
  if (fn >= 0) {
    const lines: string[] = [];
    for (const line of text.slice(fn).split("\n")) {
      lines.push(line);
      if (line === "}") break;
    }
    return run(`${lines.join("\n")}\nconfig_path\n`);
  }
  const line = text.split("\n").find((l) => l.startsWith('config="'));
  if (line === undefined) return "";
  return run(`home="$HOME"\n${line}\nprintf '%s' "$config"\n`);
};

describe("the host jobs agree on which config they read", () => {
  test("with only HOME set, all three name the jobs' home", () => {
    const home = mkdtempSync(join(tmpdir(), "host-config-"));
    try {
      mkdirSync(join(home, ".dori-superagent"), { recursive: true });
      writeFileSync(join(home, ".dori-superagent", "config.json"), "{}");
      const want = join(home, ".dori-superagent", "config.json");
      for (const script of ["install-host", "슈퍼도리-디코브리지", "cost-monthly"]) {
        expect({ script, path: resolve(script, home) }).toEqual({ script, path: want });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

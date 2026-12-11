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
 * Each script's own resolution, run as the script runs it: install-host spells the order as one parameter expansion
 * and cost-monthly lists its candidate configs from a function, so each shape is evaluated rather than copied here.
 * The whole ordered list is returned: which one wins depends on the file's contents, and test/cost-monthly-script.test.ts
 * runs the full script for that, so a tail the scripts stop sharing must fail here.
 */
const resolve = (script: string, home: string, extra: Record<string, string> = {}): string => {
  const text = readFileSync(join(host, script), "utf8");
  const env = Object.fromEntries(Object.entries(Bun.env).filter(([k]) => !k.startsWith("DORI_")));
  const run = (body: string) =>
    Bun.spawnSync(["bash", "-s"], {
      env: { ...env, HOME: home, ...extra },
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
  const list = /candidate_configs\(\) \{\n([\s\S]*?)\n {2}\}/.exec(text);
  if (list) return run(`${list[0]}\ncandidate_configs\n`);
  const start = text.indexOf('if [ -n "${' + 'DORI_CONFIG:-}" ]; then config=');
  if (start < 0) return "";
  const block = text.slice(start, text.indexOf("\n", text.indexOf("else config=", start)));
  return run(`home="$HOME"\n${block}\nprintf '%s' "$config"\n`);
};

describe("the host jobs agree on which config they read", () => {
  // Each job's own home is what it reads; cost-monthly is the exception, because a host that keeps no owner in the
  // jobs' home still gets its report from the skill's ~/.dori/config.json, so it names the skill default (#27 LOW 6).
  // On a DORI_HOME host every job must still end at ~/.dori-superagent/config.json, cost-monthly included.
  const jobs = ["install-host", "슈퍼도리-디코브리지", "cost-monthly"];
  const lists = (home: string, extra?: Record<string, string>) =>
    jobs.map((script) => ({ script, paths: resolve(script, home, extra).split("\n").filter(Boolean) }));

  test("with only HOME set, the jobs name their home and the report names the skill default", () => {
    const home = mkdtempSync(join(tmpdir(), "host-config-"));
    try {
      mkdirSync(join(home, ".dori-superagent"), { recursive: true });
      writeFileSync(join(home, ".dori-superagent", "config.json"), "{}");
      const hostHome = join(home, ".dori-superagent", "config.json");
      const skillDefault = join(home, ".dori", "config.json");
      for (const { script, paths } of lists(home)) {
        expect({ script, paths }).toEqual({
          script,
          paths: script === "cost-monthly" ? [skillDefault, hostHome] : [hostHome],
        });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("every job can still reach the host home when DORI_HOME points elsewhere", () => {
    const home = mkdtempSync(join(tmpdir(), "host-config-store-"));
    const store = mkdtempSync(join(tmpdir(), "host-config-store-home-"));
    try {
      const hostHome = join(home, ".dori-superagent", "config.json");
      const skillDefault = join(home, ".dori", "config.json");
      const storeConfig = join(store, "config.json");
      for (const { script, paths } of lists(home, { DORI_HOME: store })) {
        expect({ script, paths }).toEqual({
          script,
          paths: script === "cost-monthly" ? [skillDefault, storeConfig, hostHome] : [storeConfig],
        });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(store, { recursive: true, force: true });
    }
  });
});

const plistValue = (file: string): string =>
  /<key>DORI_CONFIG<\/key>\s*<string>([^<]*)<\/string>/.exec(readFileSync(file, "utf8"))?.[1] ?? "";

describe("a rendered install reads the store the installer chose", () => {
  test("the jobs that read the store name the file the installer chose", () => {
    const root = mkdtempSync(join(tmpdir(), "host-config-render-"));
    try {
      const home = join(root, "home");
      const out = join(root, "out");
      const storeDir = join(root, "store");
      for (const d of [home, out]) mkdirSync(d, { recursive: true });
      mkdirSync(storeDir, { recursive: true });
      writeFileSync(join(storeDir, "config.json"), "{}");
      const want = join(storeDir, "config.json");
      const env = Object.fromEntries(
        Object.entries(Bun.env).filter(([k]) => !k.startsWith("DORI_") && k !== "SUPERDORI_OWNER"),
      );
      const r = Bun.spawnSync(["/bin/bash", join(host, "install-host"), "--dir", out], {
        env: { ...env, HOME: home, DORI_CONFIG: want, SUPERDORI_OWNER: "zb" },
      });
      expect(r.exitCode).toBe(0);
      const names = ["com.dori.backup.plist", "com.dori.briefing.plist", "com.dori.dorichat.plist"];
      expect(names.map((name) => plistValue(join(out, name)))).toEqual(names.map(() => want));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a provisioned host can hand the lead its messages", () => {
  test("install-host writes the owner the bridge needs into the store config, once", () => {
    const root = mkdtempSync(join(tmpdir(), "host-owner-"));
    try {
      const home = join(root, "home");
      const out = join(root, "out");
      mkdirSync(join(home, ".dori-superagent"), { recursive: true });
      mkdirSync(out);
      const config = join(home, ".dori-superagent", "config.json");
      writeFileSync(config, JSON.stringify({ language: "ko" }));
      const base = Object.fromEntries(
        Object.entries(Bun.env).filter(([k]) => !k.startsWith("DORI_") && k !== "SUPERDORI_OWNER"),
      );
      const install = (owner?: string) =>
        Bun.spawnSync(["/bin/bash", join(host, "install-host")], {
          env: { ...base, HOME: home, ...(owner === undefined ? {} : { SUPERDORI_OWNER: owner }) },
        });
      expect(install("zb").exitCode).toBe(0);
      expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ language: "ko", discordOwner: "zb" });
      // A second run with no owner keeps what is already there instead of clearing it, and never overwrites a set value.
      expect(install().exitCode).toBe(0);
      expect(JSON.parse(readFileSync(config, "utf8")).discordOwner).toBe("zb");
      expect(install("someone-else").exitCode).toBe(0);
      expect(JSON.parse(readFileSync(config, "utf8")).discordOwner).toBe("zb");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

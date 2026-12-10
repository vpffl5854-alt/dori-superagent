import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The real ops/host/install-host over a throwaway HOME. The plists in ops/host are templates carrying __HOME__ because a
// launchd plist expands nothing on its own; this step is what writes a real home directory into them.
const script = resolve(import.meta.dir, "../ops/host/install-host");
const plists = resolve(import.meta.dir, "../ops/host");

const roots: string[] = [];
const box = (): { home: string; out: string; agents: string } => {
  const root = mkdtempSync(join(tmpdir(), "dori-host-install-"));
  roots.push(root);
  const home = join(root, "home");
  const out = join(root, "out");
  const agents = join(home, "Library", "LaunchAgents");
  for (const d of [home, out, agents]) mkdirSync(d, { recursive: true });
  return { home, out, agents };
};

const after = (roots: string[]) => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
};

// The lane's own DORI_HOME/DORI_CONFIG must not leak in: the box home is what this test renders for.
const boxEnv = (home: string): Record<string, string> => {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => v !== undefined && k !== "DORI_HOME" && k !== "DORI_CONFIG"),
  ) as Record<string, string>;
  env["HOME"] = home;
  return env;
};
const run = (home: string, ...args: string[]) => Bun.spawnSync(["/bin/bash", script, ...args], { env: boxEnv(home) });

const templateNames = (): string[] =>
  readdirSync(plists)
    .filter((f) => f.endsWith(".plist"))
    .sort();

test("every template renders the machine's home in place of __HOME__ and stays a valid plist", () => {
  const b = box();
  try {
    const r = run(b.home, "--dir", b.out);
    expect(r.exitCode).toBe(0);
    const written = readdirSync(b.out).sort();
    expect(written).toEqual(templateNames());
    for (const name of written) {
      const text = readFileSync(join(b.out, name), "utf8");
      expect(text).not.toContain("__HOME__");
      // The home every tool reads: DORI_HOME, else $HOME/.dori, not $HOME itself (#29 review, HIGH).
      expect(text).toContain(join(b.home, ".dori"));
      if (Bun.which("plutil")) expect(Bun.spawnSync(["plutil", "-lint", join(b.out, name)]).exitCode).toBe(0);
    }
  } finally {
    after(roots);
  }
});

test("--check names an uninstalled plist as missing, not as a pass", () => {
  // A job launchd will never start is what --check exists to catch: no file is not "nothing is stale" (2026-12-10 review).
  const b = box();
  try {
    expect(run(b.home).exitCode).toBe(0);
    const absent = templateNames().at(0) ?? "";
    rmSync(join(b.agents, absent));
    const r = run(b.home, "--check");
    expect([r.exitCode, r.stdout.toString().includes(`PLIST_MISSING ${absent}`)]).toEqual([1, true]);
  } finally {
    after(roots);
  }
});

test("a failed write leaves every installed copy as it was, not half of them replaced", () => {
  // The copies are staged beside TARGET and moved in only after all of them landed (2026-12-10 review).
  const b = box();
  const fake = join(b.home, "bin");
  mkdirSync(fake, { recursive: true });
  // A cp that always fails stands in for a full disk or a permission error.
  writeFileSync(join(fake, "cp"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(fake, "cp"), 0o755);
  try {
    const before = readdirSync(b.agents).sort();
    const r = Bun.spawnSync(["/bin/bash", script, ...[]], {
      env: { ...boxEnv(b.home), PATH: `${fake}:${process.env["PATH"] ?? ""}` },
    });
    expect(r.exitCode).not.toBe(0);
    expect(readdirSync(b.agents).sort()).toEqual(before);
  } finally {
    after(roots);
  }
});

test("--check passes when the installed copy is the rendered template, and names the one that differs", () => {
  const b = box();
  try {
    expect(run(b.home).exitCode).toBe(0);
    expect(run(b.home, "--check").exitCode).toBe(0);
    const stale = templateNames().at(0) ?? "";
    writeFileSync(join(b.agents, stale), "not this template\n");
    const r = run(b.home, "--check");
    expect(r.exitCode).toBe(1);
    expect(r.stdout.toString()).toContain(`PLIST_STALE ${stale}`);
  } finally {
    after(roots);
  }
});

test("a template that still holds the token after rendering is refused, never installed broken", () => {
  const b = box();
  const fake = join(b.home, "bin");
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, "sed"), '#!/bin/sh\nfor a in "$@"; do f="$a"; done\ncat "$f"\n');
  chmodSync(join(fake, "sed"), 0o755);
  try {
    const r = Bun.spawnSync(["/bin/bash", script, "--dir", b.out], {
      env: { ...boxEnv(b.home), PATH: `${fake}:${process.env["PATH"] ?? ""}` },
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("still holds __HOME__ after rendering");
    expect(readdirSync(b.out)).toEqual([]);
  } finally {
    after(roots);
  }
});

test("a home a plist cannot carry is refused instead of written", () => {
  const b = box();
  try {
    const r = run(join(b.home, "a&b"), "--dir", b.out);
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("a plist cannot carry");
    expect(readdirSync(b.out)).toEqual([]);
  } finally {
    after(roots);
  }
});

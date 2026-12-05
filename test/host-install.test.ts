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

const run = (home: string, ...args: string[]) =>
  Bun.spawnSync(["/bin/bash", script, ...args], { env: { ...process.env, HOME: home } });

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
      expect(text).toContain(b.home);
      if (Bun.which("plutil")) expect(Bun.spawnSync(["plutil", "-lint", join(b.out, name)]).exitCode).toBe(0);
    }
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
      env: { ...process.env, HOME: b.home, PATH: `${fake}:${process.env["PATH"] ?? ""}` },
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

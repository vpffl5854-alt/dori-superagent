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

test("no template token survives a render, whatever grep the templates are read with", () => {
  // The renderer's token test uses two `grep -e` patterns rather than the GNU-only `a\|b` (2026-12-10 review).
  // This Mac's grep is GNU-compatible, so it cannot reproduce the BSD failure; what it can pin is the outcome the fix
  // exists for - every written plist is token-free - which fails the moment a render takes the copy branch.
  const b = box();
  try {
    expect(run(b.home, "--dir", b.out).exitCode).toBe(0);
    const written = readdirSync(b.out).map((n) => join(b.out, n));
    expect(written.length).toBeGreaterThan(0);
    const leftovers = written.filter((f) => /__HOME__|__STORE__/.test(readFileSync(f, "utf8")));
    expect(leftovers).toEqual([]);
  } finally {
    after(roots);
  }
});

test("every template renders the machine's home in place of __HOME__ and stays a valid plist", () => {
  const b = box();
  try {
    const r = run(b.home, "--dir", b.out);
    expect(r.exitCode).toBe(0);
    const written = readdirSync(b.out).sort();
    expect(written).toEqual(templateNames());
    for (const name of written) {
      const text = readFileSync(join(b.out, name), "utf8");
      // Two tokens (2026-12-10 review): __HOME__ is the real home (repo, bin, logs), __STORE__ the config's home.
      expect(text).not.toContain("__HOME__");
      expect(text).not.toContain("__STORE__");
      expect(text).toContain(b.home);
      if (Bun.which("plutil")) expect(Bun.spawnSync(["plutil", "-lint", join(b.out, name)]).exitCode).toBe(0);
    }
    // A plain run with no DORI_* variables: repo and logs under the real home, the config where the product itself
    // looks for it (~/.dori-superagent when readable, else ~/.dori), which every job carrying a DORI_CONFIG must name (#29 review).
    const backup = readFileSync(join(b.out, "com.dori.backup.plist"), "utf8");
    expect(backup).toContain(join(b.home, "dori-superagent/ops/backup/dori-backup"));
    expect(backup).toContain(join(b.home, ".dori-superagent/logs/backup.log"));
    const config = join(b.home, ".dori/config.json");
    for (const name of ["com.dori.backup.plist", "com.dori.briefing.plist", "com.dori.dorichat.plist"]) {
      const text = readFileSync(join(b.out, name), "utf8");
      if (!text.includes("DORI_CONFIG")) continue;
      expect(text).toContain(`<string>${config}</string>`);
    }
    expect(backup).toContain(`<string>${config}</string>`);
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

test("a swap that fails after two files restores the first two", () => {
  // Restore is only observable when the installed copy differs from the new render, which is exactly the re-install case:
  // an older copy is on disk and the new template replaces it. A stub that fails during staging never reaches the trap,
  // and untouched files make it a no-op, so both of those versions of this test proved nothing (2026-12-10 review).
  const b = box();
  expect(run(b.home).exitCode).toBe(0);
  const names = templateNames();
  expect(names.length).toBeGreaterThanOrEqual(3);
  for (const n of names) writeFileSync(join(b.agents, n), `installed ${n}\n`);
  const before = new Map(names.map((n) => [n, `installed ${n}\n`]));
  // Those installed copies differ from what this run renders (the same case a --check on this home names as stale), so a
  // swapped file cannot pass for its old copy by holding the new render.
  expect(run(b.home, "--check").exitCode).toBe(1);

  const fake = join(b.home, "bin");
  mkdirSync(fake, { recursive: true });
  const counter = join(b.home, "swap-count");
  // Only forward swaps count: restore's own moves come from backup/ and must always succeed. The initial install above
  // left every installed copy equal to its render, so a fake that counted restore's moves too would still pass with the
  // restore deleted - this test went green that way once (2026-12-11 review), and the case counts moves by source.
  writeFileSync(
    join(fake, "mv"),
    `#!/bin/sh\ncase "$1" in */.dori-plists.*/backup/*) exec /bin/mv "$@";; */.dori-plists.*/*) n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n >'${counter}'; [ "$n" -lt 3 ] || exit 1;; esac\nexec /bin/mv "$@"\n`,
  );
  chmodSync(join(fake, "mv"), 0o755);
  try {
    const r = Bun.spawnSync(["/bin/bash", script], {
      env: { ...boxEnv(b.home), PATH: `${fake}:${process.env["PATH"] ?? ""}` },
    });
    expect(r.exitCode).toBe(1);
    // (a) the two files that were swapped are back to the copy that was installed before this run, byte for byte.
    for (const n of names.slice(0, 2)) expect(readFileSync(join(b.agents, n), "utf8")).toBe(before.get(n)!);
    // (b) from the third on nothing was touched.
    for (const n of names.slice(2)) expect(readFileSync(join(b.agents, n), "utf8")).toBe(before.get(n)!);
  } finally {
    after(roots);
  }
});

test("--check names a job rendered before DORI_VAULT=unattended as stale, so the keychain wait is taken off it", () => {
  // Without it a launchd job asks the locked login keychain once per secret per ttl, 10 s each (#42 LOW 2).
  const b = box();
  try {
    expect(run(b.home).exitCode).toBe(0);
    for (const name of ["com.dori.browser-bridge.plist", "com.dori.dorichat.plist"]) {
      expect(readFileSync(join(b.agents, name), "utf8")).toContain("<string>unattended</string>");
    }
    const bridge = join(b.agents, "com.dori.browser-bridge.plist");
    writeFileSync(
      bridge,
      readFileSync(bridge, "utf8").replace(/\t\t<key>DORI_VAULT<\/key>\n\t\t<string>unattended<\/string>\n/, ""),
    );
    const r = run(b.home, "--check");
    expect(r.exitCode).toBe(1);
    expect(r.stdout.toString()).toContain("PLIST_STALE com.dori.browser-bridge.plist");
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
    expect(r.stderr.toString()).toContain("still holds __HOME__/__STORE__ after rendering");
    expect(readdirSync(b.out)).toEqual([]);
  } finally {
    after(roots);
  }
});

test("a swap that fails before the first file leaves every installed copy as it was", () => {
  // The first swap fails, so nothing was replaced and the restore has nothing to put back. This is the case that passes
  // whether or not restore exists: it can only prove the failure is reported over unchanged files (2026-12-10 review).
  // The restore itself is covered by "after two files" below.
  const b = box();
  expect(run(b.home).exitCode).toBe(0);
  // Installed copies answer --check, so an unchanged file here cannot hide a file this run rewrote with the same render.
  const before = readdirSync(b.agents)
    .sort()
    .map((name) => [name, readFileSync(join(b.agents, name), "utf8")]);
  const fake = join(b.home, "bin");
  mkdirSync(fake, { recursive: true });
  // Only the move out of the staging folder is the forward swap: the stager moves template -> stage (emitted by the real
  // script) and restore moves backup -> TARGET, so a stub keyed on $1 alone also fails the stager and lets the assertion
  // pass with no swap attempted (2026-12-12: this test stayed green with restore deleted). Two plain `case` statements,
  // not `;;&`: the stub's shebang is /bin/sh, and macOS bash 3.2 and dash both reject `;;&` outright.
  writeFileSync(
    join(fake, "mv"),
    '#!/bin/sh\ncase "$1" in */.dori-plists.*) ;; *) exec /bin/mv "$@";; esac\ncase "$2" in */.dori-plists.*) exec /bin/mv "$@";; esac\nexit 1\n',
  );
  chmodSync(join(fake, "mv"), 0o755);
  try {
    const r = Bun.spawnSync(["/bin/bash", script], {
      env: { ...boxEnv(b.home), PATH: `${fake}:${process.env["PATH"] ?? ""}` },
    });
    expect(r.exitCode).toBe(1);
    const kept = readdirSync(b.agents)
      .filter((n) => !n.startsWith(".dori-plists"))
      .sort()
      .map((n) => [n, readFileSync(join(b.agents, n), "utf8")]);
    expect(kept).toEqual([...before]);
  } finally {
    after(roots);
  }
});

test("a home a plist cannot carry is refused instead of written", () => {
  const b = box();
  try {
    const r = run(join(b.home, "a&b"), "--dir", b.out);
    expect(r.exitCode).toBe(1);
    // One message for both values: a path with a character that would break the sed substitution or the XML.
    expect(r.stderr.toString()).toContain("plain characters");
    expect(readdirSync(b.out)).toEqual([]);
  } finally {
    after(roots);
  }
});

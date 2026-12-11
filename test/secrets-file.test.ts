import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const helper = resolve(import.meta.dir, "../ops/secrets-file");
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const box = (mode: number, body = "org-slug\n") => {
  const dir = mkdtempSync(join(tmpdir(), "secrets-check-"));
  roots.push(dir);
  chmodSync(dir, 0o700);
  const file = join(dir, "devin-org");
  writeFileSync(file, body, { mode: 0o600 });
  chmodSync(file, mode);
  return { dir, file };
};

const check = (file: string): { status: number; out: string } => {
  const script = `set -u; . "$1"; secrets_check "$2"; s=$?; echo "REASON $SECRETS_REASON"; echo "STATUS $s"; [ "$s" = 0 ] || exit 0`;
  const r = Bun.spawnSync(["/bin/bash", "-c", script, "secrets-check", helper, file], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = r.stdout.toString() + r.stderr.toString();
  return { status: Number(out.match(/^STATUS (\d+)$/m)?.[1] ?? -1), out };
};

test("0600 is read with nothing printed; 0644 and 0640 are refused with the chmod 600 message", () => {
  const quiet = box(0o600);
  expect(check(quiet.file)).toEqual({ status: 0, out: "REASON \nSTATUS 0\n" });
  for (const mode of [0o644, 0o640, 0o604]) {
    const open = check(box(mode).file);
    expect(open.status).toBe(1);
    expect(open.out).toContain(`mode ${mode.toString(8)}`);
    expect(open.out).toContain("chmod 600 하세요 (secrets 파일은 600)");
  }
});

test("a symlink is refused even when its target is 0600, and a missing file is told apart from a refused one", () => {
  const { dir, file } = box(0o600);
  const link = join(dir, "linked");
  symlinkSync(file, link);
  const linked = check(link);
  expect(linked.status).toBe(1);
  expect(linked.out).toContain("심볼릭 링크");
  expect(linked.out).toContain(`-> ${file}`);
  expect(check(join(dir, "absent")).status).toBe(2);
});

test("a directory that others can write earns a warning but the 0600 file is still read", () => {
  const { dir, file } = box(0o600);
  chmodSync(dir, 0o777);
  const r = check(file);
  expect(r.status).toBe(0);
  expect(r.out).toContain("SECRETS_WARN");
  expect(r.out).toContain("chmod 700");
});

test("a directory others may only enter prints nothing: the 0600 file is private to this user", () => {
  const { dir, file } = box(0o600);
  chmodSync(dir, 0o711);
  expect(check(file).out).not.toContain("SECRETS_WARN");
});

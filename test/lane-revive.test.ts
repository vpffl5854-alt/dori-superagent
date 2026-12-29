import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// ops/lane-revive/lane-revive over a throwaway DORI_HOME: a stub `hc` answers what each pane's foreground is, and
// records what the script types into it, so no real pane is touched.
const script = resolve(import.meta.dir, "../ops/lane-revive/lane-revive");
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

type Pane = { name: string; argv: string[] };
type Lane = { key: string; fg: Pane; session?: boolean };

function box(lanes: Lane[]) {
  const root = mkdtempSync(join(tmpdir(), "dori-revive-"));
  roots.push(root);
  const home = join(root, "home");
  const store = join(home, ".dori-superagent");
  const bin = join(root, "bin");
  const fix = join(root, "fix");
  const sessions = join(root, "sessions");
  for (const d of [join(home, ".omo/binary-runtime/1.0"), store, join(store, "lanes"), bin, fix, sessions])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".omo/binary-runtime/1.0/omo"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    join(store, "config.json"),
    JSON.stringify({ sessionsDir: sessions, chatLanes: ["chat"], defaultModel: "m" }),
  );
  for (const lane of lanes) {
    writeFileSync(
      join(store, "lanes", `${lane.key}.json`),
      JSON.stringify({
        key: lane.key,
        status: "working",
        cwd: `/work/${lane.key}`,
        sessionRef: { runtime: "hc", id: `id-${lane.key}` },
      }),
    );
    writeFileSync(join(fix, `id-${lane.key}.json`), JSON.stringify({ state: "live", foreground: lane.fg }));
    if (lane.session === false) continue;
    const dir = join(sessions, `--work-${lane.key}--`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.jsonl"), `{"m":"Your lane key is ${lane.key}."}\n`);
  }
  writeFileSync(
    join(bin, "hc"),
    [
      "#!/bin/sh",
      `case "$1" in`,
      `  get) cat '${fix}'/"$2".json 2>/dev/null || exit 1 ;;`,
      `  send) printf '%s\\t%s\\n' "$2" "$3" >> '${root}/sent.log' ;;`,
      `esac`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  chmodSync(join(bin, "hc"), 0o755);
  const run = () =>
    Bun.spawnSync(["/bin/bash", script], {
      env: { ...process.env, HOME: home, DORI_HOME: store, DORI_LANE_MODEL: "m", PATH: `${bin}:/usr/bin:/bin` },
    });
  const sent = () => {
    try {
      return readFileSync(join(root, "sent.log"), "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { run, sent };
}

test("a pane left as a bare shell is revived with its lane's own session file", () => {
  // The reboot case: hc brought the pane back as an empty shell, and only a bare shell can take a command line.
  const b = box([{ key: "shell", fg: { name: "zsh", argv: ["-zsh"] } }]);
  const out = b.run().stdout.toString();
  expect([out.includes("LANE_REVIVED shell id-shell"), b.sent().length]).toEqual([true, 1]);
  expect(b.sent()[0]).toContain("--session");
});

test("a pane running a live omo or a wrapped command is not typed into, even when its foreground is a shell", () => {
  // 2026-12-07: `sh -c "… devin …"` reports name=bash, and the caller runs every 5 minutes, so one mis-send became five
  // "resume" prompts typed into a Devin pane. A live omo reports name=omo or the interpreter it runs under; neither is
  // a shell that would take the typed line, so those are skipped too (see the table below).
  const b = box([
    { key: "devin", fg: { name: "bash", argv: ["bash", "-c", "cd /x && exec devin run"] } },
    { key: "omo", fg: { name: "omo", argv: ["omo", "--session", "a.jsonl"] } },
  ]);
  const out = b.run().stdout.toString();
  expect([b.sent(), out.includes("LANE_REVIVE_SKIP devin id-devin")]).toEqual([[], true]);
  expect(out.includes("LANE_REVIVE_SKIP omo")).toBe(false);
});

test("a shell already running a command by name is skipped too", () => {
  // `bash -lc "omo --session …"` is a shell whose argv names omo: typing a second omo into it would stack sessions.
  const b = box([{ key: "stacked", fg: { name: "bash", argv: ["bash", "-lc", "/h/omo --session a.jsonl"] } }]);
  expect([b.run().stdout.toString().includes("not an idle shell"), b.sent()]).toEqual([true, []]);
  // The 2026-12-07 `sh -c "… devin …"` pane reported name=bash; a shell given a script to run is the same shape.
  const s = box([{ key: "scripted", fg: { name: "bash", argv: ["bash", "launch.sh"] } }]);
  expect([s.run().stdout.toString().includes("not an idle shell"), s.sent()]).toEqual([true, []]);
});

// The idle rule read out of the script itself, so the table below and the pane loop cannot disagree.
const py = /<<'PY'\n([\s\S]*?)\nPY/.exec(readFileSync(script, "utf8"))?.[1] ?? "";
const ruleStart = py.indexOf("def idle_args");
const ruleEnd = py.indexOf("\n\n", ruleStart) + 2;
const preamble = ["import sys", py.slice(0, ruleStart)].join("\n");
const rule = py.slice(ruleStart, ruleEnd);
const idle = (name: string, argv: readonly string[]): boolean =>
  Bun.spawnSync(["python3", "-c", `${preamble}${rule}\nprint(idle_args(sys.argv[2:], sys.argv[1]))`, name, ...argv])
    .stdout.toString()
    .trim() === "True";

test("idle is a prompt with no arguments or a lone dash; every other argument is refused", () => {
  // The lead's pinned rule (2026-12-10): \`bash -l\` already consumed its input, so only no argv and a lone "-" are a prompt.
  const cases: [string, string[], boolean][] = [
    ["bash", [], true],
    ["bash", ["-"], true],
    ["bash", ["-l"], false],
    ["bash", ["launch.sh"], false],
    ["bash", ["_launch_"], false],
    ["sh", ["-c", "ls"], false],
    ["zsh", ["-ic", "ls"], false],
    ["bash", ["-lc", "pnpm dev"], false],
    ["bash", ["--noprofile"], false],
    ["pwsh", [], true],
    ["pwsh", ["-c", "Get-Date"], false],
    ["powershell", ["-Command", "x"], false],
  ];
  for (const [name, argv, want] of cases)
    expect([name, argv.join(" "), idle(name, argv)]).toEqual([name, argv.join(" "), want]);
});

test("a live omo pane (a bun argv) is skipped, and a busybox shell is read by its applet", () => {
  const s = box([
    { key: "live", fg: { name: "bun", argv: ["bun", "/h/omo", "--model", "m", "--exclude-tools", "thread_list,thread_send,thread_read,thread_close,thread_rename", "--session", "a.jsonl"] } },
    { key: "bb", fg: { name: "busybox", argv: ["busybox", "sh"] } },
  ]);
  const out = s.run().stdout.toString();
  expect(out.includes("LANE_REVIVE_SKIP live")).toBe(true);
  expect(out.includes("LANE_REVIVED bb")).toBe(true);
});

test("a working lane with no session file is skipped and named", () => {
  const b = box([{ key: "lost", fg: { name: "zsh", argv: ["-zsh"] }, session: false }]);
  expect([b.run().stdout.toString().includes("LANE_REVIVE_SKIP lost"), b.sent()]).toEqual([true, []]);
});

/**
 * Personal data does not belong in this repository: it is pushed to a public remote, so a home directory that names its
 * owner, a chat handle, or a token is a leak the moment it is committed. The 2026-12-05 sweep found all three in files
 * a four-token grep never looked at, so the check now carries the shapes instead of a list of known values.
 *
 * Three rules, each one a shape only personal data has:
 *   home    an absolute home directory — /Users/<name>, /home/<name>, C:\Users\<name>. A few names are documented
 *           placeholders for docs and fixtures (PLACEHOLDER_HOMES below); any other name is somebody's account.
 *   handle  a chat handle with a numeric discriminator (`<name>_<4+ digits>`) — the shape the owner's own Discord
 *           username has. The literal handle is deliberately not spelled here: a checker that lists the value it hunts
 *           for is the leak it exists to stop.
 *   token   a credential's shape: Telegram/Discord bot tokens, OpenAI/Anthropic, GitHub, Slack, Google, AWS keys.
 *
 * Scans tracked files only (what a push publishes), skips binary and very large files. Prints one
 * `PERSONAL_DATA <file>:<line> <rule>` line per hit — never the matched text, which is the secret — and exits 1, or
 * `PERSONAL_DATA_OK <n> files` and exits 0. `DORI_PERSONAL_HANDLES` (comma separated) adds exact handles to the
 * `handle` rule for an owner whose usernames carry no discriminator.
 *
 * The gate is shape-only by design: the owner name itself is never written here, so a reintroduced literal is caught
 * by shape (`<name>_<4+ digits>`) or by `DORI_PERSONAL_HANDLES` in CI, never by a value baked into this file. When that
 * variable names no handle (a fork's pull_request has no secret), the run prints `PERSONAL_DATA_HANDLES_UNSET` on
 * stderr before scanning, so a skip is visible in the log instead of passing silently.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Rule = "home" | "handle" | "token";
export type Finding = { readonly file: string; readonly line: number; readonly rule: Rule };

/**
 * Names this repository deliberately uses as made-up accounts, each with the file that needs it. Nothing else goes here
 * without the same kind of reason: a wider list is a weaker check, and the point of the list is that a real account name
 * (this host's included) is never one of them.
 */
const PLACEHOLDER_HOMES = new Map<string, string>([
  ["test", "fixtures that only need some home: config.test.ts, fakes.ts, close-processes.test.ts"],
  ["example", "the spelled-out placeholder in docs and fixtures (/Users/example, /Users/example user)"],
  ["someone", "a path that could be anything: startup-screen tests, test/fake-omo-host.ts"],
  ["ana", "the sample owner of config.example.json and the tests that load it"],
  ["dori", "the product's own container account: examples/container/Dockerfile"],
  ["anna.tsai", "a dotted account name, so the startup-screen parser is tested with a dot in the path"],
  ["me", "short shell examples (/home/me): mcp-connect.test.ts"],
  ["you", "docs addressed to the reader (/Users/you)"],
  ["u", "the socket fixture in test/fake-omo-host.ts"],
  ["runner", "GitHub Actions' own account (/home/runner), never a person's"],
  ["x", "the shortest stand-in for a home or a CLI path: mac-tab and vault-guard fixtures"],
  ["root", "a CI container's account: images that run as root"],
  ["node", "the node image's account (/home/node): CIs running in it"],
  ["vscode", "the devcontainer image's account (/home/vscode)"],
]);

// No g flag on purpose: these are tested line by line, and a global regex keeps lastIndex between calls, so the
// line after a match would start mid-line and miss a second credential (2026-12-10 review).
const TOKENS: readonly RegExp[] = [
  /\b[0-9]{8,10}:[A-Za-z0-9_-]{30,}\b/, // telegram bot
  /\b[MN][A-Za-z0-9_-]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/, // discord bot
  /(?<![A-Za-z0-9])sk-(?:ant-)?[A-Za-z0-9_-]{20,}/, // openai sk-... and anthropic sk-ant-...
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // github
  /\bxox[abprs]-[0-9]{6,}/, // slack (a real one starts with its numeric id; fixtures such as xoxb-FIXTURE do not)
  /\bAIza[0-9A-Za-z_-]{30,}/, // google
  /\bAKIA[0-9A-Z]{16}\b/, // aws
];

// The name stops at anything that cannot be in one: a quote, a backtick, a bracket or a separator — a path written
// inside a string or a comment (`"/home/ana")`) must still yield just the name, not the closing punctuation.
const HOME = /(?<![A-Za-z0-9._-])\/(?:Users|home)\/([^/\s"'),;`]+)/g;
const WINDOWS_HOME = /(?<![A-Za-z0-9._-])[A-Za-z]:\\+Users\\+([^\\\s"'),;`]+)/g;
const HANDLE = /(?<![A-Za-z0-9._-])[A-Za-z][A-Za-z0-9._-]*_[0-9]{4,}(?![A-Za-z0-9])/g;

/** Says the exact-handle half of the gate was skipped, so a fork's green run does not read as the literal being absent. */
export const HANDS_OFF = "PERSONAL_DATA_HANDLES_UNSET";

const extraHandles = (env: string | undefined): readonly string[] =>
  (env ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);

/** An exact handle as a whole name: `room-owner` matches, `room-owner2` and `xroom-owner` do not. */
const exactHandle = (handle: string): RegExp =>
  new RegExp(`(?<![A-Za-z0-9._-])${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9._-])`);

/** A path segment that is a placeholder, not an account: `<name>`, `$(whoami)`, `${USER}`. */
const isPlaceholder = (name: string): boolean => PLACEHOLDER_HOMES.has(name.toLowerCase()) || /^[<$({]/.test(name);

/** True when a global pattern matches anywhere in `line`; lastIndex is reset so an earlier line cannot skip one. */
const anyMatch = (pattern: RegExp, line: string): boolean => {
  pattern.lastIndex = 0;
  return pattern.test(line);
};

/** Every personal-data hit in one file's text, with its 1-based line. */
export const scanText = (
  file: string,
  text: string,
  handles: readonly string[] = extraHandles(process.env["DORI_PERSONAL_HANDLES"]),
): readonly Finding[] => {
  const lines = text.split("\n");
  const out: Finding[] = [];
  for (const [i, line] of lines.entries()) {
    const at = { file, line: i + 1 } as const;
    if (TOKENS.some((re) => anyMatch(re, line))) out.push({ ...at, rule: "token" });
    if (handles.some((h) => anyMatch(exactHandle(h), line)) || anyMatch(HANDLE, line))
      out.push({ ...at, rule: "handle" });
    for (const pattern of [HOME, WINDOWS_HOME]) {
      pattern.lastIndex = 0;
      if (Array.from(line.matchAll(pattern)).some((m) => !isPlaceholder(m[1] ?? ""))) out.push({ ...at, rule: "home" });
    }
  }
  return out;
};

const tracked = (root: string): readonly string[] => {
  const r = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  if (r.exitCode !== 0) throw new Error(`git ls-files failed in ${root}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().split("\0").filter(Boolean);
};

/** Scans every tracked file under `root`. A file with a NUL byte is not text, and a file over 1 MiB is not ours. */
export const scanRepo = (
  root: string,
  files: readonly string[] = tracked(root),
  handles: readonly string[] = extraHandles(process.env["DORI_PERSONAL_HANDLES"]),
): { files: number; findings: readonly Finding[] } => {
  const findings: Finding[] = [];
  let read = 0;
  for (const file of files) {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(root, file));
    } catch {
      continue; // a tracked file can be missing from a sparse checkout; the push does not carry what we cannot read
    }
    if (bytes.byteLength > 1024 * 1024 || bytes.includes(0)) continue;
    read += 1;
    findings.push(...scanText(file, bytes.toString(), handles));
  }
  return { files: read, findings };
};

if (import.meta.main) {
  // A fork's pull_request carries no secret, so the list is empty and only the shape rule runs: say so, or a handle
  // written without its digits passes unseen (2026-12-11 review).
  if (extraHandles(process.env["DORI_PERSONAL_HANDLES"]).length === 0) {
    console.error(`${HANDS_OFF} DORI_PERSONAL_HANDLES names no handle: only the <name>_<digits> shape is checked.`);
  }
  const { files, findings } = scanRepo(process.cwd());
  for (const f of findings) console.log(`PERSONAL_DATA ${f.file}:${f.line} ${f.rule}`);
  if (findings.length > 0) process.exit(1);
  console.log(`PERSONAL_DATA_OK ${files} files`);
}

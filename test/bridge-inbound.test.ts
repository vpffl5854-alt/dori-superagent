/**
 * The bridge's inbound filter, run as the shell runs it: a log line from the receiver has to reach the lead, and
 * everything else has to stay out. The receiver writes `INBOUND discord <source> <channel> <guild> <id> [수신 | <name>]
 * "<json>" route=...` with no timestamp in front (cli-messenger.ts appends `formatInbound(i) + routeTag(...)`), so the
 * arm has to match at column zero; a fixture with a hand-added `[ts] ` there kept the arm green while it matched no
 * real line and the lead received nothing (2026-12-11 review).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatInbound } from "../skills/dori-mode/scripts/src/messenger/discord-message.ts";

const bridge = readFileSync(join(import.meta.dir, "..", "ops", "host", "슈퍼도리-디코브리지"), "utf8");

/** The case pattern the bridge applies to one log line, found rather than copied so a change here is tested there. */
const pattern = (): string => {
  const at = bridge.indexOf('case "$line" in');
  const end = bridge.indexOf("esac", at);
  // The arm is the line under the case header that starts the match; a comment line is not an arm.
  const arm = bridge
    .slice(at, end)
    .split("\n")
    .filter((l) => l.includes("INBOUND") && !l.trimStart().startsWith("#"))
    .at(0);
  return (arm ?? "").split(")")[0]?.trim() ?? "";
};

const OWNER = "zb";
/** The exact shape the receiver logs: formatInbound at column zero, then the router tag. */
// INBOUND discord <source> <channel> <guild> <id> [수신 | author] "<json>" route=... - no timestamp, no space between
// the id and the tag, and the body text also sits unquoted after the tag (2026-12-10 review).
const line = (who: string, text: string): string =>
  `INBOUND discord guild-1 channel-1 guild 123 [수신 | ${who}] ${JSON.stringify(text)} route=lead ${text}`;

const matches = (l: string): boolean => {
  const p = pattern();
  if (p === "") return false;
  // The pattern carries `$OWNER`; the shell expands it before the case runs, so it is expanded here too.
  const expanded = p.replaceAll("$OWNER", OWNER);
  return Bun.spawnSync(["bash", "-c", `case "$1" in ${expanded}) exit 0 ;; esac; exit 1`, "case", l]).exitCode === 0;
};

describe("bridge inbound filter", () => {
  test("the arm matches a line the receiver itself formats", () => {
    // Built by formatInbound, not by hand: a hand-made line is exactly how this fixture came to disagree with the
    // receiver in the first place (2026-12-10 review).
    // formatInbound returns the line as the log holds it; nothing is put in front of it.
    const real = formatInbound({
      source: "guild-1",
      channel: "channel-1",
      guild: "g",
      messageId: "123",
      author: OWNER,
      text: "리드 이거 봐",
    });
    expect(matches(real)).toBe(true);
    expect(matches(real.replace("리드", "잡담"))).toBe(false);
  });

  test("an empty owner is refused, never matched against everyone", () => {
    const text = bridge.slice(bridge.indexOf('if [ -z "$OWNER" ]'), bridge.indexOf("mkdir -p"));
    expect(text).toContain("exit 1");
  });
  test("an owner line asking the lead reaches the lead", () => {
    expect(matches(line(OWNER, "리드 이거 봐"))).toBe(true);
  });

  test("the owner is found in the home the installed jobs use, with only HOME set", () => {
    // This host keeps its config in ~/.dori-superagent and has no ~/.dori/config.json, so a fallback that stops at
    // ~/.dori left the bridge with no owner at all and it refused every message (2026-12-10 review).
    const home = mkdtempSync(join(tmpdir(), "bridge-home-"));
    try {
      mkdirSync(join(home, ".dori-superagent"), { recursive: true });
      writeFileSync(join(home, ".dori-superagent", "config.json"), JSON.stringify({ discordOwner: "o" }));
      // The function ends at the line that is a closing brace alone; an inner if-block has one too, so a first-brace
      // slice cut the body in half and the shell printed nothing.
      const start = bridge.indexOf("config_path() {");
      const fnLines: string[] = [];
      for (const l of bridge.slice(start).split("\n")) {
        fnLines.push(l);
        if (l === "}") break;
      }
      const fn = fnLines.join("\n");
      // "Only HOME set" means the lane's own DORI_* variables must not leak in, or they short-circuit the fallback.
      const env = Object.fromEntries(Object.entries(Bun.env).filter(([k]) => !k.startsWith("DORI_")));
      // The function is fed on stdin, not through -c: a definition and a call in one -c string is parsed as a command
      // named after the assignment, and the shell printed nothing at all.
      const out = Bun.spawnSync(["bash", "-s"], {
        env: { ...env, HOME: home },
        stdin: new TextEncoder().encode(`${fn}\nconfig_path\n`),
      })
        .stdout.toString()
        .trim();
      expect(out).toBe(join(home, ".dori-superagent", "config.json"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a bot line, another person's line and an owner line with no lead instruction stay out", () => {
    expect(matches(line("bot", "리드 이거 봐"))).toBe(false);
    expect(matches(line("someone2", "리드 이거 봐"))).toBe(false);
    expect(matches(line(OWNER, "그냥 잡담"))).toBe(false);
  });

  test("the message id is read from the word the receiver writes it in", () => {
    // send_line read the id with awk `{print $6}`, which was the channel for a line with no timestamp, and then
    // with `{print $7}`, which on this Mac's Korean locale was the wide [수신 tag: awk splits on the locale's
    // notion of space, so the bridge now splits the line itself (2026-12-11 review).
    const fn = bridge.slice(
      bridge.indexOf("send_line() {"),
      bridge.indexOf("\n}\n", bridge.indexOf("send_line() {")) + 1,
    );
    const idLine = fn.split("\n").find((l) => l.includes("words[")) ?? "";
    expect(idLine).toContain('id="${words[4]}"');
  });
});

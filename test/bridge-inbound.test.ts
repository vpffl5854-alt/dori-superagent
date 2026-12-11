import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatInbound } from "../skills/dori-mode/scripts/src/messenger/discord-message.ts";

const script = join(import.meta.dir, "..", "ops", "host", "슈퍼도리-디코브리지");
const bridge = readFileSync(script, "utf8");

const OWNER = "zb";
const line = (who: string, text: string): string =>
  `INBOUND discord guild-1 channel-1 guild 123 [수신 | ${who}] ${JSON.stringify(text)} route=lead ${text}`;

const pattern = (): string => {
  const arm = bridge
    .split("\n")
    .filter((l) => l.trimStart().startsWith("INBOUND\\ "))
    .at(0);
  return (arm ?? "").split(") ")[0]?.trim() ?? "";
};

const matches = (l: string): boolean => {
  const p = pattern().replaceAll("$OWNER", OWNER);
  return Bun.spawnSync(["bash", "-c", `case "$1" in ${p}) exit 0 ;; esac; exit 1`, "case", l]).exitCode === 0;
};

type Box = { root: string; home: string; log: string; calls: string; cleanup: () => void };

const box = (config: Record<string, unknown> = { discordOwner: OWNER }): Box => {
  const root = mkdtempSync(join(tmpdir(), "bridge-"));
  const home = join(root, "home");
  for (const d of [join(home, ".dori-superagent"), join(home, ".bun", "bin"), join(root, "logs")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".dori-superagent", "config.json"), JSON.stringify(config));
  const calls = join(root, "calls");
  const stub = join(home, ".bun", "bin", "bun");
  writeFileSync(
    stub,
    `#!/bin/bash\ninput=$(cat)\nprintf '%s|%s\\n' "$input" "$DORI_HOME" >> '${calls}'\nprintf 'DELIVERED\\n'\n`,
  );
  chmodSync(stub, 0o755);
  const log = join(root, "inbound.log");
  writeFileSync(log, "");
  return { root, home, log, calls, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

const env = (b: Box, extra: Record<string, string> = {}, owner: string | null = OWNER): Record<string, string> => {
  const base = Object.fromEntries(
    Object.entries(Bun.env).filter(([k, v]) => v !== undefined && !k.startsWith("DORI_") && k !== "SUPERDORI_OWNER"),
  ) as Record<string, string>;
  return {
    ...base,
    ...extra,
    HOME: b.home,
    ...(owner === null ? {} : { SUPERDORI_OWNER: owner }),
    SUPERDORI_INBOUND_LOG: b.log,
    SUPERDORI_BRIDGE_STATE: join(b.root, "offset"),
    SUPERDORI_BRIDGE_POLL: "0.05",
    DORI_HOST_HOME: b.root,
  };
};

const delivered = (b: Box): string[] =>
  existsSync(b.calls) ? readFileSync(b.calls, "utf8").trim().split("\n").filter(Boolean) : [];

/** Resolves once the stub has recorded `count` deliveries and, when given, the bridge log has `logged`; file watchers are the event, the timeout only bounds a failure. */
const untilDelivered = (b: Box, count: number, logged?: string, ms = 10000): Promise<string[]> =>
  new Promise((resolve, reject) => {
    const logFile = join(b.root, "logs", "superagent-bridge.log");
    const check = (): void => {
      const calls = delivered(b);
      const logOk = logged === undefined || (existsSync(logFile) && readFileSync(logFile, "utf8").includes(logged));
      if (calls.length >= count && logOk) {
        clearTimeout(timer);
        for (const w of watchers) w.close();
        resolve(calls);
      }
    };
    const watchers = [watch(b.root, check), watch(join(b.root, "logs"), check)];
    const timer = setTimeout(() => {
      for (const w of watchers) w.close();
      reject(new Error(`expected ${count} deliveries, saw ${delivered(b).length}`));
    }, ms);
    check();
  });

/** Runs the bridge over `lines`, then waits for `count` deliveries; the bridge is stopped afterwards. */
const runBridge = async (
  b: Box,
  lines: string[],
  count: number,
  extra: Record<string, string> = {},
  logged?: string,
): Promise<string[]> => {
  const child = Bun.spawn(["/bin/bash", script], {
    cwd: b.home,
    env: env(b, extra),
    stdout: "ignore",
    stderr: "ignore",
  });
  writeFileSync(b.log, lines.map((l) => `${l}\n`).join(""));
  try {
    return await untilDelivered(b, count, logged);
  } finally {
    child.kill();
    await child.exited;
  }
};

describe("bridge inbound filter", () => {
  test("the arm matches a line the receiver itself formats", () => {
    const real = formatInbound({
      source: "guild",
      channel: "channel-1",
      guild: "g",
      messageId: "123",
      author: OWNER,
      authorIsBot: false,
      text: "리드 이거 봐",
    });
    expect(matches(real)).toBe(true);
    expect(matches(real.replace("리드", "잡담"))).toBe(false);
  });

  test("an owner line asking the lead matches, a bot or another person's does not", () => {
    expect(matches(line(OWNER, "리드 이거 봐"))).toBe(true);
    expect(matches(line("bot", "리드 이거 봐"))).toBe(false);
    expect(matches(line("someone2", "리드 이거 봐"))).toBe(false);
    expect(matches(line(OWNER, "그냥 잡담"))).toBe(false);
  });

  test("an empty owner is refused, never matched against everyone", () => {
    const text = bridge.slice(bridge.indexOf('if [ -z "$OWNER" ]'), bridge.indexOf("mkdir -p"));
    expect(text).toContain("exit 1");
  });

  test("the owner is found in the product's own config path with only HOME set", () => {
    const home = mkdtempSync(join(tmpdir(), "bridge-home-"));
    try {
      mkdirSync(join(home, ".dori-superagent"), { recursive: true });
      writeFileSync(join(home, ".dori-superagent", "config.json"), JSON.stringify({ discordOwner: "o" }));
      const start = bridge.indexOf("config_path() {");
      const fnLines: string[] = [];
      for (const l of bridge.slice(start).split("\n")) {
        fnLines.push(l);
        if (l === "}") break;
      }
      const base = Object.fromEntries(Object.entries(Bun.env).filter(([k]) => !k.startsWith("DORI_")));
      const out = Bun.spawnSync(["bash", "-s"], {
        env: { ...base, HOME: home },
        stdin: new TextEncoder().encode(`${fnLines.join("\n")}\nconfig_path\n`),
      })
        .stdout.toString()
        .trim();
      expect(out).toBe(join(home, ".dori-superagent", "config.json"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the message id is the sixth field the receiver writes", () => {
    const real = formatInbound({
      source: "guild",
      channel: "channel-1",
      guild: "g",
      messageId: "1580724581117989055",
      author: OWNER,
      authorIsBot: false,
      text: "리드 봐",
    });
    const id = Bun.spawnSync(["bash", "-c", `printf '%s' "$1" | awk '{print $6}'`, "x", real]).stdout.toString().trim();
    expect(id).toBe("1580724581117989055");
  });
});

describe("the bridge delivers what the receiver logs", () => {
  test("the line the receiver formats reaches the lead, logged with its id", async () => {
    const b = box();
    try {
      const real = formatInbound({
        source: "guild",
        channel: "channel-1",
        guild: "g",
        messageId: "1580724581117989055",
        author: OWNER,
        authorIsBot: false,
        text: "리드 이거 봐",
      });
      const calls = await runBridge(b, [real], 1, {}, "1580724581117989055 DELIVERED");
      expect(calls).toEqual([`${real}|${realpathSync(join(b.home, ".dori-superagent"))}`]);
      const log = readFileSync(join(b.root, "logs", "superagent-bridge.log"), "utf8");
      expect(log).toContain("1580724581117989055 DELIVERED");
    } finally {
      b.cleanup();
    }
  });

  test("a bot, another person and an owner line without the lead word stay out", async () => {
    const b = box();
    try {
      const sentinel = line(OWNER, "리드 마지막");
      const calls = await runBridge(
        b,
        [line("bot", "리드 이거 봐"), line("someone2", "리드 이거 봐"), line(OWNER, "그냥 잡담"), sentinel],
        1,
      );
      expect(calls).toEqual([`${sentinel}|${realpathSync(join(b.home, ".dori-superagent"))}`]);
    } finally {
      b.cleanup();
    }
  });

  test("a relative DORI_HOME is made absolute before it becomes the inbox root", async () => {
    const b = box();
    try {
      mkdirSync(join(b.home, "rel-store"), { recursive: true });
      writeFileSync(join(b.home, "rel-store", "config.json"), JSON.stringify({ discordOwner: OWNER }));
      const calls = await runBridge(b, [line(OWNER, "리드 봐")], 1, { DORI_HOME: "rel-store" });
      expect(calls).toEqual([`${line(OWNER, "리드 봐")}|${realpathSync(join(b.home, "rel-store"))}`]);
    } finally {
      b.cleanup();
    }
  });

  test("no owner anywhere means the bridge refuses to start and names the config", () => {
    const b = box({});
    try {
      const r = Bun.spawnSync(["/bin/bash", script], { cwd: b.home, env: env(b, {}, null), timeout: 4000 });
      expect([r.exitCode, r.stderr.toString().includes("discordOwner")]).toEqual([1, true]);
    } finally {
      b.cleanup();
    }
  });
});

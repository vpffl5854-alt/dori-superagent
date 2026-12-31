import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultConfig } from "../src/config.ts";
import { sessionDirFor } from "../src/session-id.ts";
import { sessionPathForPane } from "../src/messenger/pane.ts";
import { thisBootAtMs } from "../src/messenger/session-log.ts";
import type { ChosenRuntimes } from "../src/run.ts";

const ROOM_CWD = "/Users/example/.dori-superagent/workspace";

const withState = async (run: (stateDir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "discord-lead-answers-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("the room's pane is found by its name when a restart gave it a new address", () =>
  withState(async (stateDir) => {
    const sessionsDir = join(stateDir, "sessions");
    const dir = sessionDirFor(sessionsDir, ROOM_CWD);
    const id = "01234567-89ab-cdef-0123-456789abcdef";
    const roomLog = join(dir, `2026-11-17T10-00-00-000Z_${id}.jsonl`);
    mkdirSync(join(dir, "session-holders", id), { recursive: true });
    writeFileSync(roomLog, "");
    writeFileSync(
      join(dir, "session-holders", id, "4242.json"),
      JSON.stringify({ pid: 4242, bootAtMs: thisBootAtMs() }),
    );
    const rts = {
      for: () => ({
        list: async () => [
          { ref: { runtime: "hc", id: "t1t" }, name: "lead", cwd: "/tmp/lead" },
          { ref: { runtime: "hc", id: "t99" }, name: "discord-chat", cwd: ROOM_CWD },
        ],
        probe: async (ref: { readonly id: string }) => ({
          status: "idle" as const,
          shellInFront: false,
          ...(ref.id === "t99" ? { foreground: [{ name: "omo", argv: ["omo"], pid: 4242 }] } : {}),
        }),
      }),
    } as unknown as ChosenRuntimes;
    const base = { ...defaultConfig(stateDir), runtime: "hc" as const, leadPane: "discord-chat", sessionsDir };
    expect(await sessionPathForPane({ ...base, defaultCwd: "/tmp/elsewhere" }, rts)).toBe(roomLog);
    expect(await sessionPathForPane({ ...base, leadPane: "hc:t1t", defaultCwd: "/tmp/lead" }, rts)).toBeUndefined();
    expect(await sessionPathForPane({ ...base, leadPane: "nobody", defaultCwd: ROOM_CWD }, rts)).toBeUndefined();
  }));

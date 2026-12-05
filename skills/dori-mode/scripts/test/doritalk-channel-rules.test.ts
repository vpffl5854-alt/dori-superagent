/**
 * 도리톡's channel rules: the answer goes back to that bot's room, and an answer past the body limit is cut into parts
 * (one `doritalk-say` per part) instead of one over-long post.
 */
import { expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";

import { killGrandchild } from "./run-fixtures.ts";
import { join } from "node:path";

import { postAnswer } from "../src/messenger/channel.ts";
import { doritalkChannel, MAX_DORITALK_CHARS } from "../src/messenger/doritalk-channel.ts";
import { type Ran, run as realRun, type Runner } from "../src/run.ts";
import { withState } from "./channel-fakes.ts";

const recorder = () => {
  const calls: string[][] = [];
  const run: Runner = async (argv): Promise<Ran> => {
    calls.push([...argv]);
    return { code: 0, out: "", err: "" };
  };
  return { calls, channel: doritalkChannel({ say: "/bin/doritalk-say", run }) };
};

test("an answer is posted to that bot's room in one command", async () => {
  const { calls, channel } = recorder();
  await channel.post({ platform: "doritalk", room: "m_dori", messageId: "88" }, "답", true);
  expect(calls).toEqual([["/bin/doritalk-say", "--as", "m_dori", "답"]]);
});

test("an answer that starts with a dash is still the body, not a flag", async () => {
  const { calls, channel } = recorder();
  const body = "- 빌드는 node 22 로 올리면 다시 돈다.";
  await channel.post({ platform: "doritalk", room: "m_dori", messageId: "88" }, body, true);
  expect(calls).toEqual([["/bin/doritalk-say", "--as", "m_dori", body]]);
});

test("a say that never returns is cut off, so one stuck post cannot stall every later answer", () =>
  withState(async (stateDir) => {
    // A real command that really hangs, run through the real runner, shaped like the shipped `doritalk-say`: a shell
    // that forks its transport rather than becoming it. run.ts kills only the shell, so the forked `sleep` keeps the
    // pipes open; the budget must still hold. No wall-clock assertion: a runner that waited for the pipes would hang
    // past this test's own timeout and fail it. Every forked pid is appended (the room notice runs the script a second
    // time) so none outlives the test, and the 1s budget leaves a fresh script time to fork before the kill.
    const hang = join(stateDir, "hang.sh");
    const pidFile = join(stateDir, "grandchild.pid");
    writeFileSync(hang, `#!/bin/bash\nsleep 30 &\necho $! >> ${pidFile}\nwait\n`);
    chmodSync(hang, 0o755);
    const channel = doritalkChannel({ say: hang, run: realRun, sendTimeoutMs: 1_000 });
    try {
      await expect(channel.post({ platform: "doritalk", room: "m_dori", messageId: "88" }, "답", true)).rejects.toThrow(
        /doritalk-say failed for m_dori \(124\)/,
      );
    } finally {
      killGrandchild(pidFile);
    }
  }));

test("a body that is exactly a mode word is refused, not sent for doritalk-say to read as a flag", () =>
  withState(async () => {
    const { calls, channel } = recorder();
    await expect(
      channel.post({ platform: "doritalk", room: "m_dori", messageId: "88" }, "--status", true),
    ).rejects.toThrow(/read the body --status as a mode flag/);
    // The room is told; the flag word itself never reaches the command as an answer.
    expect(calls.some((c) => c[3] === "--status")).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[3]).toContain("올리지 못했어요");
  }));

test("an answer past the body limit is posted in parts, one command each", async () => {
  const { calls, channel } = recorder();
  expect(channel.limit).toBe(MAX_DORITALK_CHARS);
  await postAnswer(
    channel,
    { platform: "doritalk", room: "m_dori", messageId: "88" },
    "가".repeat(MAX_DORITALK_CHARS + 100),
  );
  expect(calls).toHaveLength(2);
  expect(calls[0]?.[3]).toContain("…(이어서)");
});

/**
 * 도리톡's channel rules: the answer goes back to that bot's room, and an answer past the body limit is cut into parts
 * (one `doritalk-say` per part) instead of one over-long post.
 */
import { expect, test } from "bun:test";

import { postAnswer } from "../src/messenger/channel.ts";
import { doritalkChannel, MAX_DORITALK_CHARS } from "../src/messenger/doritalk-channel.ts";
import type { Ran, Runner } from "../src/run.ts";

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

test("a say that never returns is cut off, so one stuck post cannot stall every later answer", async () => {
  const seen: { argv: readonly string[]; timeoutMs?: number }[] = [];
  const run: Runner = async (argv, opts): Promise<Ran> => {
    seen.push({ argv: [...argv], ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }) });
    return { code: 124, out: "", err: "" };
  };
  const channel = doritalkChannel({ say: "/bin/doritalk-say", run });
  await expect(channel.post({ platform: "doritalk", room: "m_dori", messageId: "88" }, "답", true)).rejects.toThrow(
    /doritalk-say failed for m_dori \(124\)/,
  );
  expect(seen).toHaveLength(1);
  expect(seen[0]?.timeoutMs).toBeGreaterThan(0);
});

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

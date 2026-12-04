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

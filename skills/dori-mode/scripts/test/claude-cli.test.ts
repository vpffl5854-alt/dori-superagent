import { expect, test } from "bun:test";

import { askClaude, claudeBlocks, claudeResult } from "../src/claude-cli.ts";
import { withImage } from "../src/omo-provider.ts";

test("a question becomes Anthropic blocks: plain text, or text then a base64 image", () => {
  expect(claudeBlocks("안녕")).toEqual([{ type: "text", text: "안녕" }]);
  expect(claudeBlocks(withImage("뭐야", new Uint8Array([1, 2]), "image/png"))).toEqual([
    { type: "text", text: "뭐야" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AQI=" } },
  ]);
});

test("the answer is the last result event; an error result, a failed run or no result is an error", () => {
  const ok = ['{"type":"system"}', '{"type":"result","result":" 3 ","is_error":false}'].join("\n");
  expect(claudeResult(ok, 0, "")).toEqual({ text: "3" });
  expect(claudeResult('{"type":"result","result":"limit reached","is_error":true}', 1, "")).toEqual({
    error: "claude: limit reached",
  });
  expect(claudeResult("", 1, "not logged in")).toEqual({ error: "claude: not logged in" });
});

test("the CLI gets the question as stream-json on stdin, with no tools and one turn", async () => {
  const dir = `${process.env["TMPDIR"] ?? "/tmp"}/claude-cli-test-${process.pid}`;
  await Bun.write(
    `${dir}/claude`,
    `#!/bin/sh\necho "$*" > "${dir}/args"\ncat > "${dir}/stdin"\necho '{"type":"result","result":"ok","is_error":false}'\n`,
  );
  Bun.spawnSync(["chmod", "+x", `${dir}/claude`]);
  expect(await askClaude("claude-sonnet-5-5", "질문", 10_000, `${dir}/claude`)).toEqual({ text: "ok" });
  const args = await Bun.file(`${dir}/args`).text();
  expect(args).toContain("--model claude-sonnet-5-5");
  expect(args).toContain("--input-format stream-json");
  expect(args).toContain("--max-turns 1");
  expect(JSON.parse(await Bun.file(`${dir}/stdin`).text()).message.content).toEqual([{ type: "text", text: "질문" }]);
  Bun.spawnSync(["rm", "-rf", dir]);
});

test("a CLI that runs past the time limit is stopped and the error says it timed out", async () => {
  const dir = `${process.env["TMPDIR"] ?? "/tmp"}/claude-cli-slow-${process.pid}`;
  await Bun.write(`${dir}/claude`, "#!/bin/sh\nexec sleep 5\n");
  Bun.spawnSync(["chmod", "+x", `${dir}/claude`]);
  expect(await askClaude("m", "q", 200, `${dir}/claude`)).toEqual({ error: "claude: timed out after 200ms" });
  Bun.spawnSync(["rm", "-rf", dir]);
});

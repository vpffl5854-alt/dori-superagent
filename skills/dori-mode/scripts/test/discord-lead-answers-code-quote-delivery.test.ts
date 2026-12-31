import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type DoriConfig, defaultConfig } from "../src/config.ts";
import { startDiscordReplies } from "../src/messenger/discord-answers.ts";
import { Discord } from "../src/messenger/discord.ts";
import type { Http, HttpRequest, HttpResponse } from "../src/messenger/http.ts";
import type { ChosenRuntimes } from "../src/run.ts";

const ok = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });

const fakeHttp = (script: (req: HttpRequest, n: number) => HttpResponse) => {
  const seen: HttpRequest[] = [];
  const http: Http = async (req) => {
    seen.push(req);
    return script(req, seen.length);
  };
  return { http, seen };
};

const config = (stateDir: string): DoriConfig => ({
  ...defaultConfig("/tmp/dori-bot-replies"),
  stateDir,
  leadPane: "",
  discordSelfId: "dori-id",
});

const repliesFor = (
  http: Http,
  stateDir: string,
  leadPane: string,
  rts: ChosenRuntimes,
  rest: { readonly pollMs?: number; readonly sessionPath?: () => Promise<string | undefined> } = {},
) =>
  startDiscordReplies(
    new Discord(http, { now: () => 0, sleep: async () => {} }, "t"),
    stateDir,
    { ...config(stateDir), leadPane },
    rest.sessionPath,
    rts,
    rest.pollMs,
  );

const withState = async (run: (stateDir: string) => Promise<void> | void): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "discord-lead-answers-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("a room message quoting code still reaches the lane, with look-alikes for the backtick and $(", () =>
  withState(async (stateDir) => {
    const sessionLog = join(stateDir, "lead.jsonl");
    writeFileSync(sessionLog, "");
    const delivered: string[] = [];
    const rts = {
      for: () => ({
        list: async () => [{ ref: { runtime: "hc", id: "t74" }, status: "idle" }],
        deliver: async (_ref: unknown, text: string) => {
          delivered.push(text);
          return { kind: "delivered" };
        },
        read: async () => "",
      }),
    } as unknown as ChosenRuntimes;
    const { http } = fakeHttp(() => ok({ id: "99" }));
    const replies = repliesFor(http, stateDir, "hc:t74", rts, { pollMs: 10 });
    try {
      const ok = await replies.enqueue({
        channel: "c1",
        messageId: "12",
        sessionPath: sessionLog,
        author: "상디",
        text: "모델은 `deepseek-v4.1` 이고 $(whoami) 는 실행 안 됨",
      });
      expect(ok).toBe(true);
    } finally {
      replies.stop();
    }
    expect(delivered.join("\n")).toContain("모델은 ˋdeepseek-v4.1ˋ 이고 $ (whoami) 는 실행 안 됨");
    expect(delivered.join("\n")).not.toMatch(/`|\$\(/);
  }));

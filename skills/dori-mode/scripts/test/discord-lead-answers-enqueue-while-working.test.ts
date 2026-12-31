import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const posts = (seen: readonly HttpRequest[]) => seen.filter((req) => req.method === "POST");
const sent = (req: HttpRequest | undefined) => JSON.parse(String(req?.body)) as Record<string, unknown>;

const config = (stateDir: string): DoriConfig => ({
  ...defaultConfig("/tmp/dori-bot-replies"),
  stateDir,
  leadPane: "",
  discordSelfId: "dori-id",
});

const assistant = (text: string) =>
  `${JSON.stringify({ message: { role: "assistant", content: [{ type: "text", text }] } })}\n`;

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

test("a message enqueued while the lead is working still posts that message's own answer", () =>
  withState(async (stateDir) => {
    const sessionLog = join(stateDir, "lead.jsonl");
    writeFileSync(sessionLog, assistant("첫 답"));
    const { http, seen } = fakeHttp(() => ok({ id: "99" }));
    let status = "working";
    const rts = {
      for: () => ({
        list: async () => [{ ref: { runtime: "hc", id: "t1t" }, status }],
        deliver: async () => ({ kind: "delivered" }),
        read: async () => "",
      }),
    } as unknown as ChosenRuntimes;
    const replies = repliesFor(http, stateDir, "hc:t1t", rts);
    try {
      appendFileSync(sessionLog, assistant("이 메시지의 답"));
      expect(await replies.enqueue({ channel: "c1", messageId: "10", sessionPath: sessionLog })).toBe(true);
      appendFileSync(sessionLog, assistant("다음 메시지의 답"));
      await Bun.sleep(200);
      status = "idle";
      const deadline = Date.now() + 5_000;
      while (posts(seen).length === 0 && Date.now() < deadline) await Bun.sleep(20);
    } finally {
      replies.stop();
    }
    expect(posts(seen)).toHaveLength(1);
    expect(sent(posts(seen)[0])["content"]).toBe("다음 메시지의 답");
  }));

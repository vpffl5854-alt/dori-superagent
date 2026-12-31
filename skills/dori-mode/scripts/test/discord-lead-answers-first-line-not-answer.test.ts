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

test("the line the pane writes first is not the answer: the room gets the last one, once the turn is over", () =>
  withState(async (stateDir) => {
    const sessionLog = join(stateDir, "lead.jsonl");
    writeFileSync(sessionLog, "");
    const { http, seen } = fakeHttp(() => ok({ id: "99" }));
    let status = "idle";
    let workingReads = 0;
    const rts = {
      for: () => ({
        list: async () => {
          if (status === "working") workingReads++;
          return [{ ref: { runtime: "hc", id: "t74" }, status }];
        },
        deliver: async () => ({ kind: "delivered" }),
        read: async () => "",
      }),
    } as unknown as ChosenRuntimes;
    const replies = repliesFor(http, stateDir, "hc:t74", rts, { pollMs: 10 });
    try {
      expect(await replies.enqueue({ channel: "c1", messageId: "11", sessionPath: sessionLog })).toBe(true);
      status = "working";
      appendFileSync(sessionLog, assistant("방 글 하나 왔네 — 본문 확인하고 바로 답할게."));
      while (workingReads < 5) await Bun.sleep(5);
      expect(posts(seen)).toHaveLength(0);
      appendFileSync(sessionLog, assistant("sume은 이름이 같은 게 둘이라 어느 쪽인지에 따라 답이 갈려."));
      status = "idle";
      const deadline = Date.now() + 3_000;
      while (posts(seen).length === 0 && Date.now() < deadline) await Bun.sleep(5);
    } finally {
      replies.stop();
    }
    expect(posts(seen)).toHaveLength(1);
    expect(sent(posts(seen)[0])["content"]).toBe("sume은 이름이 같은 게 둘이라 어느 쪽인지에 따라 답이 갈려.");
  }));

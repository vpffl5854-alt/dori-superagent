import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("internal bridge notes are skipped, the final reply posts once, and pending state is cleared", () =>
  withState(async (stateDir) => {
    const sessionLog = join(stateDir, "lead.jsonl");
    writeFileSync(sessionLog, "");
    const { http, seen } = fakeHttp(() => ok({ id: "99" }));
    let status = "idle";
    const rts = {
      for: () => ({
        list: async () => [{ ref: { runtime: "hc", id: "t88" }, status }],
        deliver: async () => ({ kind: "delivered" }),
        read: async () => "",
      }),
    } as unknown as ChosenRuntimes;
    const replies = repliesFor(http, stateDir, "hc:t88", rts, { pollMs: 10 });
    try {
      expect(await replies.enqueue({ channel: "c1", messageId: "13", sessionPath: sessionLog })).toBe(true);
      status = "working";
      appendFileSync(sessionLog, assistant("지금 확인한 내용은 이 답 하나입니다."));
      appendFileSync(
        sessionLog,
        assistant(
          "Now: 내부 판단을 기록합니다.\n내부 메모: 답장 배관을 확인하는 중입니다.\n내부 판단: state/discord-reply-pending.json을 직접 덮어쓰지 않습니다.",
        ),
      );
      status = "idle";
      const deadline = Date.now() + 3_000;
      while (posts(seen).length === 0 && Date.now() < deadline) await Bun.sleep(5);
      const pendingPath = join(stateDir, "discord-reply-pending.json");
      while (Date.now() < deadline) {
        try {
          if (readFileSync(pendingPath, "utf8").trim() === "[]") break;
        } catch {}
        await Bun.sleep(5);
      }
    } finally {
      replies.stop();
    }
    expect(posts(seen)).toHaveLength(1);
    expect(sent(posts(seen)[0])["content"]).toBe("지금 확인한 내용은 이 답 하나입니다.");
    expect(JSON.parse(readFileSync(join(stateDir, "discord-reply-pending.json"), "utf8"))).toEqual([]);
  }));

import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

test("a room message with no log for the pane is logged as not handed over", () =>
  withState(async (stateDir) => {
    const { http, seen } = fakeHttp(() => ok({ id: "99" }));
    const rts = { for: () => ({ list: async () => [] }) } as unknown as ChosenRuntimes;
    const replies = repliesFor(http, stateDir, "hc:t1t", rts, { sessionPath: async () => undefined });
    try {
      const handed = await replies.enqueueResolved({
        source: "guild",
        channel: "c1",
        guild: "g1",
        messageId: "31",
        author: "지브",
        authorIsBot: false,
        text: "이거 봐줘",
      });
      expect(handed).toBe(false);
    } finally {
      replies.stop();
    }
    expect(readFileSync(join(stateDir, "discord-replies.log"), "utf8")).toContain(
      "no session log for the room's pane; 31 not handed over",
    );
    expect(posts(seen)).toHaveLength(0);
  }));

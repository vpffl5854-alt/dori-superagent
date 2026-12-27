/** 2026-12-27: what went to Telegram (files, shorts) goes to 키키, and a refused post is tried again. */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DoritalkDeps } from "../src/briefing-doritalk.ts";
import { postDoritalkFile, retried } from "../src/doritalk-notify.ts";
import { shortsSender } from "../src/shorts-sender.ts";
import { config, withState } from "./channel-fakes.ts";

const hub = (status = 200) => {
  const sent: Record<string, string>[] = [];
  const deps: DoritalkDeps = {
    key: async () => "k",
    fetch: (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/hub/state"))
        return Response.json({ bots: [{ id: "m_b", room_id: "r_dori", name: "도리" }] });
      sent.push(JSON.parse(String(init?.body)) as Record<string, string>);
      return new Response("{}", { status });
    }) as DoritalkDeps["fetch"],
  };
  return { deps, sent };
};

test("a file goes to 키키 as a data URL with its name", () =>
  withState(async (dir) => {
    const path = join(dir, "안내.pdf");
    writeFileSync(path, "abc");
    const { deps, sent } = hub();
    expect(await postDoritalkFile(config(dir), "[Devin] 안내", path, deps)).toBe("sent");
    expect(sent[0]?.["file"]).toBe("data:application/pdf;base64,YWJj");
    expect(sent[0]?.["name"]).toBe("안내.pdf");
    expect(sent[0]?.["text"]).toContain("[Devin] 안내");
  }));

test("a file over 키키's size is refused before it is sent", () =>
  withState(async (dir) => {
    const path = join(dir, "big.mp4");
    writeFileSync(path, new Uint8Array(6_100_000));
    const { deps, sent } = hub();
    expect(await postDoritalkFile(config(dir), "영상", path, deps)).not.toBe("sent");
    expect(sent).toHaveLength(0);
  }));

test("shorts text and video go to 키키, not to the Telegram command", () =>
  withState(async (dir) => {
    const path = join(dir, "out.mp4");
    writeFileSync(path, "v");
    const { deps, sent } = hub();
    const sender = shortsSender(
      { sendChat: "1", sendTextArgv: ["false"], sendVideoArgv: ["false"] } as never,
      config(dir),
      deps,
    );
    expect(await sender?.text("주제")).toBe("kiki");
    expect(await sender?.video(path, "제목")).toBe("kiki");
    expect(sent).toHaveLength(2);
  }));

test("a refused post is tried again until it goes, and gives up after three", async () => {
  const answers = ["도리톡에 못 올렸어요 (429)", "sent"];
  expect(await retried(async () => answers.shift() ?? "x", 3, 0)).toBe("sent");
  let calls = 0;
  expect(await retried(async () => `no ${++calls}`, 3, 0)).toBe("no 3");
});

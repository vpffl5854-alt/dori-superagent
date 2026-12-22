/** 키키 아이폰 승인 카드 시험: approve iphone 이 키키로 사진·질문·[진행][버리기] 를 보내고, 키키가 실패하면 텔레그램으로 받친다(가짜 hub·가짜 텔레그램만). */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const TG_PRELOAD = join(import.meta.dir, "fixtures", "iphone", "fake-telegram.ts");
// 진짜 8x8 PNG(시험 사진도 유효한 그림이어야 화면에 ? 가 안 그려진다).
const SHOT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGOQm3YHKxpiEgDjgmQBC4Y8DAAAAABJRU5ErkJggg==";

// 가짜 텔레그램 preload 가 적는 로그: 그 글이 보일 때까지 파일 변경을 듣는다(고정 sleep 없이).
const waitLog = (dir: string, file: string, needle: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const check = () => {
      const s = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (!s.includes(needle)) return;
      w.close();
      resolve(s);
    };
    const w = watch(dir, () => {
      try {
        check();
      } catch (e) {
        w.close();
        reject(e);
      }
    });
    w.on("error", reject);
    try {
      check();
    } catch (e) {
      w.close();
      reject(e);
    }
  });

const tokOf = (dir: string) => {
  const token = join(dir, "tok");
  writeFileSync(token, "000:FAKE", { mode: 0o600 });
  chmodSync(token, 0o600);
  return token;
};

test("approve iphone: 키키로 [진행]/[버리기](ip:go/drop) 승인 요청을 보낸다(가짜 hub)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-iphone-kiki-"));
  const got: Record<string, unknown>[] = [];
  let ask!: (b: Record<string, unknown>) => void;
  const asked = new Promise<Record<string, unknown>>((r) => {
    ask = r;
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/api/hub/state")
        return Response.json({ bots: [{ id: "b_m", room_id: "r_dori", name: "맥손" }] });
      if (u.pathname === "/api/hub/send") {
        const body = (await req.json()) as Record<string, unknown>;
        got.push(body);
        if (Array.isArray(body["btns"])) ask(body);
        return Response.json({ id: 7 });
      }
      return new Response("nope", { status: 404 });
    },
  });
  try {
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        stateDir: join(dir, "state"),
        mac: { doritalk: { api: `http://127.0.0.1:${server.port}/api` } },
      }),
    );
    const p = Bun.spawn(["bun", CLI, "approve", "iphone", "결제", "결제 버튼"], {
      env: { ...process.env, DORI_CONFIG: config, DORITALK_HUB_KEY: "test-hub" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const body = await asked;
    expect(got.length).toBeGreaterThan(0);
    expect(body).toMatchObject({ member: "b_m" });
    const btns = body["btns"] as { _l: string; _c: string }[];
    expect(btns.map((b) => b._l)).toEqual(["진행", "버리기"]);
    expect(btns[0]!._c).toMatch(/^ip:go:m[0-9a-z]{4,20}$/);
    expect(btns[1]!._c).toMatch(/^ip:drop:m[0-9a-z]{4,20}$/);
    expect(String(body["text"])).toContain("결제");
    p.kill("SIGTERM");
    expect(await p.exited).toBe(1);
  } finally {
    void server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

test("approve iphone: 키키가 실패하면 텔레그램으로 받친다(가짜 hub 500 + 가짜 텔레그램)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-iphone-fb-"));
  const bad = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("down", { status: 500 }) });
  try {
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        stateDir: join(dir, "state"),
        mac: { doritalk: { api: `http://127.0.0.1:${bad.port}/api` } },
        dorichat: { tokenFile: tokOf(dir), ownerId: 1, chatId: 1 },
      }),
    );
    const log = join(dir, "tg.log");
    const p = Bun.spawn(["bun", "--preload", TG_PRELOAD, CLI, "approve", "iphone", "결제", "결제 버튼"], {
      env: { ...process.env, DORI_CONFIG: config, DORITALK_HUB_KEY: "test-hub", FAKE_TG_LOG: log },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await waitLog(dir, log, "ip:go");
    expect(out).toContain("sendMessage");
    expect(out).toContain("ip:drop");
    p.kill("SIGTERM");
    expect(await p.exited).toBe(1);
  } finally {
    void bad.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

test("approve iphone: 사진은 키키로 갔는데 질문이 실패하면 텔레그램으로 받치며 사진도 그쪽으로 다시 보낸다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dori-iphone-split-"));
  const got: Record<string, unknown>[] = [];
  const hub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/api/hub/state")
        return Response.json({ bots: [{ id: "b_m", room_id: "r_dori", name: "맥손" }] });
      if (u.pathname === "/api/hub/send") {
        const body = (await req.json()) as Record<string, unknown>;
        got.push(body);
        // 사진은 받고 질문(글)은 거절: say 가 실패해 텔레그램으로 받치는 길.
        return body["photo"] ? Response.json({ id: 7 }) : new Response("nope", { status: 500 });
      }
      return new Response("nope", { status: 404 });
    },
  });
  try {
    const shotDir = mkdtempSync(join(tmpdir(), "dori-iphone-"));
    chmodSync(shotDir, 0o700);
    const shot = join(shotDir, "screen.png");
    writeFileSync(shot, Buffer.from(SHOT_PNG, "base64"), { mode: 0o600 });
    chmodSync(shot, 0o600);
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        stateDir: join(dir, "state"),
        mac: { doritalk: { api: `http://127.0.0.1:${hub.port}/api` } },
        dorichat: { tokenFile: tokOf(dir), ownerId: 1, chatId: 1 },
      }),
    );
    const log = join(dir, "tg.log");
    const p = Bun.spawn(
      [
        "bun",
        "--preload",
        TG_PRELOAD,
        CLI,
        "approve",
        "iphone",
        "--kind",
        "결제",
        "--target",
        "결제 버튼",
        `--shot=${shot}`,
      ],
      {
        env: { ...process.env, DORI_CONFIG: config, DORITALK_HUB_KEY: "test-hub", FAKE_TG_LOG: log },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const out = await waitLog(dir, log, "ip:go");
    expect(got.some((b) => b["photo"])).toBe(true);
    expect(out).toContain("sendPhoto");
    expect(out).toContain("sendMessage");
    expect(out.indexOf("sendPhoto")).toBeLessThan(out.indexOf("sendMessage"));
    p.kill("SIGTERM");
    expect(await p.exited).toBe(1);
  } finally {
    void hub.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

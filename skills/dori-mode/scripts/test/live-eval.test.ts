/** The live scenarios against fakes: a real answer passes, a missing one fails at its budget, a missing permission skips. */
import { expect, test } from "bun:test";

import { question, runEval, saysNumber } from "../src/live-eval.ts";
import { browserRead, discordRoom, doritalkRoom, macHead } from "../src/live-eval-scenarios.ts";
import { fakeDeps, reply, SETTINGS } from "./live-eval-fakes.ts";

test("only the number itself counts: 142, 420 or a status line holding 42 is not an answer of 42", () => {
  expect(saysNumber("답은 42", "42")).toBe(true);
  expect(saysNumber("42", "42")).toBe(true);
  expect(saysNumber("142", "42")).toBe(false);
  expect(saysNumber("420개", "42")).toBe(false);
  expect(saysNumber("#42 리뷰 끝, 다음은 7번", "42")).toBe(false);
});

test("Discord without Manage Webhooks is skipped, not failed, and says what the owner can do", async () => {
  const { deps } = fakeDeps((url) => (url.endsWith("/webhooks") ? reply({ message: "Missing Permissions" }, 403) : {}));
  const r = await discordRoom(deps, SETTINGS);
  expect(r.status).toBe("skip");
  expect(r.detail).toContain("웹후크 관리");
});

test("Discord: the room is asked through the webhook, and Dori's answer in that room passes", async () => {
  let polls = 0;
  let asked = { text: "", answer: "" };
  const f = fakeDeps((url, init) => {
    if (url.endsWith("/channels/C1/webhooks")) return { id: "W", token: "T" };
    if (url.endsWith("/users/@me")) return { id: "DORI" };
    if (url.includes("/webhooks/W/T")) return { id: "100" };
    if (url.includes("/messages?after=100")) {
      polls++;
      return polls < 2 ? [] : [{ id: "101", content: asked.answer, author: { id: "DORI" } }];
    }
    throw new Error(`unexpected ${url} ${init?.method}`);
  });
  // The clock moves only when the scenario sleeps, so the question it asks is the one asked here.
  asked = question(f.deps);
  const r = await discordRoom(f.deps, SETTINGS);
  expect(r.status).toBe("pass");
  expect(f.calls.find((c) => c.url.includes("/webhooks/W/T"))?.body).toContain(asked.text);
  // The webhook is made once and kept, so the next run does not make another.
  expect(JSON.parse(f.files.get("eval-discord-webhook.json") ?? "{}")).toEqual({ id: "W", token: "T", channel: "C1" });
});

test("도리톡: an answer from another member or with another number does not pass, and the budget ends in fail", async () => {
  const f = fakeDeps((url) => {
    if (url.includes("/send?room=r_dori")) return { id: 7 };
    if (url.includes("/msgs?room=r_dori&since=7"))
      return [
        { id: 8, who: "kuma", kind: "bot", body: question(f.deps).answer },
        { id: 9, who: "도리", kind: "bot", body: "잠깐만" },
      ];
    throw new Error(url);
  });
  const r = await doritalkRoom(f.deps, SETTINGS);
  expect(r.status).toBe("fail");
  expect(r.detail).toContain("1분 안에");
});

test("도리톡: 도리's answer with the number passes, and the question is addressed to 도리", async () => {
  const f = fakeDeps((url) => {
    if (url.includes("/send?room=r_dori")) return { id: 7 };
    return [{ id: 8, who: "도리", kind: "bot", body: `답: ${question(f.deps).answer}` }];
  });
  const r = await doritalkRoom(f.deps, SETTINGS);
  expect(r.status).toBe("pass");
  expect(f.calls[0]?.body).toContain("도리야, [회귀 시험]");
});

test("도리톡 without the owner key is skipped", async () => {
  const { deps } = fakeDeps(() => ({}), { secret: async () => undefined });
  expect((await doritalkRoom(deps, SETTINGS)).status).toBe("skip");
});

test("도리 손: its own tab is reused when it is there, a new one opens behind the owner's when it is not", async () => {
  const ops: [string, Record<string, unknown>][] = [];
  const browser = (tabs: unknown[]) => async (op: string, args: Record<string, unknown>) => {
    ops.push([op, args]);
    if (op === "tabs") return { ok: true, data: tabs };
    if (op === "open") return { ok: true, data: { tabId: 5 } };
    if (op === "text") return { ok: true, data: { text: "GeekNews - 개발 뉴스" } };
    return { ok: true };
  };
  const reuse = fakeDeps(() => ({}), { browser: browser([{ tabId: 3, url: "https://news.hada.io/topic" }]) });
  expect((await browserRead(reuse.deps, SETTINGS)).status).toBe("pass");
  expect(ops.map((o) => o[0])).toEqual(["tabs", "go", "text"]);
  ops.length = 0;
  const fresh = fakeDeps(() => ({}), { browser: browser([]) });
  expect((await browserRead(fresh.deps, SETTINGS)).status).toBe("pass");
  expect(ops[1]).toEqual(["open", { url: SETTINGS.site, active: false }]);
  expect(ops[2]).toEqual(["text", { tabId: 5 }]);
});

test("도리 손: a bridge with no Safari hand attached is skipped, not a regression", async () => {
  const { deps } = fakeDeps(() => ({}), { browser: async () => ({ ok: false, error: "bridge down" }) });
  const r = await browserRead(deps, SETTINGS);
  expect(r.status).toBe("skip");
  expect(r.detail).toContain("bridge down");
});

test("도리 손: Safari not letting the hand into the site is a skip", async () => {
  const browser = async (op: string) =>
    op === "tabs"
      ? { ok: true, data: [] }
      : op === "open"
        ? { ok: true, data: { tabId: 1 } }
        : { ok: false, error: "도리 손이 이 사이트에 들어갈 권한이 없어요" };
  expect((await browserRead(fakeDeps(() => ({}), { browser }).deps, SETTINGS)).status).toBe("skip");
});

test("도리 손: an open page without the mark fails", async () => {
  const browser = async (op: string) =>
    op === "tabs"
      ? { ok: true, data: [] }
      : op === "open"
        ? { ok: true, data: { tabId: 1 } }
        : { ok: true, data: { text: "502" } };
  expect((await browserRead(fakeDeps(() => ({}), { browser }).deps, SETTINGS)).status).toBe("fail");
});

test("맥손 머리: the answer must name the site; no answer or a wrong one fails", async () => {
  const ask = (answer: string | undefined) => fakeDeps(() => ({}), { macJob: async () => answer }).deps;
  expect((await macHead(ask("맥 작업 끝: 목표\nGeekNews\n모델: x"), SETTINGS)).status).toBe("pass");
  expect((await macHead(ask("맥 작업 끝: 목표\n모르겠어요\n한 일:\n1. text → GeekNews"), SETTINGS)).status).toBe(
    "fail",
  );
  // A failed job that names the site in its excuse is not a pass.
  expect((await macHead(ask("맥 작업 실패: 목표\nGeekNews 페이지를 못 열었어요"), SETTINGS)).status).toBe("fail");
  expect((await macHead(ask("맥손이 다른 일을 쓰는 중이라 시험 일을 시작하지 못했어요"), SETTINGS)).status).toBe(
    "skip",
  );
  expect((await macHead(ask(undefined), SETTINGS)).detail).toContain("답하지 않았어요");
  // A stopped 맥손 or no 맥손 tab: the job is never queued, so there is no six-minute wait ending in a fail.
  let queued = false;
  const off = fakeDeps(() => ({}), {
    macBlocked: async () => "멈춤 스위치가 켜져 있어요",
    macJob: async () => {
      queued = true;
      return "GeekNews";
    },
  }).deps;
  expect((await macHead(off, SETTINGS)).status).toBe("skip");
  expect(queued).toBe(false);
  // A locked screen or the owner at the keyboard: 맥손 could not run, so the deploy is not rolled back for it.
  expect((await macHead(ask("맥 화면이 잠겨 있거나 꺼져 있어요"), SETTINGS)).status).toBe("skip");
});

test("Discord: a kept webhook that was deleted is made again once, and a broken cache file is ignored", async () => {
  let made = 0;
  let asked = { text: "", answer: "" };
  const f = fakeDeps((url) => {
    if (url.endsWith("/channels/C1/webhooks")) return { id: `W${++made}`, token: "T" };
    if (url.endsWith("/users/@me")) return { id: "DORI" };
    if (url.includes("/webhooks/OLD/T")) return reply({ message: "Unknown Webhook" }, 404);
    if (url.includes("/webhooks/W1/T")) return { id: "100" };
    if (url.includes("/messages?after=100")) return [{ id: "101", content: asked.answer, author: { id: "DORI" } }];
    throw new Error(url);
  });
  f.files.set("eval-discord-webhook.json", JSON.stringify({ id: "OLD", token: "T", channel: "C1" }));
  asked = question(f.deps);
  expect((await discordRoom(f.deps, SETTINGS)).status).toBe("pass");
  expect(made).toBe(1);
  f.files.set("eval-discord-webhook.json", "{not json");
  made = 0;
  expect((await discordRoom(f.deps, SETTINGS)).status).toBe("pass");
  expect(made).toBe(1);
});

test("a scenario that throws is one fail line, and the others still report", async () => {
  const { deps } = fakeDeps(() => ({}));
  const results = await runEval(deps, SETTINGS, {
    broken: async () => {
      throw new Error("boom");
    },
    fine: async () => ({ status: "pass", detail: "ok" }),
  });
  expect(results.map((r) => [r.name, r.status])).toEqual([
    ["broken", "fail"],
    ["fine", "pass"],
  ]);
  expect(results[0]?.detail).toContain("boom");
});

test("Discord: the eval webhook's bot budget is cleared before each question", async () => {
  const forgot: string[] = [];
  const f = fakeDeps(
    (url) => {
      if (url.endsWith("/channels/C1/webhooks")) return { id: "W", token: "T" };
      if (url.endsWith("/users/@me")) return { id: "DORI" };
      if (url.includes("/webhooks/W/T")) return { id: "100" };
      return [];
    },
    { forgetBotBudget: (c, a) => void forgot.push(`${c}/${a}`) },
  );
  await discordRoom(f.deps, SETTINGS);
  expect(forgot).toEqual(["C1/도리 회귀 시험"]);
});

test("a refused key stops the wait at once with the cause, instead of waiting out the budget", async () => {
  const f = fakeDeps((url) => (url.includes("/send?") ? { id: 7 } : reply({ error: "열쇠가 없거나 틀렸어요" }, 401)));
  const results = await runEval(f.deps, SETTINGS, { 도리톡: doritalkRoom });
  expect(results[0]?.status).toBe("fail");
  expect(results[0]?.detail).toContain("401");
  expect(results[0]?.ms).toBeLessThan(SETTINGS.pollMs);
});

test("Discord: a channel that does not exist is skipped, and a webhook kept for another channel is not used", async () => {
  const gone = fakeDeps((url) => (url.endsWith("/webhooks") ? reply({ message: "Unknown Channel" }, 404) : {}));
  expect((await discordRoom(gone.deps, SETTINGS)).detail).toContain("찾을 수 없어요");
  let made = 0;
  const moved = fakeDeps((url) => {
    if (url.endsWith("/channels/C1/webhooks")) return { id: `N${++made}`, token: "T" };
    if (url.endsWith("/users/@me")) return { id: "DORI" };
    if (url.includes("/webhooks/N1/T")) return { id: "100" };
    return [];
  });
  moved.files.set("eval-discord-webhook.json", JSON.stringify({ id: "OLD", token: "T", channel: "C0" }));
  await discordRoom(moved.deps, { ...SETTINGS, answerMs: 0 });
  expect(made).toBe(1);
});

test("scenarios that share the Safari hand run one after the other; the rest run beside them", async () => {
  const log: string[] = [];
  const { deps } = fakeDeps(() => ({}));
  const step = (name: string) => async () => {
    log.push(`${name}+`);
    await Promise.resolve();
    log.push(`${name}-`);
    return { status: "pass" as const, detail: "" };
  };
  const results = await runEval(deps, SETTINGS, { a: step("a"), b: step("b"), c: step("c") }, new Set(["a", "b"]));
  expect(results.map((r) => r.name)).toEqual(["a", "b", "c"]);
  expect(log.indexOf("a-")).toBeLessThan(log.indexOf("b+"));
});

test("도리 손: a hand that will not take the command, or never returns the page, is a skip", async () => {
  const noOpen = async (op: string) => (op === "tabs" ? { ok: true, data: [] } : { ok: false, error: "timed out" });
  expect((await browserRead(fakeDeps(() => ({}), { browser: noOpen }).deps, SETTINGS)).status).toBe("skip");
  const noText = async (op: string) =>
    op === "tabs"
      ? { ok: true, data: [] }
      : op === "open"
        ? { ok: true, data: { tabId: 1 } }
        : { ok: false, error: "x" };
  expect((await browserRead(fakeDeps(() => ({}), { browser: noText }).deps, SETTINGS)).status).toBe("skip");
});

test("도리 손: a bridge that is not listening (the call throws) is a skip, not a fail", async () => {
  const browser = async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:47613");
  };
  const r = await browserRead(fakeDeps(() => ({}), { browser }).deps, SETTINGS);
  expect(r.status).toBe("skip");
  expect(r.detail).toContain("ECONNREFUSED");
});

test("Discord: Dori posting only a first line, never the number, is a skip; silence is a fail", async () => {
  const room = (posts: { content: string }[]) =>
    fakeDeps((url) => {
      if (url.endsWith("/channels/C1/webhooks")) return { id: "W", token: "T" };
      if (url.endsWith("/users/@me")) return { id: "DORI" };
      if (url.includes("/webhooks/W/T")) return { id: "100" };
      return posts.map((p, i) => ({ id: `${101 + i}`, content: p.content, author: { id: "DORI" } }));
    }).deps;
  expect((await discordRoom(room([{ content: "본문 확인하고 바로 답할게" }]), SETTINGS)).status).toBe("skip");
  expect((await discordRoom(room([]), SETTINGS)).status).toBe("fail");
});

test("Discord: the token comes from the environment first, like the service", async () => {
  const asked: string[] = [];
  const { deps } = fakeDeps((url) => (url.endsWith("/webhooks") ? reply({}, 403) : {}), {
    secret: async (n) => {
      asked.push(n);
      return n === "env:DORI_DISCORD_TOKEN" ? "tok" : undefined;
    },
  });
  await discordRoom(deps, SETTINGS);
  expect(asked[0]).toBe("env:DORI_DISCORD_TOKEN");
});

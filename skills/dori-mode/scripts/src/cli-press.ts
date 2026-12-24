/** dori press <data>: a 키키(도리톡) button press (perm:·mac:·ip:·fx:·up:·bn:), taken the same as 도리방's callback_query (cli-dorichat.ts); prints one line for the room. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bountyPressLead, parseBountyPress } from "./bounty.ts";
import type { Command } from "./cli-context.ts";
import { decideFix, startDeploy } from "./cli-fixer-decide.ts";
import type { DoriConfig } from "./config.ts";
import { inert } from "./doritalk-chat.ts";
import { parseFixPress } from "./fixer.ts";
import { decideIphone, parseIphonePress } from "./iphone-approve.ts";
import { openMacson } from "./macson.ts";
import { run as realRun, type Runner } from "./run.ts";
import { parseSyncPress, syncPressLead } from "./upstream.ts";

/** 맥 다리는 명령 출력의 마지막 줄만 방에 올린다: 여러 줄 답(gh 출력이 붙은 실패 등)은 한 줄로 접는다. */
export const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " ").trim();

// 답은 stdout 한 줄로(맥 다리가 r.out 의 마지막 줄을 방에 올린다), 실패는 exitCode 1. 도리톡 버튼 문법 [[ 은 중화(inert).
const say = (line: string) => console.log(inert(oneLine(line)));
const fail = (line: string) => {
  process.exitCode = 1;
  say(line);
};

/**
 * The owner's yes/no answer to an approval question (원본 따라잡기·현상금): the lead hears the words the owner used to
 * type ("지브 승인: …"), once. A second tap (another message, a retried press) only says it was already answered.
 */
const decideAsk = async (
  config: DoriConfig,
  p: { readonly key: string; readonly go: boolean },
  lead: string,
  runner: Runner,
): Promise<boolean> => {
  const path = join(config.stateDir, "approve-pressed.json");
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  };
  if (read()[p.key]) {
    say(`${p.key}: 이미 처리했어요`);
    return true;
  }
  const harness = (config as { incidents?: { harness?: readonly string[] } }).incidents?.harness;
  if (!harness?.length) {
    fail(`${p.key}: 리드에게 알릴 길이 없어요 (incidents.harness)`);
    return false;
  }
  const sent = await runner([...harness, "send", "lead", "--text", lead], { timeoutMs: 60_000 });
  if (sent.code !== 0) {
    fail(`${p.key}: 리드에게 알리지 못했어요 (${oneLine(sent.err || sent.out).slice(0, 100)})`);
    return false;
  }
  mkdirSync(config.stateDir, { recursive: true });
  writeFileSync(path, JSON.stringify({ ...read(), [p.key]: p.go ? "go" : "no" }));
  say(`${p.key}: ${p.go ? "승인" : "거절"} — 리드에게 알렸어요`);
  return true;
};

/** One callback data from a 키키 press. Prints one answer line to stdout; true when it was an answer, false when it failed (exitCode 1). */
export const pressData = async (config: DoriConfig, data: string, run?: Runner): Promise<boolean> => {
  const opened = await openMacson(config);
  // 맥손이 없거나 계약이 다르면 그 까닭을 보여 준다(cli-dorichat.ts 와 같은 말).
  if ("why" in opened && /^(perm|mac):/.test(data)) {
    fail(opened.why.slice(0, 190));
    return false;
  }
  const macson = "api" in opened ? opened : undefined;
  const cp = macson?.api.parseConsentPress(data);
  if (macson && cp) {
    const ok = macson.api.recordDecision(macson.host, cp.id, cp.n);
    say(ok ? "맥손이 누를게요" : "그 창은 이미 닫혔어요");
    return true;
  }
  const fp = parseFixPress(data);
  if (fp) {
    const r = await decideFix(config, fp.key, fp.action === "go", run);
    say(r.line);
    if (r.deploy) await startDeploy(config, `${fp.key} 합쳐짐`, run);
    return true;
  }
  const ip = parseIphonePress(data);
  if (ip) {
    const r = decideIphone(config, ip.id, ip.go);
    say(
      r === "decided"
        ? `${ip.id}: ${ip.go ? "진행 — 아이폰 손이 할게요" : "버렸어요"}`
        : `${ip.id}: ${r === "stale" ? "시간이 지나 거절됐어요" : "이미 처리했어요"}`,
    );
    return true;
  }
  const mp = macson?.api.parsePress(data);
  if (macson && mp?.action === "solved") {
    macson.api.markSolved(macson.host, mp.id);
    say("다시 볼게요");
    return true;
  }
  if (macson && mp) {
    const ok = macson.api.decidePending(macson.host, mp.id, mp.action === "go");
    say(
      !ok ? `${mp.id}: 이미 처리했어요` : mp.action === "go" ? `${mp.id}: 진행 — 맥손이 할게요` : `${mp.id}: 버렸어요`,
    );
    return true;
  }
  const sp = parseSyncPress(data);
  if (sp) return decideAsk(config, sp, syncPressLead(sp), run ?? realRun);
  const bp = parseBountyPress(data);
  if (bp) return decideAsk(config, bp, bountyPressLead(bp), run ?? realRun);
  fail(`모르는 버튼이에요: ${data.slice(0, 60)}`);
  return false;
};

const press: Command = async ({ positionals, config }) => {
  const data = positionals[0];
  if (!data) {
    fail("usage: dori press <callback data>");
    return;
  }
  await pressData(config, data);
};

export const pressCommands: Readonly<Record<string, Command>> = { press };

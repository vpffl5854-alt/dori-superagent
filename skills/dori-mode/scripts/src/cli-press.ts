/** dori press <data>: a button pressed in 키키(도리톡) is taken the same as 도리방's callback_query (cli-dorichat.ts); prints the line to show. */
import { type Command, die } from "./cli-context.ts";
import { decideFix, startDeploy } from "./cli-fixer-decide.ts";
import { parseFixPress } from "./fixer.ts";
import { decideIphone, parseIphonePress } from "./iphone-approve.ts";
import { openMacson } from "./macson.ts";

/** 맥 다리는 명령 출력의 마지막 줄만 방에 올린다: 여러 줄 답(gh 출력이 붙은 실패 등)은 한 줄로 접어 보낸다. */
export const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " ").trim();

const press: Command = async ({ positionals, config }) => {
  const data = positionals[0] ?? die("usage: dori press <callback data>");
  const opened = await openMacson(config);
  // 맥손이 없거나 계약이 다르면 그 까닭을 보여 준다(cli-dorichat.ts 와 같은 말).
  if ("why" in opened && /^(perm|mac):/.test(data)) die(opened.why.slice(0, 190));
  const macson = "api" in opened ? opened : undefined;
  const cp = macson?.api.parseConsentPress(data);
  if (macson && cp) {
    const ok = macson.api.recordDecision(macson.host, cp.id, cp.n);
    return console.log(ok ? "맥손이 누를게요" : "그 창은 이미 닫혔어요");
  }
  const fp = parseFixPress(data);
  if (fp) {
    const r = await decideFix(config, fp.key, fp.action === "go");
    console.log(oneLine(r.line));
    if (r.deploy) await startDeploy(config, `${fp.key} 합쳐짐`);
    return;
  }
  const ip = parseIphonePress(data);
  if (ip) {
    const r = decideIphone(config, ip.id, ip.go);
    return console.log(
      r === "decided"
        ? `${ip.id}: ${ip.go ? "진행 — 아이폰 손이 할게요" : "버렸어요"}`
        : `${ip.id}: ${r === "stale" ? "시간이 지나 거절됐어요" : "이미 처리했어요"}`,
    );
  }
  const mp = macson?.api.parsePress(data);
  if (macson && mp?.action === "solved") {
    macson.api.markSolved(macson.host, mp.id);
    return console.log("다시 볼게요");
  }
  if (macson && mp) {
    const ok = macson.api.decidePending(macson.host, mp.id, mp.action === "go");
    return console.log(!ok ? `${mp.id}: 이미 처리했어요` : mp.action === "go" ? `${mp.id}: 진행 — 맥손이 할게요` : `${mp.id}: 버렸어요`);
  }
  die(`모르는 버튼이에요: ${data.slice(0, 60)}`);
};

export const pressCommands: Readonly<Record<string, Command>> = { press };

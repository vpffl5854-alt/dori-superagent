import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultConfig } from "../src/config.ts";
import { type MacHost, superagentHost } from "../src/mac-host.ts";
import {
  applyConsent,
  consentCallback,
  parseConsentPress,
  promptKey,
  readPrompt,
  recordDecision,
  scanConsent,
} from "../src/mac-consent.ts";
import type { Engine, Reply } from "../src/mac-engine.ts";
import { macDir } from "../src/mac-jobs.ts";

const PROMPT = [
  '- window "경고" [ref=e1] app=UserNotificationCenter (focused)',
  '  - statictext [ref=e3]: "‘Herdr Core.app’에서 ‘Finder.app’을(를) 제어하려고 합니다."',
  '  - button "도움말" [ref=e5]',
  '  - button "허용 안 함" [ref=e6]',
  '  - button "허용" [ref=e7]',
].join("\n");

const dirs: string[] = [];
const cfg = (): MacHost => {
  const d = mkdtempSync(join(tmpdir(), "mac-consent-"));
  dirs.push(d);
  return superagentHost({ ...defaultConfig(d), stateDir: d });
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// The real sheet 맥손 read on 2026-12-08 (SecurityAgent, window 22411): it has 확인/취소 but needs the password.
const SHEET = [
  "- window [ref=e1] app=SecurityAgent (focused)",
  '  - image "보안" [ref=e2]',
  '  - button "도움말" [ref=e3]',
  '  - button "확인" [ref=e4]',
  '  - statictext [ref=e5]: "security이(가) ‘로그인’ 키체인을 사용하고자 합니다."',
  '  - statictext [ref=e6]: "키체인 암호를 입력하십시오."',
  '  - statictext [ref=e7]: "암호:"',
  "  - textfield [ref=e8] (focused)",
  '  - button "취소" [ref=e9]',
].join("\n");

const engine = (screen: { text: string; open: boolean; app?: string }) => {
  const pressed: string[] = [];
  const e: Engine = {
    call: async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
      if (method === "windows")
        return {
          result: screen.open
            ? [{ id: "569", app: screen.app ?? "UserNotificationCenter", title: "", focused: true }]
            : [],
        };
      if (method === "ax.snapshot") return { result: { text: screen.open ? screen.text : "" } };
      if (method === "ax.perform") pressed.push(String(params["ref"]));
      return { result: {} };
    },
    close: async () => undefined,
  };
  return { e, pressed };
};

test("a prompt is read as its words and its choices, Help left out", () => {
  const v = readPrompt(PROMPT);
  expect(v.buttons).toEqual(["허용 안 함", "허용"]);
  expect(v.text).toContain("Finder.app");
  expect(promptKey("569", v)).toBe(promptKey("569", readPrompt(PROMPT)));
  expect(parseConsentPress(consentCallback("mabc", 1))).toEqual({ id: "mabc", n: 1 });
  expect(parseConsentPress("perm:a b:1")).toBeUndefined();
});

test("each new prompt is asked once; the owner's press is pressed while the same prompt shows", async () => {
  const c = cfg();
  const screen = { text: PROMPT, open: true };
  const { e, pressed } = engine(screen);
  expect(await scanConsent(e, c)).toBe(1);
  expect(await scanConsent(e, c)).toBe(0);
  const id = (readdirSync(macDir(c, "consent")).find((f) => f.endsWith(".json")) ?? "").replace(/\.json$/, "");
  expect(recordDecision(c, id, 0)).toBe(true);
  expect(await applyConsent(e, c)).toBe(1);
  expect(pressed).toEqual(["e6"]);
  expect(recordDecision(c, id, 1)).toBe(false);
});

test("a prompt that changed or closed before the press is left alone", async () => {
  const c = cfg();
  const screen = { text: PROMPT, open: true };
  const { e, pressed } = engine(screen);
  await scanConsent(e, c);
  const id = (readdirSync(macDir(c, "consent")).find((f) => f.endsWith(".json")) ?? "").replace(/\.json$/, "");
  recordDecision(c, id, 1);
  screen.text = PROMPT.replace("Finder.app", "Terminal.app");
  expect(await applyConsent(e, c)).toBe(0);
  expect(pressed).toEqual([]);
  screen.open = false;
  await scanConsent(e, c);
  expect(readdirSync(macDir(c, "consent"))).toEqual([]);
});

test("a password prompt gets the 🔐 path once, never an allow button", async () => {
  const c = cfg();
  const screen = { text: SHEET, open: true, app: "SecurityAgent" };
  const { e, pressed } = engine(screen);
  const waited: string[] = [];
  // A wait still running while the next scan comes round (the sheet's text grows after the first press, so its key
  // changes every scan): the window stays claimed, and no twin 🔐 is offered (2026-12-10 review).
  let settle: (answered: boolean) => void = () => {};
  const wait = (app: string, sheet: string) => {
    waited.push(`${app}:${sheet}`);
    return new Promise<boolean>((resolve) => {
      settle = resolve;
    });
  };
  expect(await scanConsent(e, c, wait)).toBe(1);
  expect(await scanConsent(e, c, wait)).toBe(0);
  settle(false);
  expect(waited).toEqual(["SecurityAgent:569"]);
  const id = (readdirSync(macDir(c, "consent")).find((f) => f.endsWith(".json")) ?? "").replace(/\.json$/, "");
  expect(recordDecision(c, id, 0)).toBe(true);
  expect(await applyConsent(e, c)).toBe(0);
  expect(pressed).toEqual([]);
});

test("a press sent for a password prompt before this fix is dropped, and the prompt is asked again with 🔐", async () => {
  const c = cfg();
  const screen = { text: SHEET, open: true, app: "SecurityAgent" };
  const { e, pressed } = engine(screen);
  const v = readPrompt(SHEET);
  writeFileSync(
    macDir(c, "consent", "mold.json"),
    JSON.stringify({ id: "mold", windowId: "569", app: "SecurityAgent", key: promptKey("569", v), buttons: v.buttons }),
  );
  expect(recordDecision(c, "mold", 0)).toBe(true);
  expect(await applyConsent(e, c)).toBe(0);
  expect(pressed).toEqual([]);
  const waited: string[] = [];
  expect(await scanConsent(e, c, async (app, sheet) => (waited.push(`${app}:${sheet}`), true))).toBe(1);
  expect(waited).toEqual(["SecurityAgent:569"]);
});

test("a password field in another prompt app is the owner's at the Mac: no buttons, no typing", async () => {
  const c = cfg();
  const { e, pressed } = engine({
    text: SHEET.replace("app=SecurityAgent", "app=CoreServicesUIAgent"),
    open: true,
    app: "CoreServicesUIAgent",
  });
  const waited: string[] = [];
  expect(await scanConsent(e, c, async (app, sheet) => (waited.push(`${app}:${sheet}`), true))).toBe(1);
  expect(waited).toEqual([]);
  expect(pressed).toEqual([]);
  expect(await scanConsent(e, c, async (app) => (waited.push(app), true))).toBe(0);
});

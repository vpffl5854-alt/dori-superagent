/** After a deploy restarts the bridge, the hand scenarios wait for Safari's hand to poll again (2026-12-13). */
import { expect, test } from "bun:test";

import { browserRead, macHead } from "../src/live-eval-scenarios.ts";
import { fakeDeps, SETTINGS } from "./live-eval-fakes.ts";

const lateHand = (polls: number) => {
  let left = polls;
  return async (op: string) =>
    op === "tabs" && left-- > 0
      ? { ok: false, error: "도리 손 is not connected (Safari extension off?)" }
      : op === "tabs"
        ? { ok: true, data: [] }
        : op === "open"
          ? { ok: true, data: { tabId: 3 } }
          : { ok: true, data: { text: `${SETTINGS.siteMark} 첫 화면` } };
};

test("도리 손: a hand that comes back a few seconds after the restart is waited for, then read", async () => {
  expect((await browserRead(fakeDeps(() => ({}), { browser: lateHand(1) }).deps, SETTINGS)).status).toBe("pass");
});

test("맥손 머리: a hand still away after the wait is a skip, not a fail; one that comes back lets the job run", async () => {
  let asked = 0;
  const macJob = async () => {
    asked++;
    return undefined;
  };
  const away = await macHead(fakeDeps(() => ({}), { browser: lateHand(1_000), macJob }).deps, SETTINGS);
  expect(away.status).toBe("skip");
  expect(away.detail).toContain("다시 붙지 않아");
  expect(asked).toBe(0);
  await macHead(fakeDeps(() => ({}), { browser: lateHand(1), macJob }).deps, SETTINGS);
  expect(asked).toBe(1);
});

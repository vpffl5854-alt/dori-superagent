import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DoriConfig } from "../src/config.ts";
import { dequeue, macDir, stopPath } from "../src/mac-jobs.ts";
import { POWER_JOB_TTL_MS, type PowerJob, powerJobStale, powerStaleSay } from "../src/mac-power.ts";
import { dropQueuedPower, reportQueuedPower } from "../src/mac-power-queue.ts";

const dirs: string[] = [];
const cfg = (): DoriConfig => {
  const d = mkdtempSync(join(tmpdir(), "mac-power-q-"));
  dirs.push(d);
  return { stateDir: d } as DoriConfig;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const job = (id: string, at?: number): PowerJob =>
  ({
    id,
    goal: "mac power shutdown",
    send: true,
    power: "shutdown",
    ...(at === undefined ? {} : { at }),
  }) as PowerJob;

function witness() {
  const said: string[] = [];
  const ran: string[] = [];
  return {
    said,
    ran,
    d: {
      power: async () => {
        ran.push("power");
        return "MAC_SHUTDOWN_NOW system-events";
      },
      say: async (t: string) => void said.push(t),
    },
  };
}

test("a fresh queued power-off runs and 도리방 hears nothing", async () => {
  const w = witness();
  expect(powerJobStale(job("m1", 1_000), 1_000 + 60_000)).toBe(false);
  expect(await reportQueuedPower(job("m1", 1_000), 1_000 + 60_000, w.d)).toBe("MAC_SHUTDOWN_NOW system-events");
  expect(w.ran).toEqual(["power"]);
  expect(w.said).toEqual([]);
});

test("a queued power-off older than the TTL never runs, and 도리방 is told why", async () => {
  const w = witness();
  const now = 10 * POWER_JOB_TTL_MS;
  const at = now - POWER_JOB_TTL_MS - 1;
  expect(await reportQueuedPower(job("m1", at), now, w.d)).toBeUndefined();
  expect(w.ran).toEqual([]);
  expect(w.said).toEqual([powerStaleSay("shutdown")]);
  expect(w.said[0]).toContain("늦어서 맥을 안 껐어요");
});

test("a queued power-off with no `at` (queued before it was kept) counts as old", async () => {
  const w = witness();
  expect(powerJobStale(job("mold"), Date.now())).toBe(true);
  expect(await reportQueuedPower(job("mold"), Date.now(), w.d)).toBeUndefined();
  expect(w.ran).toEqual([]);
  expect(w.said[0]).toContain("늦어서 맥을 안 껐어요");
});

const put = (c: DoriConfig, name: string, body: object) =>
  writeFileSync(join(macDir(c, "queue"), name), JSON.stringify(body));

test("mac stop drops queued power-offs and leaves other queued work alone", () => {
  const c = cfg();
  const task = { id: "mtask", task: { app: "계산기", steps: ["1"] }, send: true };
  put(c, "1-000000-m1.json", job("m1", Date.now()));
  put(c, "2-000000-m2.json", { ...job("m2", Date.now()), power: "sleep" });
  put(c, "3-000000-mtask.json", task);
  expect(dropQueuedPower(c)).toEqual(["m1", "m2"]);
  expect(readdirSync(macDir(c, "queue"))).toEqual(["3-000000-mtask.json"]);
  expect(dequeue(c)).toEqual(task);
  expect(existsSync(stopPath(c))).toBe(false);
});

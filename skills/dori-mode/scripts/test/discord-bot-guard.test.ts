import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  blocked,
  DAILY_CAP,
  gapLeft,
  HOURLY_CAP,
  MIN_GAP_MS,
  noteStopWord,
  recordAnswer,
  repeats,
} from "../src/messenger/discord-bot-guard.ts";

const HOUR = 60 * 60 * 1000;

const withState = (run: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), "discord-bot-guard-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("the hourly ceiling holds for an hour and then lets go", () =>
  withState((dir) => {
    for (let i = 0; i < HOURLY_CAP; i++) recordAnswer(dir, `답 ${i}`, 1000 + i);
    expect(blocked(dir, "c1", 2000)).toBe("the hourly ceiling is reached");
    expect(blocked(dir, "c1", 2000 + HOUR)).toBeNull();
  }));

test("the daily ceiling stops a slow loop that stays under the hourly one", () =>
  withState((dir) => {
    for (let i = 0; i < DAILY_CAP; i++) recordAnswer(dir, `답 ${i}`, i * 2 * 60 * 1000);
    expect(blocked(dir, "c1", DAILY_CAP * 2 * 60 * 1000)).toBe("the daily ceiling is reached");
  }));

test("an answer waits out the minimum gap", () =>
  withState((dir) => {
    expect(gapLeft(dir, 5000)).toBe(0);
    recordAnswer(dir, "첫 답", 5000);
    expect(gapLeft(dir, 6000)).toBe(MIN_GAP_MS - 1000);
    expect(gapLeft(dir, 5000 + MIN_GAP_MS)).toBe(0);
  }));

test("nearly the same answer is a repeat, a different one is not", () =>
  withState((dir) => {
    recordAnswer(dir, "그 링크는 누르지 말고 콘솔을 직접 열어 확인해.", 1);
    expect(repeats(dir, "그 링크는 누르지 말고 콘솔을 직접 열어서 확인해!")).toBe(true);
    expect(repeats(dir, "대구는 저녁에 영하로 떨어져서 겉옷이 필요해.")).toBe(false);
  }));

test("도리 그만 stops one channel and 도리 다시 starts it again", () =>
  withState((dir) => {
    noteStopWord(dir, "c1", "도리 그만해 ㅋㅋ");
    expect(blocked(dir, "c1", 1)).toBe("stopped by a person");
    expect(blocked(dir, "c2", 1)).toBeNull();
    noteStopWord(dir, "c1", "도리 그만두게 하지는 마");
    expect(blocked(dir, "c1", 1)).toBe("stopped by a person");
    noteStopWord(dir, "c1", "<@1560538193735188561> 다시");
    expect(blocked(dir, "c1", 1)).toBeNull();
  }));

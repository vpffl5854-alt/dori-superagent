/** The drain's two bounds, kept apart so each file stays under the 250-line cap. */
import { expect, test } from "bun:test";

import { ownerFrom } from "../src/messenger/slack-identity.ts";
import { watch, withState } from "./slack-drain.test.ts";

/** The counts are the only sign the room is being seen, so they print even while the gate refuses every message. */
test("a gate that refuses every message still prints the unread counts and hands nothing over", () =>
  withState(async (stateDir) => {
    const run = await watch(stateDir, { minutes: 0, gate: ownerFrom("") });
    expect(run.printed.some((line) => line.startsWith("INBOUND unread C1 "))).toBe(true);
    expect(run.logged.some((line) => line.startsWith("INBOUND unread"))).toBe(false);
    expect(run.delivered).toEqual([]);
  }));

/** 40 is `ONE_SHOT_DRAIN_POLLS`, 4 `LOOP_DRAIN_POLLS`: moving either fails here. */
test("a one-shot pass waits out the answer bound, a loop pass waits one pass's worth", () =>
  withState(async (oneShotDir) =>
    withState(async (loopDir) => {
      const gate = ownerFrom("U0OWNER01");
      const oneShot = await watch(oneShotDir, { minutes: 0, gate });
      const loop = await watch(loopDir, { minutes: 1, gate });
      // The hand-over is what leaves something owed; without it both counts would be zero.
      expect([oneShot.delivered.length, loop.delivered.length]).toEqual([1, 1]);
      expect([oneShot.polls.length, loop.polls.length]).toEqual([40, 4]);
    }),
  ));

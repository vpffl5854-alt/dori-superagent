/** The 맥손 tab's restart, kept apart from restartAll so each file stays under the 250-line cap. */
import type { Ran } from "./run.ts";
import { UNREACHABLE } from "./mac-tab.ts";

/** The mac serve processes' command line; restartAll and this file both match it. */
export const MAC_SERVE = "^([^ ]*/)?bun .* mac serve$";
const MAC_WAIT_MS = 240_000;
const MAC_KICK_MS = 30_000;
const MAC_POLL_MS = 5_000;

/** What the mac restart needs from restartAll's io, so its tests stay as small as before. */
export type MacIo = {
  readonly run: (
    argv: readonly string[],
    opts?: { readonly timeoutMs?: number; readonly killGroup?: boolean },
  ) => Promise<Ran>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly macWorking: () => boolean;
  readonly macTab: () => Promise<void>;
  readonly macTabs: () => Promise<{ id: string; name: string }[]>;
  readonly macStale: (stale: boolean) => void;
};

/** No 맥손 tab at all: only then is there nothing to heal. Asks the injected tab list, so a test drives this too. */
/** Only an empty list is "no 맥손 tab". A missing space is its own answer: the machine may serve elsewhere (or the
 * space was renamed), and reporting "nothing to restart" there would pass a check nobody made (2026-12-10 review). */
type Tabs = { readonly tabs: "none" | "some" } | { readonly noSpace: string };

export const macTabsOrSpace = async (io: MacIo): Promise<Tabs> => {
  try {
    return { tabs: (await io.macTabs()).length === 0 ? "none" : "some" };
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("no ")) return { noSpace: e.message };
    throw e;
  }
};

export const restartMac = async (
  io: MacIo,
  uid: number,
  disabled: string,
  stuck: string[],
  /** `herdr-app` was unreachable: the 맥손 check was skipped (its own reason), not passed and not failed. */
  skipMac: string[],
): Promise<void> => {
  try {
    const pattern = MAC_SERVE;
    // `killGroup` bounds the read itself, not just the command (2026-12-10 review of #41): a fake `pgrep` whose shell
    // keeps stdout open made `run` wait on a pipe that never ended, and restartAll never returned. The group kill ends it.
    const pgrep = (): Promise<Ran> => io.run(["pgrep", "-f", pattern], { timeoutMs: 10_000, killGroup: true });
    const up = async () => (await pgrep()).code === 0;
    // No serve is exactly the state this heals: a tab left as a bare shell after the serve died. Keep going and open the
    // tab again; only a machine with no 맥손 tab at all is nothing to do (the tab itself is the check inside macTab).
    if (!(await up())) {
      const seen = await macTabsOrSpace(io);
      if ("noSpace" in seen) {
        // A space this script cannot find is not a pass: 맥손 may be serving from a tab it cannot see, and the stale mark
        // is what keeps the head off old code (2026-12-10 review, MEDIUM). Said once, and kept stale.
        skipMac.push(seen.noSpace);
        io.macStale(true);
        return;
      }
      if (seen.tabs === "none") return io.macStale(false);
    }
    // mac-hand runs as a one-shot every 300 s, so its `print` answers non-zero most of the time: that state must not
    // skip the reopen (2026-12-10 review, HIGH). It decides only whether the kickstart fallback can help.
    const hand = await io.run(["launchctl", "print", `gui/${uid}/com.dori.mac-hand`], { timeoutMs: 10_000 });
    const handOff = hand.code !== 0 || /"com\.dori\.mac-hand" => (true|disabled)/.test(disabled);
    for (let i = 0; i < 120 && io.macWorking(); i++) await io.sleep(5_000);
    if (io.macWorking()) return io.macStale(true);
    // Fresh means a serve that was not there before this restart is there after it. The old pids are taken BEFORE the tab
    // is closed: closing it kills the old serve, so comparing afterwards always found "old gone" true and a dead new serve
    // still cleared the stale mark (2026-12-10 review).
    const pids = async () => (await pgrep()).out.split("\n").filter(Boolean);
    const old = new Set(await pids());
    // The tab itself is stopped and reopened: killing the serve alone leaves the tab's shell, and every mac-hand run then
    // sees a tab it already has and types into it, so nothing ever starts a new `mac serve`. mac-hand's kickstart stays as
    // the fallback for a tab this cannot close (closed by hand, or an app that no longer takes the command).
    let closed: string | undefined;
    try {
      await io.macTab();
    } catch (e) {
      closed = e instanceof Error ? e.message : String(e);
      // The app being unreachable (no window, closed, bad JSON) is not a restart that failed: the check is skipped and
      // said, not counted (2026-12-10 review, MEDIUM). A tab that could be reached but not reopened stays a failure.
      if (closed.startsWith(UNREACHABLE)) {
        skipMac.push(closed);
        // The check was skipped, not passed: keeping the mark stale is what stops 맥손 머리 from running on old code.
        io.macStale(true);
        return;
      }
      await io.run(["pkill", "-f", pattern], { timeoutMs: 10_000 });
    }
    for (let i = 0; i < 20 && (await pids()).some((p) => old.has(p)); i++) await io.sleep(500);
    // Fresh means the old pid is gone and another one serves: an old process that outlived the stop is not a restart.
    // The tab macTab returned is the only page whose serve counts as the restart; a server that some other route starts
    // while this one failed is not the new tab serving (2026-12-10 review, HIGH).
    const fresh = (now: string[]) => now.length > 0 && !now.some((p) => old.has(p));
    if (!closed && fresh(await pids())) return io.macStale(false);
    if (handOff) {
      io.macStale(true);
      stuck.push(`mac serve (맥손 탭)${closed ? `: ${closed}` : ""}: mac-hand is off`);
      return;
    }
    // mac-hand may first have to open Herdr or a new tab: wait up to MAC_WAIT_MS of wall-clock time (a kickstart runs the
    // script, which can itself take a while), kickstarting again once MAC_KICK_MS has passed since the last one.
    const start = io.now();
    let kicked = Number.NEGATIVE_INFINITY;
    while (io.now() - start < MAC_WAIT_MS) {
      if (io.now() - kicked >= MAC_KICK_MS) {
        kicked = io.now();
        await io.run(["launchctl", "kickstart", `gui/${uid}/com.dori.mac-hand`], { timeoutMs: MAC_KICK_MS });
      }
      await io.sleep(MAC_POLL_MS);
      if (fresh(await pids())) return io.macStale(false);
    }
    io.macStale(true);
    // Which failure it was, said by name: an old serve that outlived the stop, or no new one (2026-12-10 review, LOW).
    const survived = (await pids()).some((p) => old.has(p));
    stuck.push(`mac serve (맥손 탭: ${survived ? "옛 serve 가 안 꺼짐" : "새로 안 뜸"})${closed ? `: ${closed}` : ""}`);
  } catch (e) {
    // The app being unreachable is a skipped check, not a restart that failed (2026-12-10 review, MEDIUM).
    if (e instanceof Error && e.message.startsWith(UNREACHABLE)) {
      skipMac.push(e.message);
      io.macStale(true);
      return;
    }
    throw e;
  }
};

/** `bun install` in the live checkout and the skill, as the upstream sync does after a merge. */

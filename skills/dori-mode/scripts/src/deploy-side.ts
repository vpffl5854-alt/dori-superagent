/**
 * A second checkout the deploy takes together with the live one: 맥손's own repository (macson.ts). Its new commits
 * are fast-forwarded in with the live code, proven by the same scenarios (its files count under `prefix`, see
 * deploy-areas.ts), and given back with it when the check fails. Off its branch, edited, or ahead of its remote: the
 * deploy stops and says so, exactly as it does for the live checkout.
 */
import { rev, unsafe } from "./deploy-checks.ts";
import type { Ran } from "./run.ts";

export type SidePlan =
  | { readonly why: string }
  | { readonly from: string; readonly to: string; readonly files: readonly string[] };

export type DeploySide = {
  /** The owner's word for it ("맥손"). */
  readonly name: string;
  /** Fetches and checks it; `files` is empty when there is nothing new to take. */
  readonly plan: () => Promise<SidePlan>;
  /** The changed files between two commits, under the prefix. */
  readonly files: (from: string, to: string) => Promise<string[]>;
  /** Fast-forwards to `to`; returns why it could not. */
  readonly take: (to: string) => Promise<string | undefined>;
  /** Puts `from` back, unless the checkout is no longer at `to` or was edited meanwhile; returns why it could not. */
  readonly back: (from: string, to: string) => Promise<string | undefined>;
};

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export const gitSide = (o: {
  readonly name: string;
  readonly git: (args: readonly string[]) => Promise<Ran>;
  readonly remote: string;
  readonly branch: string;
  readonly prefix: string;
}): DeploySide => {
  const d = { git: o.git };
  const files = async (from: string, to: string): Promise<string[]> => {
    const r = await o.git(["diff", "--name-only", from, to]);
    if (r.code !== 0) throw new Error(`git diff: ${r.err}`);
    return r.out
      .split("\n")
      .filter(Boolean)
      .map((f) => `${o.prefix}${f}`);
  };
  return {
    name: o.name,
    files,
    plan: async () => {
      try {
        const why = await unsafe(d, o.branch);
        if (why) return { why };
        const fetched = await o.git(["fetch", "-q", o.remote, o.branch]);
        if (fetched.code !== 0) return { why: `git fetch: ${fetched.err.slice(0, 160)}` };
        const from = await rev(d, "HEAD");
        const to = await rev(d, `${o.remote}/${o.branch}`);
        if (to === from || (await o.git(["diff", "--quiet", from, to])).code === 0)
          return { from, to: from, files: [] };
        if ((await o.git(["merge-base", "--is-ancestor", "HEAD", to])).code !== 0)
          return { why: `${o.remote}/${o.branch} 에 없는 커밋이 있음(${from.slice(0, 7)})` };
        return { from, to, files: await files(from, to) };
      } catch (e) {
        return { why: `확인 실패: ${said(e)}` };
      }
    },
    take: async (to) => {
      const r = await o.git(["merge", "--ff-only", to]);
      return r.code === 0 ? undefined : r.err.slice(0, 160) || `merge exit ${r.code}`;
    },
    back: async (from, to) => {
      try {
        const now = await rev(d, "HEAD");
        // Already there: a run that died between its mark and the merge never moved it.
        if (now === from) return undefined;
        const why = now === to ? await unsafe(d, o.branch) : `지금 ${now.slice(0, 7)}`;
        if (why) return why;
        const r = await o.git(["reset", "--hard", from]);
        return r.code === 0 ? undefined : r.err.slice(0, 160) || `reset exit ${r.code}`;
      } catch (e) {
        return `확인 실패: ${said(e)}`;
      }
    },
  };
};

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
  /** Where it is now. */
  readonly head: () => Promise<string>;
  /** Fast-forwards to `to`; returns why it could not, and then it is where it was. */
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
  /** Installs its packages after it moved either way; returns why it failed. */
  readonly install?: () => Promise<string | undefined>;
}): DeploySide => {
  const d = { git: o.git };
  const files = async (from: string, to: string): Promise<string[]> => {
    const r = await o.git(["diff", "--name-only", from, to]);
    // A diff that cannot be read (a recorded commit gone) still names the checkout, so its scenario stays required.
    if (r.code !== 0) return [`${o.prefix}(git diff 실패: ${r.err.slice(0, 60)})`];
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
        const from = await rev(d, "HEAD");
        // Its remote out of reach (network, expired credentials) holds up nothing else: nothing new from it this time.
        if (fetched.code !== 0) {
          console.log(`DEPLOY_SIDE_FETCH_FAILED ${o.name} ${fetched.err.slice(0, 160)}`);
          return { from, to: from, files: [] };
        }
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
    head: () => rev(d, "HEAD"),
    take: async (to) => {
      const from = await rev(d, "HEAD");
      const r = await o.git(["merge", "--ff-only", to]);
      if (r.code !== 0) return r.err.slice(0, 160) || `merge exit ${r.code}`;
      const bad = await o.install?.();
      if (!bad) return undefined;
      // New code whose packages will not install goes back at once, so the two checkouts never split silently.
      const back = await o.git(["reset", "--hard", from]);
      if (back.code === 0) await o.install?.();
      return `패키지 설치 실패: ${bad}${back.code === 0 ? "" : ` (되돌리기도 실패: ${back.err.slice(0, 80)})`}`;
    },
    back: async (from, to) => {
      try {
        const now = await rev(d, "HEAD");
        // Already there: a run that died between its mark and the merge never moved it.
        if (now === from) return undefined;
        const why = now === to ? await unsafe(d, o.branch) : `지금 ${now.slice(0, 7)}`;
        if (why) return why;
        const r = await o.git(["reset", "--hard", from]);
        if (r.code !== 0) return r.err.slice(0, 160) || `reset exit ${r.code}`;
        const bad = await o.install?.();
        return bad ? `옛 코드 패키지 설치 실패: ${bad}` : undefined;
      } catch (e) {
        return `확인 실패: ${said(e)}`;
      }
    },
  };
};

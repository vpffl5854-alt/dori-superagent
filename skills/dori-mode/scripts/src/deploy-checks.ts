/** Reads of the live checkout the deploy gate makes before it touches anything. */
import type { DeployDeps } from "./deploy-gate.ts";

export const rev = async (d: DeployDeps, ref: string): Promise<string> => {
  const r = await d.git(["rev-parse", ref]);
  if (r.code !== 0) throw new Error(`git rev-parse ${ref}: ${r.err}`);
  return r.out.trim();
};

/** The checkout is refused when it is off the deploy branch or has tracked edits; returns why, or undefined when safe. */
export const unsafe = async (d: DeployDeps, branch: string): Promise<string | undefined> => {
  const onR = await d.git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (onR.code !== 0) throw new Error(`git rev-parse --abbrev-ref HEAD: ${onR.err}`);
  const on = onR.out.trim();
  if (on !== branch) return `브랜치가 ${branch} 가 아니라 ${on}`;
  const st = await d.git(["status", "--porcelain", "--untracked-files=no"]);
  if (st.code !== 0) throw new Error(`git status: ${st.err}`);
  const dirty = st.out.trim();
  return dirty ? `손댄 파일이 있음: ${dirty.split("\n").slice(0, 3).join(", ")}` : undefined;
};

import type { World } from "./fake.ts";

export const head = "a".repeat(40);
export type Runs = { workflow_runs?: unknown[]; total_count?: number } | { fail: string } | { body: string };
export type Settings = {
  mergeCommitAllowed?: boolean;
  squashMergeAllowed?: boolean;
  rebaseMergeAllowed?: boolean;
};

export function gh(w: World, checks: unknown[], runs: Runs = {}, settings: Settings = { mergeCommitAllowed: true }) {
  w.gh = (argv) => {
    if (argv[0] === "repo" && argv[1] === "view" && argv[2] === "o/r")
      return { code: 0, stdout: JSON.stringify(settings) };
    if (argv[1] === "view") return { code: 0, stdout: JSON.stringify({ headRefOid: head }) };
    if (argv[1] === "checks") return { code: 0, stdout: JSON.stringify(checks) };
    if (argv[1] === "merge") {
      const flag = argv.find((a) => a === "--merge" || a === "--squash" || a === "--rebase");
      const key = {
        "--merge": "mergeCommitAllowed",
        "--squash": "squashMergeAllowed",
        "--rebase": "rebaseMergeAllowed",
      } as const;
      if (!flag || settings[key[flag as keyof typeof key]] !== true)
        return { code: 1, stdout: "", stderr: `${flag} merges are not allowed on this repository` };
      return { code: 0, stdout: "" };
    }
    if (argv[0] === "api") {
      if ("fail" in runs) return { code: 1, stdout: "", stderr: runs.fail };
      if ("body" in runs) return { code: 0, stdout: runs.body };
      const list = runs.workflow_runs ?? [];
      return {
        code: 0,
        stdout: JSON.stringify({ total_count: runs.total_count ?? list.length, workflow_runs: list }),
      };
    }
    return { code: 1, stdout: "" };
  };
}

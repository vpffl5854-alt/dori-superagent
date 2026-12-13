import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLane } from "../src/lanes.ts";
import { spawnExec } from "../src/runtime/exec.ts";
import { Store } from "../src/store.ts";
import { setup } from "./harness-setup.ts";

const git = (cwd: string, ...a: string[]): string => {
  const r = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
  if (r.exitCode !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};
const commit = (repo: string, file: string): string => {
  writeFileSync(join(repo, file), `${file}\n`);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", file);
  return git(repo, "rev-parse", "HEAD");
};
const realGit = (d: ReturnType<typeof setup>["d"], root: string) => ({
  ...d,
  store: new Store(root),
  exec: ((cmd, argv, o) => (cmd === "git" ? spawnExec(cmd, argv, o) : d.exec(cmd, argv, o))) as typeof d.exec,
});

describe("a lane's worktree starts at the branch its PR targets", () => {
  test("a deployed checkout one merge behind its branch gives the lane that merge, not the commit before it", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "discord-lane-answer");
    const base = commit(live, "a.txt");
    const tree = git(live, "rev-parse", "HEAD^{tree}");
    const side = git(live, "commit-tree", tree, "-p", base, "-m", "merged.md");
    const merge = git(live, "commit-tree", tree, "-p", base, "-p", side, "-m", "merge lane/merged");
    git(live, "checkout", "-q", "--detach", base);
    git(live, "branch", "-f", "discord-lane-answer", merge);
    git(live, "branch", "-f", "deployed", merge);

    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live, deployBranch: "discord-lane-answer" }));
    const lane = await startLane(realGit(d, root), "fix-x", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(merge);
    expect(git(lane.cwd, "rev-parse", "HEAD^1")).toBe(base);
    expect(readFileSync(join(lane.cwd, "a.txt"), "utf8")).toBe("a.txt\n");
  });

  test("without a deployed branch named, the worktree is the live checkout's HEAD, as before", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "main");
    commit(live, "a.txt");
    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live }));
    const lane = await startLane(realGit(d, root), "fix-y", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(git(live, "rev-parse", "HEAD"));
  });
  test("a deployed branch the checkout does not have falls back to its HEAD, so the lane still opens", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "main");
    commit(live, "a.txt");
    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live, deployBranch: "discord-lane-answer" }));
    const lane = await startLane(realGit(d, root), "fix-z", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(git(live, "rev-parse", "HEAD"));
  });
  test("a deployed branch the checkout does not have falls back to its HEAD, so the lane still opens", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "main");
    commit(live, "a.txt");
    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live, deployBranch: "discord-lane-answer" }));
    const lane = await startLane(realGit(d, root), "fix-z", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(git(live, "rev-parse", "HEAD"));
  });
  test("a deployed branch the checkout does not have falls back to its HEAD, so the lane still opens", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "main");
    commit(live, "a.txt");
    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live, deployBranch: "discord-lane-answer" }));
    const lane = await startLane(realGit(d, root), "fix-z", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(git(live, "rev-parse", "HEAD"));
  });
  test("a deployed branch the checkout does not have falls back to its HEAD, so the lane still opens", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "main");
    commit(live, "a.txt");
    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live, deployBranch: "discord-lane-answer" }));
    const lane = await startLane(realGit(d, root), "fix-z", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(git(live, "rev-parse", "HEAD"));
  });
  test("a deployed branch the checkout does not have falls back to its HEAD, so the lane still opens", async () => {
    const { d, brief } = setup();
    const live = mkdtempSync(join(tmpdir(), "dori-live-"));
    git(live, "init", "-q", "-b", "main");
    commit(live, "a.txt");
    const root = mkdtempSync(join(tmpdir(), "dori-test-"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ liveRepo: live, deployBranch: "discord-lane-answer" }));
    const lane = await startLane(realGit(d, root), "fix-z", brief, { group: "w1", cwd: live });
    expect(git(lane.cwd, "rev-parse", "HEAD")).toBe(git(live, "rev-parse", "HEAD"));
  });
});

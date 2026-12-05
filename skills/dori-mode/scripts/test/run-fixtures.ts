import { readFileSync } from "node:fs";

/** Kills the background process a fixture script wrote the pid of, so a test's forked `sleep` dies with the test. */
export const killGrandchild = (pidFile: string): void => {
  try {
    process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGKILL");
  } catch {
    // never started or already gone
  }
};

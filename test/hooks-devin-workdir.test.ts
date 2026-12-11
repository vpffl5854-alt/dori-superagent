import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { devinWorkdir, promptVars, type Deps } from "../src/harness.ts";
import { setup } from "./harness-setup.ts";

const config = (d: Deps, value: unknown) => writeFileSync(join(d.store.root, "config.json"), JSON.stringify(value));

describe("devinWorkdir in prompts", () => {
  test("devin.workdir in config.json is the folder the prompt names", () => {
    const { d } = setup();
    config(d, { devin: { workdir: "/srv/devin-sessions" } });
    expect(devinWorkdir(d.store.root)).toBe("/srv/devin-sessions");
    expect(promptVars(d)["devinWorkdir"]).toBe("/srv/devin-sessions");
  });

  test("without devin.workdir the prompt names the default folder under the home", () => {
    const { d } = setup();
    expect(devinWorkdir(d.store.root)).toBe(join(homedir(), "Desktop", "아빠", "devin"));
  });

  test("a leading ~/ in devin.workdir expands to the home, and a bare ~ is the home", () => {
    const { d } = setup();
    config(d, { devin: { workdir: "~/work/devin" } });
    expect(devinWorkdir(d.store.root)).toBe(join(homedir(), "work", "devin"));
    config(d, { devin: { workdir: "~" } });
    expect(devinWorkdir(d.store.root)).toBe(homedir());
  });
});

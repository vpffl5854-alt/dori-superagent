import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { up } from "../src/cli-up.ts";
import { groupId } from "../src/runtime/group.ts";
import { World } from "./fake.ts";
import { captureIo } from "./inbox-setup.ts";

describe("dori up", () => {
  test("herdr: the same 8 calls as before runtimes existed, and all four roles registered", async () => {
    const w = new World();
    const d = w.deps();
    const root = d.store.root;
    const { out } = await captureIo(async () => {
      await up(d, "/w");
      return 0;
    });
    // The PATH the pane is spawned with starts at the two tool dirs, so a bare `dori` in the prompt resolves there; the
    // rest of the inherited PATH is this machine's and is not pinned (2026-12-10 lead).
    const pathFlag = w.calls.flatMap((c) => c.argv.filter((a) => a.startsWith("PATH=")));
    expect(pathFlag.length).toBeGreaterThan(0);
    for (const p of pathFlag)
      expect(p.startsWith(`PATH=${join(root, "bin")}:${join(homedir(), ".local/bin")}:`)).toBe(true);
    expect(w.calls.length).toBe(8);
    // (c) With that PATH, a `dori` on it is what the prompt's bare command resolves to; a stub stands in for the real one.
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "dori"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const found = Bun.spawnSync(["bash", "-c", "command -v dori"], {
      env: { ...process.env, PATH: pathFlag[0]!.slice(5) },
    });
    expect(found.stdout.toString().trim()).toBe(join(bin, "dori"));
    expect(JSON.parse(readFileSync(join(root, "roles.json"), "utf8"))).toEqual({
      lead: "w1:p2",
      duty: "w1:p3",
      "duty-loop": "w1:p4",
      "hourly-loop": "w1:p5",
    });
    expect(out).toBe(`UP runtime=herdr lead=w1:p2 duty=w1:p3 loop=w1:p4 hourly=w1:p5 home=${root}`);
  });

  test("hc: four terminals in this home's group, prefixed roles, no herdr workspace variable", async () => {
    const w = new World();
    const d = w.deps({ runtime: "hc" });
    const { out } = await captureIo(async () => {
      await up(d, "/w");
      return 0;
    });
    const runs = w.calls.filter((c) => c.cmd === "hc" && c.argv[1] === "run").map((c) => c.argv);
    expect(runs).toHaveLength(4);
    for (const argv of runs) expect(argv).toContain(`dori.group=${groupId(d.store.root)}`);
    expect(runs.map((a) => a.find((x) => x.startsWith("dori.role=")))).toEqual([
      "dori.role=lead",
      "dori.role=duty",
      "dori.role=duty-loop",
      "dori.role=hourly-loop",
    ]);
    expect(runs.some((a) => a.some((x) => x.startsWith("HERDR_WORKSPACE_ID=")))).toBe(false);
    expect(w.calls.some((c) => c.cmd === "herdr")).toBe(false);
    expect(w.hc.calls.filter((c) => c[0] === "send").map((c) => c.at(-1))).toEqual([
      expect.stringContaining("lead.md"),
      expect.stringContaining("duty.md"),
      "dori duty --interval 60",
      "dori loop",
    ]);
    expect(JSON.parse(readFileSync(join(d.store.root, "roles.json"), "utf8"))).toEqual({
      lead: "hc:t1",
      duty: "hc:t2",
      "duty-loop": "hc:t3",
      "hourly-loop": "hc:t4",
    });
    expect(out).toStartWith("UP runtime=hc lead=hc:t1 duty=hc:t2 loop=hc:t3 hourly=hc:t4 ");
  });

  test("the lead started in another project gets an existing package-absolute QA template path", async () => {
    const w = new World();
    const d = w.deps();
    await captureIo(async () => {
      await up(d, d.store.root);
      return 0;
    });
    const rendered = readFileSync(join(d.store.root, "prompts", "lead.md"), "utf8");
    const template = join(import.meta.dir, "..", "examples", "brief.md");
    const paths = Array.from(rendered.matchAll(/`([^`]+)`/g), (match) => match[1]);
    expect(paths).toContain(template);
    expect(await Bun.file(template).exists()).toBe(true);
  });

  test("a --cwd that is not a directory is refused before any session opens or role is set", async () => {
    const w = new World();
    const d = w.deps();
    for (const cwd of [join(d.store.root, "gone"), join(d.store.root, "roles.json")]) {
      if (cwd.endsWith(".json")) await Bun.write(cwd, "{}");
      await expect(main(["up", "--cwd", cwd], d)).rejects.toThrow(`no directory ${cwd}`);
    }
    expect(w.calls).toEqual([]);
    expect(d.store.roles().lead).toBeUndefined();
  });
});

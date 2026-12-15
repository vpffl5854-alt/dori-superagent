import { expect, test } from "bun:test";
import { resolve } from "node:path";

// bin/debugger-gate.py as the omo hook calls it: the tool call as JSON on stdin, exit 2 refuses it.
const gate = resolve(import.meta.dir, "../bin/debugger-gate.py");
const run = (command: string, tool = "bash"): number =>
  Bun.spawnSync(["python3", gate], { stdin: Buffer.from(JSON.stringify({ tool_name: tool, tool_input: { command } })) })
    .exitCode;

test("a debugger launch is refused, in any of the shapes a lane writes it", () => {
  for (const c of [
    "lldb ./a.out",
    "xcrun lldb -p 123",
    "/usr/bin/lldb -p 1",
    "/Applications/Xcode.app/Contents/SharedFrameworks/LLDB.framework/Resources/debugserver --native-regs",
    "ls && lldb -p 123",
    "ps aux; debugserver 127.0.0.1:1",
    "grep lldb log; lldb ./a.out",
    "find . -exec lldb {} \\;",
    "sudo lldb",
    "timeout 30 lldb ./x",
    "BUN_DEBUGGER=1 bun test",
    "env FOO=1 lldb ./x",
    'bun -e \'Bun.spawn(["lldb", "-p", "1"])\'',
    "echo $(lldb --version)",
    "lldb;",
  ])
    expect([c, run(c)]).toEqual([c, 2]);
});

test("reading about a debugger, or another tool, is let through", () => {
  for (const c of [
    "ps aux | grep lldb",
    "rg debugserver",
    "pgrep -fl debugserver",
    'git commit -m "doc: never run lldb"',
    'gh pr create --body "lldb 금지 규칙"',
    "git log --grep lldb",
    "echo lldb",
    "cat notes/lldb.md",
    "bun test",
  ])
    expect([c, run(c)]).toEqual([c, 0]);
  expect(run("lldb ./a.out", "read")).toBe(0);
});

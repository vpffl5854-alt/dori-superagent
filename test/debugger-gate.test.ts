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
    "sh -c 'lldb ./x'",
    "echo $(lldb --version)",
    'echo "$(lldb --version)"',
    "lldb;",
    "ls | xargs lldb",
  ])
    expect([c, run(c)]).toEqual([c, 2]);
});

test("quoting only hides a debugger name from a shell that will not run it", () => {
  for (const c of [
    "bun --eval 'Bun.spawn([\"lldb\"])'",
    "bash -lc 'lldb ./x'",
    "eval 'lldb ./x'",
    "nice -n 5 lldb ./x",
    "nohup lldb ./x",
    "caffeinate -d lldb ./x",
    "ls | xargs -n1 debugserver",
    "echo \"$(sh -c 'lldb ./a')\"",
    "eval lldb ./a",
    "ls | xargs -n 1 lldb",
    "nice -n 5 lldb",
    "caffeinate lldb ./a",
    "sudo -u root lldb",
    "env -u FOO lldb",
    "find . -exec debugserver {} +",
    "sudo nice -n 5 lldb",
    "sudo env -u FOO lldb",
    "echo \"$(sh -c 'cd /tmp; lldb ./a')\"",
    "echo \"`lldb`\"",
    "echo \"`lldb ./a`\"",
    "echo `lldb`",
    "find . -exec sh -c 'lldb' \\;",
    'bun -e \'Bun.spawnSync(["lldb"])\'',
    'php -r \'system("lldb")\'',
    'deno eval \'new Deno.Command("lldb")\'',
    'Deno.run({cmd:["lldb"]})',
    'lldb -p "$(pgrep -n app)"',
    'lldb "$(pwd)/a.out"',
    'debugserver "localhost:$(cat port)"',
    'lldb -p "`pgrep x`"',
    'osascript -e \'do shell script "lldb"\'',
    "watch 'lldb -p 1'",
    "tmux new -d 'lldb ./a'",
    "screen -dm 'lldb'",
    "script -q /dev/null 'lldb'",
    "caffeinate -t 60 lldb",
    "caffeinate -w 123 lldb",
    "bun -e 'Bun.spawnSync([\"lldb\"])'",
    "php -r 'system(\"lldb\")'",
    "Deno.run({cmd:[\"lldb\"]})",
    "node -e 'require(\"child_process\").execFile(\"/usr/bin/lldb\")'",
    "python3 -c 'import subprocess; subprocess.check_call([\"lldb\"])'",
    "python3 -c 'import os; os.execvp(\"lldb\", [\"lldb\"])'",
    "perl -e 'exec \"lldb\"'",
    'node "$(pwd)/a.js"; lldb -p 1',
    "{ lldb ./a; }",
    "{ lldb ./a; } > out",
    "{ ls; lldb ./a; }",
    "{ cd /tmp && lldb ./a; } 2>&1",
    "for f in *; do lldb $f; done",
    "if x; then lldb; fi",
    "uv run python -c 'import subprocess; subprocess.run([\"lldb\"])'",
    "pnpm exec node -e 'require(\"child_process\").spawn(\"lldb\")'",
    'echo "$(lldb)"',
  ])
    expect([c, run(c)]).toEqual([c, 2]);
});

test("reading about a debugger, or another tool, is let through", () => {
  for (const c of [
    "ps aux | grep lldb",
    "ps -Ao pid,command | grep -E '/lldb|lldb-server|debugserver'",
    "ps aux | grep -E 'lldb|debugserver'",
    "pgrep -fl 'lldb|lldb-server'",
    "rg 'lldb|debugserver' src/",
    "rg debugserver",
    "pgrep -fl debugserver",
    'git commit -m "doc: never run lldb"',
    'gh pr create --body "lldb 금지 규칙"',
    "git log --grep lldb",
    "echo lldb",
    'echo "lldb"',
    'git commit -m "lldb"',
    "echo '$(lldb)'",
    "cat notes/lldb.md",
    "bun test",
    "echo 'Bun.spawn([\"lldb\"])'",
    "grep -rn 'Bun.spawn' src/",
    "printf 'lldb\\n'",
    "man lldb",
    "ls -la | grep lldb",
    "ps aux | awk '/lldb/{print $2}'",
    "x.lldb(1)",
    "foo.debugserver(x)",
    "grep -e lldb log",
    "rg -c lldb src/",
    "echo -e lldb",
    "ls -e lldb",
    "command -v lldb",
    "command -V debugserver",
    "echo '`lldb`'",
    'echo "a;b"',
    "bun test && git commit -m 'drop spawn(\"lldb\")'",
    "python3 -c 'print(\"lldb\")'",
    "node -e 'console.log(\"lldb\")'",
    "echo '-c lldb'",
    "tmux ls",
    "screen -ls",
    "watch -n1 date",
    "osascript -e 'display notification \"x\"'",
    "{ grep lldb log; } 2>&1",
    'node "$(pwd)/a.js"',
    "python3 tool.py --run lldb",
    "node x.js --exec lldb",
    'python3 "$(pwd)/x.py"',
    "{ grep lldb log; } > out",
    "{ ps aux | grep debugserver; }",
    "{ cat notes/lldb.md; }",
  ])
    expect([c, run(c)]).toEqual([c, 0]);
  for (const c of ["tmux ls; lldb ./a", "watch -n1 lldb"]) expect([c, run(c)]).toEqual([c, 2]);
  expect(run("echo {a,b}")).toBe(0);
  expect(run("lldb ./a.out", "read")).toBe(0);
  expect(run("lldb ./a.out", "edit")).toBe(0);
});

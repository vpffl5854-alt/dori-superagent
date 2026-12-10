// Every launch shape the pre-push guard must read as a review (test/hooks-prepush.test.ts runs each through the hook).
const anchor = (t: string) => ` 4242  00:03  bun ./bin/dori.js ${t} o/dori-superagent#20`;
export const LAUNCH_CASES: readonly string[] = [
  anchor("--model opus review"),
  anchor("--brief X review"),
  anchor("--text=hi --model=opus review"),
  anchor("--force review"),
  anchor("review --brief"),
  anchor("review"),
  " 4242  00:03  bun run /r/src/cli.ts review o/dori-superagent#20",
  " 4242  00:03  bunx dori review o/dori-superagent#20",
  " 4242  00:03  timeout 600 dori review o/dori-superagent#20",
  " 4242  00:03  bun /Users/jib/.bun/bin/dori review o/dori-superagent#20",
  " 4242  00:03  bun /r/pr-9/jobs/#12/bin/dori.js review o/dori-superagent#20",
];

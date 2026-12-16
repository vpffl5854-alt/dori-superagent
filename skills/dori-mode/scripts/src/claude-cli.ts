/**
 * The "claude" provider: one question to Claude through the signed-in Claude Code CLI (`claude -p`), no tools, one
 * turn. 지브 2026-12-16: tokenharbor's allowance ran out, so the briefing, SNS and the Mac head ask Claude Sonnet 5.5
 * first. A picture goes in as a stream-json image block, the same question shape askOmoProvider takes.
 */
import type { Thought } from "./omo-provider.ts";

type Part = { type?: string; text?: string; image_url?: { url?: string } };

/** OpenAI-style content parts -> Anthropic content blocks (text, base64 image). */
export const claudeBlocks = (prompt: string | readonly unknown[]): unknown[] =>
  typeof prompt === "string"
    ? [{ type: "text", text: prompt }]
    : (prompt as Part[]).flatMap((p): unknown[] => {
        if (p.type === "text") return [{ type: "text", text: p.text ?? "" }];
        const m = /^data:([^;]+);base64,(.*)$/s.exec(p.image_url?.url ?? "");
        return m ? [{ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } }] : [];
      });

/** The last `result` event of a stream-json run: its text, or the error it carries. */
export const claudeResult = (out: string, code: number, err: string): Thought => {
  let last: { result?: string; is_error?: boolean } | undefined;
  for (const line of out.split("\n")) {
    try {
      const ev = JSON.parse(line) as { type?: string; result?: string; is_error?: boolean };
      if (ev.type === "result") last = ev;
    } catch {}
  }
  if (code === 0 && last && !last.is_error && last.result?.trim()) return { text: last.result.trim() };
  return { error: `claude: ${(last?.result ?? err ?? `exit ${code}`).slice(0, 200) || `exit ${code}`}` };
};

export const askClaude = async (
  model: string,
  prompt: string | readonly unknown[],
  timeoutMs: number,
  bin = process.env["DORI_CLAUDE_BIN"] ?? "claude",
): Promise<Thought> => {
  const input = `${JSON.stringify({ type: "user", message: { role: "user", content: claudeBlocks(prompt) } })}\n`;
  try {
    const p = Bun.spawn(
      [
        bin,
        "-p",
        "--model",
        model,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-turns",
        "1",
        "--tools",
        "",
      ],
      { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", cwd: process.env["TMPDIR"] ?? "/tmp" },
    );
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      p.kill();
    }, timeoutMs);
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    clearTimeout(timer);
    return late ? { error: `claude: timed out after ${timeoutMs}ms` } : claudeResult(out, code, err.trim());
  } catch (e) {
    return { error: `claude: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
  }
};

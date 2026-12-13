function splitLines(stream: string): string[] {
  if (stream === "") return [];
  return stream.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
}

function block(name: string, stream: string, head: number, tail: number): string[] {
  const lines = splitLines(stream);
  const out = [`--- ${name} (${lines.length} lines, ${stream.length} chars) ---`];
  if (lines.length === 0) return [...out, `${name}| <empty>`];
  const kept = head + tail;
  if (lines.length <= kept) return [...out, ...lines.map((l) => `${name}| ${l}`)];
  const clipped = [...lines.slice(0, head), ...lines.slice(-tail)];
  return [
    ...out,
    ...clipped.slice(0, head).map((l) => `${name}| ${l}`),
    `[... ${lines.length - kept} lines elided ...]`,
    ...clipped.slice(head).map((l) => `${name}| ${l}`),
  ];
}

/**
 * The noverdict record: the exit code, then stdout, then stderr. stdout keeps its last 200 lines; stderr keeps its
 * first and last 200 lines, because a stack trace overflows the middle while the cause sits at the top.
 */
export function diagnosticRecord(code: number, stdout: string, stderr: string): string {
  const record = [`dori review failure: exit ${code}; stdout and stderr follow, every line marked`];
  record.push(...block("stdout", stdout, 0, 200));
  record.push(...block("stderr", stderr, 200, 200));
  return record.join("\n");
}

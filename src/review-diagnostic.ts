/** Every stream line carries a marker, so output quoting this header stays content. */
function mark(stream: string, marker: string): string {
  if (stream === "") return `${marker} <empty>\n`;
  return stream
    .split(/\r?\n/)
    .map((l) => `${marker} ${l}\n`)
    .join("");
}

/** The bounded slice a stream keeps: stdout its tail; stderr both ends, since a stack trace overflows the middle. */
function keep(lines: string[], head: number, tail: number): string {
  if (lines.length <= head + tail) return lines.join("\n");
  return `${lines.slice(0, head).join("\n")}\n... elided ...\n${lines.slice(-tail).join("\n")}`;
}

/**
 * The noverdict record: the exit code, then stdout, then stderr. stdout keeps its last 200 lines; stderr keeps its
 * first and last 200 lines, because a stack trace overflows the middle while the cause sits at the top.
 */
export function diagnosticRecord(code: number, stdout: string, stderr: string): string {
  const out = stdout.split(/\r?\n/);
  const err = stderr.split(/\r?\n/);
  const record = [`dori review failure: exit ${code}; stdout and stderr follow, every line marked`];
  record.push(`--- stdout (${out.length} lines, ${stdout.length} chars) ---`, mark(keep(out, 0, 200), "stdout| "));
  record.push(`--- stderr (${err.length} lines, ${stderr.length} chars) ---`, mark(keep(err, 200, 200), "stderr| "));
  return record.join("\n");
}

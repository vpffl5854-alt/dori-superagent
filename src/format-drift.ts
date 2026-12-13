// The format-drift guard: rules and evidence are in ops/recipes/format-drift.md (2026-12-13).
import { resolve } from "node:path";

const PATH_FLAGS = /^(--indent-style|--indent-width|--config-path|--stdin-file-path|--diagnostic-level)$/;
const BIOME = /(^|\/)biome$/;
const SHELL = ["-c", "-lc", "eval", "source", "exec"];

export function formatTargets(argv: readonly string[], cwd: string): string[] {
  const [binary, ...rest] = argv;
  if (binary === undefined || !BIOME.test(binary)) return [];
  const args = rest[0] === "format" ? rest.slice(1) : rest;
  if (!args.some((arg) => arg.startsWith("--write"))) return [];
  if (args.some((arg) => arg.startsWith("--stdin-file-path"))) return [];
  const targets: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg.startsWith("-")) {
      i += PATH_FLAGS.test(arg) ? 1 : 0;
      continue;
    }
    targets.push(resolve(cwd, arg));
  }
  return targets;
}

export function assertFormatQueue(argv: readonly string[], which: (binary: string) => string | null): string[] {
  const binary = argv[0] ?? "";
  if (!binary.includes("/")) return [];
  if (BIOME.test(binary) && which(binary) !== resolve(binary)) return [binary];
  if (SHELL.includes(argv[1] ?? "")) return argv;
  return [];
}

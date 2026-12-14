export type PatchSite = {
  call: string;
  helper: string;
  file: string;
  cwd: string;
  function: string;
};
export type PatchResult = { source: string; changed: boolean; site: PatchSite | null };
export type CopyResult = { path: string; changed: boolean; site: PatchSite | null };
export const SPAWN_SHAPE: string;
export declare const SPAWN_RE: RegExp;
export const ROOTED_MARK: string;
export const RUNTIME_BODY: string;
export const RUNTIME_FN: string;
export const BARE_ROOT: string;
export declare function locateArgs(
  source: string,
  index: number,
): { helper: string; file: string; recipe: string; cwd: string } | null;
export declare function buildPatched(site: Pick<PatchSite, "call" | "helper" | "file" | "cwd">): string;
export declare function runRuntimeFn(file: string, cwd: string): string;
export declare function patchSource(source: string): PatchResult;
export declare function patchCopy(omoJs: string, outDir?: string): CopyResult;
export declare function patchPath(outDir: string): string;

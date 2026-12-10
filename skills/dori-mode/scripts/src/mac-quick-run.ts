/** A quick command (`mac-quick.ts`) run at once, with its answer and, for the screen, a photo. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explainPrompt, type Quick, volumeScript } from "./mac-quick.ts";
import type { ThinkConfig } from "./mac-think.ts";
import { askOmoProvider, withImage } from "./omo-provider.ts";
import { run } from "./run.ts";

/** A quick command (`mac-quick.ts`) run at once, with its answer and, for the screen, a photo. */
export const runQuick = async (
  q: Quick,
  openApp: (app: string, background?: boolean) => Promise<boolean>,
  think?: ThinkConfig,
): Promise<{ ok: boolean; text: string; photo?: Uint8Array<ArrayBuffer> }> => {
  if (q.kind === "screen" || q.kind === "explain") {
    const file = join(tmpdir(), `mac-screen-${Date.now()}.jpg`);
    const r = await run(["screencapture", "-x", "-t", "jpg", file], { timeoutMs: 20_000 });
    if (r.code !== 0 || !existsSync(file)) return { ok: false, text: "화면을 못 찍었어요" };
    // Small enough for a quick upload and a model's picture budget, big enough to read a dialog.
    await run(["sips", "-Z", "1600", file], { timeoutMs: 20_000 });
    const photo = new Uint8Array(readFileSync(file));
    rmSync(file, { force: true });
    if (q.kind === "screen") return { ok: true, text: "지금 맥 화면이에요", photo };
    const t = think ?? {};
    const a = await askOmoProvider(
      t.provider ?? "hive2",
      t.deepseekModel ?? "deepseek-ai/deepseek-v4.1-flash-1017",
      withImage(explainPrompt(q.question), photo),
      120_000,
    );
    return "text" in a
      ? { ok: true, text: a.text, photo }
      : { ok: false, text: `화면을 못 읽었어요: ${a.error}`, photo };
  }
  if (q.kind === "open") {
    const ok = await openApp(q.app, false);
    return { ok, text: ok ? `${q.app}을(를) 열었어요` : `${q.app}을(를) 못 찾았어요` };
  }
  const osa = (script: string) => run(["osascript", "-e", script], { timeoutMs: 10_000 });
  const before = Number((await osa("output volume of (get volume settings)")).out) || 0;
  const r = await osa(volumeScript(q, before));
  if (r.code !== 0) return { ok: false, text: "소리를 못 바꿨어요" };
  if (q.kind === "mute") return { ok: true, text: q.on ? "음소거했어요" : "음소거를 풀었어요" };
  const after = Number((await osa("output volume of (get volume settings)")).out) || 0;
  return { ok: true, text: `볼륨 ${before} → ${after}` };
};

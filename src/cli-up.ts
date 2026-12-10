import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { shq } from "./delivery.ts";
import { prompt, type Deps } from "./harness.ts";
import { refText } from "./refs.ts";
import { groupId } from "./runtime/group.ts";
import { openSession, type SessionRef } from "./runtime/types.ts";
import { RuntimeChoiceError } from "./runtime/select.ts";

/**
 * Writes one prompt to disk. `{{dori}}` resolves to the bare command name: the pane's PATH is what makes it
 * resolve (see up), and a prompt carrying a home path or this store's name would be host-specific. Nothing else is filled
 * in - a token without a value stays visible rather than silently changing what the agent is told (2026-12-10 lead).
 */
export function renderPromptFile(d: Deps, name: string): string {
  const dir = join(d.store.root, "prompts");
  mkdirSync(dir, { recursive: true });
  const src = prompt(name, { dori: process.env["DORI_PROMPT_CMD"] ?? "dori" });
  const out = join(dir, name);
  writeFileSync(out, src);
  return out;
}

/**
 * Opens lead, duty, the duty loop and the hourly loop on the selected runtime and registers all four roles. herdr: the
 * lead is a new workspace's root pane, duty a tab in it, the loops splits below duty. hc: four terminals labelled with
 * this home's group.
 */
export async function up(d: Deps, cwd: string): Promise<void> {
  const rt = d.runtimes.default;
  // The prompt names the command as bare `dori`, so this pane's shell has to be able to resolve it: this Mac has no
  // `dori` on PATH, and a prompt carrying $HOME or the store's name would be host-specific (2026-12-10 lead).
  // An omo-host session refuses any env at all (it runs in the host's own environment), so it gets none: passing the PATH
  // there made `dori up` fail on that runtime, which worked before (2026-12-10 review).
  const toolPath = `${join(d.store.root, "bin")}:${join(homedir(), ".local/bin")}`;
  const env: Record<string, string> =
    rt.kind === "omo-host" ? {} : { DORI_HOME: d.store.root, PATH: `${toolPath}:${process.env["PATH"] ?? ""}` };
  const agent = (name: string) => `${d.agentCmd} --append-system-prompt ${shq(renderPromptFile(d, name))}`;
  // herdr ignores the group of a workspace-root session and reports the new workspace as the lead ref's group.
  // The pane gets the same home the prompt was rendered for: `{{dori}} review/merge` and the hooks inside it read this
  // home's receipts, and a pane left at the `~/.dori` default would look for them where none are written (#29 review).
  const lead = await openSession(
    rt,
    { name: "dori", role: "lead", container: "workspace-root", cwd, env, group: groupId(d.store.root) },
    agent("lead.md"),
  );
  d.store.setRole("lead", lead);
  const group = lead.group;
  const inGroup = group === undefined ? {} : { group };
  const duty = await openSession(
    rt,
    { name: "duty", role: "duty", container: "tab", cwd, env, ...inGroup },
    agent("duty.md"),
  );
  d.store.setRole("duty", duty);
  const loop = await openSession(
    rt,
    { name: "duty-loop", role: "duty-loop", container: "split-below", near: duty, cwd, env, ...inGroup },
    `${d.doriCmd} duty --interval 60`,
  );
  d.store.setRole("duty-loop", loop);
  const hourlyEnv = rt.kind === "herdr" && group !== undefined ? { ...env, HERDR_WORKSPACE_ID: group } : env;
  const hourly = await openSession(
    rt,
    { name: "hourly-loop", role: "hourly-loop", container: "split-below", near: loop, cwd, env: hourlyEnv, ...inGroup },
    `${d.doriCmd} loop`,
  );
  d.store.setRole("hourly-loop", hourly);
  console.log(
    `UP runtime=${rt.kind} lead=${refText(lead)} duty=${refText(duty)} loop=${refText(loop)} hourly=${refText(hourly)} home=${d.store.root}`,
  );
}

/** The runtime line first (a runtime that cannot be chosen is shown, not thrown; a bad setting still throws). */
function runtimeLine(d: Deps): string {
  try {
    const c = d.choice();
    return `RUNTIME ${c.kind} (from ${c.source})`;
  } catch (e) {
    if (e instanceof RuntimeChoiceError) return `RUNTIME unset: ${e.message}`;
    throw e;
  }
}

export function status(d: Deps): void {
  console.log(runtimeLine(d));
  const roles = d.store.roles();
  const show = (ref: SessionRef | undefined) => (ref ? refText(ref) : "-");
  console.log(`lead=${show(roles.lead)} duty=${show(roles.duty)} home=${d.store.root}`);
  for (const l of d.store.lanes()) {
    const last = l.log.at(-1);
    const age = Math.round((d.now() - l.lastActivityAt) / 60_000);
    console.log(
      `${l.key.padEnd(24)} ${l.status.padEnd(8)} ${l.sessionRef.runtime.padEnd(5)} ${refText(l.sessionRef).padEnd(14)} budget ${l.budgetMin ?? "-"}m active ${age}m ago  ${last ? `${last.kind}: ${last.text.slice(0, 60)}` : ""}`,
    );
  }
}

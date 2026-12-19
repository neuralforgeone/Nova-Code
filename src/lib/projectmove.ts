// A project's remembered model and "always allow" choices are keyed by its folder.
// When the folder moves or is renamed, they follow it: the project's fingerprint
// (origin URL and root commits, recorded when it was open) names the old entry.

import { inTauri } from "./platform";
import type { AgentSettings } from "./agentcfg";

/** The project's fingerprint at `root`, or null when it has no origin or no commit. */
export async function fingerprintOf(root: string): Promise<string | null> {
  if (!inTauri()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string | null>("project_print", { path: root })) ?? null;
  } catch {
    return null;
  }
}

/**
 * Moves the entries of a recent project whose folder is gone to `root`, when `root`
 * has none of its own and has the same fingerprint. `prints` maps recent project paths
 * to their fingerprints; `missing` holds the paths that no longer exist.
 */
export function carryProject(
  agent: AgentSettings,
  prints: Readonly<Record<string, string>>,
  root: string,
  print: string | null,
  missing: ReadonlySet<string>,
): { agent: AgentSettings; prints: Record<string, string> } {
  if (!print) return { agent, prints: { ...prints } };
  const kept: Record<string, string> = { ...prints, [root]: print };
  const has = (p: string) => !!agent.projectModels[p] || !!agent.projectAllow[p];
  if (has(root)) return { agent, prints: kept };
  const from = Object.keys(prints).find((p) => p !== root && prints[p] === print && missing.has(p) && has(p));
  if (!from) return { agent, prints: kept };
  const projectModels = { ...agent.projectModels };
  const projectAllow = { ...agent.projectAllow };
  if (projectModels[from]) {
    projectModels[root] = projectModels[from];
    delete projectModels[from];
  }
  if (projectAllow[from]) {
    projectAllow[root] = projectAllow[from];
    delete projectAllow[from];
  }
  delete kept[from];
  return { agent: { ...agent, projectModels, projectAllow }, prints: kept };
}

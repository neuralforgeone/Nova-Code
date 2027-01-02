// Before a folder is opened for the first time: does its repository start programs when git runs in it?
// A clone never does. A folder from an archive can, and NovaCode runs git as soon as it opens one.

import { t } from "./i18n";
import { folderName } from "./paths";
import { inTauri } from "./platform";

export interface GateDeps {
  /** Folders that were open before or that the user already said yes to. */
  known(): readonly string[];
  /** What the repository would start ("core.fsmonitor: x.exe", "hook: post-checkout"). */
  programs(path: string): Promise<string[]>;
  ask(title: string, body: string): Promise<boolean>;
  trust(path: string): void;
}

const key = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
const SHOWN = 8;

/** May this folder be opened? `mine`: NovaCode made it just now. */
export async function mayOpen(d: GateDeps, path: string, mine = false): Promise<boolean> {
  if (mine || d.known().some((k) => key(k) === key(path))) return true;
  const found = await d.programs(path);
  if (!found.length) return true;
  const list = found.slice(0, SHOWN).map((f) => `- ${f.length > 120 ? `${f.slice(0, 120)}…` : f}`);
  if (found.length > SHOWN) list.push(`- ${t("and {n} more", { n: found.length - SHOWN })}`);
  const ok = await d.ask(
    t("Open {folder}?", { folder: folderName(path) }),
    `${t("This repository starts programs of its own while git works in it, and NovaCode uses git as soon as a folder is open. Open it only if you know where it comes from.")}\n\n${list.join("\n")}`,
  );
  if (ok) d.trust(path);
  return ok;
}

/** An answer that does not come counts as "nothing found": opening the folder says what is wrong with it. */
export async function repoPrograms(path: string): Promise<string[]> {
  if (!inTauri()) return [];
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string[]>("repo_programs", { path }).catch(() => []);
}

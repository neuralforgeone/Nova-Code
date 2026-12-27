// Settings › Privacy › "Delete all NovaCode data": the keychain accounts NovaCode knows
// from its settings (Windows also lists them from the keychain itself), and the two
// confirmations before anything goes.

import type { Settings } from "./settings";
import { t, tn } from "./i18n";

/** provider:<id>, env:<environment>:<NAME> and env:mcp-<server>:<NAME>, as the core names them. */
export function knownAccounts(s: Pick<Settings, "agent" | "environments">): string[] {
  const out = s.agent.providers.filter((p) => p.hasKey).map((p) => `provider:${p.id}`);
  for (const e of s.environments) for (const n of e.secrets) out.push(`env:${e.id}:${n}`);
  for (const m of s.agent.power.mcp) for (const n of m.secrets) out.push(`env:mcp-${m.id}:${n}`);
  return [...new Set(out)];
}

export interface Inventory {
  folder: string;
  entries: { name: string; dir: boolean; files: number; bytes: number }[];
  accounts: string[];
  /** macOS: the browser kept cookies and site data, which WebKit has outside the folder. */
  browser?: boolean;
}

const size = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** The exact list the first confirmation shows. */
export function inventoryText(inv: Inventory): string {
  const files = inv.entries.length
    ? inv.entries.map((e) => `• ${e.name}${e.dir ? "/" : ""} (${tn(e.files, "{n} file", "{n} files")}, ${size(e.bytes)})`).join("\n")
    : t("• nothing yet");
  const keys = inv.accounts.length ? inv.accounts.map((a) => `• ${a}`).join("\n") : t("• none");
  return [
    t("Everything in {folder}:", { folder: inv.folder }),
    files,
    ...(inv.browser ? [`• ${t("The kept cookies and site data of NovaCode's browser")}`] : []),
    "",
    t("Keychain entries (service dev.novacode.app):"),
    keys,
    "",
    t("Your project folders and your own branches are not touched. Worktree folders NovaCode made are deleted; their branches stay in your repositories."),
  ].join("\n");
}

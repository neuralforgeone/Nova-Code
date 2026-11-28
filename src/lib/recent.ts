// The recent-projects lists (empty screen, project menu): folders that were
// deleted or moved are shown as missing, with "remove", instead of as projects.

import { inTauri } from "./platform";

/** The paths among `paths` that are no longer folders on this computer. */
export async function missingPaths(paths: readonly string[]): Promise<Set<string>> {
  if (!paths.length || !inTauri()) return new Set();
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const ok = await invoke<boolean[]>("dirs_exist", { paths: [...paths] });
    return new Set(paths.filter((_, i) => ok[i] === false));
  } catch {
    return new Set();
  }
}

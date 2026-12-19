// Native file and folder pickers. The Rust side (src-tauri/src/picker.rs) owns them to the
// main window, so they open in front of it.

export interface PickOptions {
  directory?: boolean;
  multiple?: boolean;
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}

/** The chosen paths, or null when the user cancelled. */
export async function pickPaths(o: PickOptions): Promise<string[] | null> {
  const { invoke } = await import("@tauri-apps/api/core");
  const r = await invoke<string[]>("pick_paths", {
    directory: !!o.directory,
    multiple: !!o.multiple,
    title: o.title,
    defaultPath: o.defaultPath,
    filters: o.filters,
  });
  return r.length ? r : null;
}

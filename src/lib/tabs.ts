// Editor tab state, kept free of the DOM so it is easy to test. A tab is
// a file (the editable document), a diff (HEAD vs. the work tree), the
// Browser or the Review (one each, with a fixed path).

export type TabKind = "file" | "diff" | "browser" | "review";

export interface Tab {
  id: string;
  kind: TabKind;
  path: string;
  dirty: boolean;
}

export interface TabsState {
  tabs: Tab[];
  active: string | null;
}

export const EMPTY_TABS: TabsState = { tabs: [], active: null };

export const tabId = (kind: TabKind, path: string): string => `${kind}:${path}`;

/** Opens a tab (right after the active one) or focuses it when already open. */
export function openTab(s: TabsState, kind: TabKind, path: string): TabsState {
  const id = tabId(kind, path);
  if (s.tabs.some((t) => t.id === id)) return { ...s, active: id };
  const at = s.active ? s.tabs.findIndex((t) => t.id === s.active) + 1 : s.tabs.length;
  const tabs = [...s.tabs.slice(0, at), { id, kind, path, dirty: false }, ...s.tabs.slice(at)];
  return { tabs, active: id };
}

export function activate(s: TabsState, id: string): TabsState {
  return s.tabs.some((t) => t.id === id) ? { ...s, active: id } : s;
}

/** Closes a tab. Closing the active one focuses its right neighbour, else its left. */
export function closeTab(s: TabsState, id: string): TabsState {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  if (s.active !== id) return { tabs, active: s.active };
  const next = tabs[i] ?? tabs[i - 1] ?? null;
  return { tabs, active: next ? next.id : null };
}

/** Moves to the next or previous tab, wrapping around. */
export function cycle(s: TabsState, dir: 1 | -1): TabsState {
  if (!s.tabs.length) return s;
  const i = s.tabs.findIndex((t) => t.id === s.active);
  const n = s.tabs.length;
  return { ...s, active: s.tabs[(i + dir + n) % n].id };
}

export function setDirty(s: TabsState, path: string, dirty: boolean): TabsState {
  const id = tabId("file", path);
  const t = s.tabs.find((x) => x.id === id);
  if (!t || t.dirty === dirty) return s;
  return { ...s, tabs: s.tabs.map((x) => (x.id === id ? { ...x, dirty } : x)) };
}

/** Follows a rename: every tab at or under `from` now points under `to`. */
export function renamePath(s: TabsState, from: string, to: string): TabsState {
  const move = (p: string) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
  const tabs = s.tabs.map((t) => {
    const path = move(t.path);
    return path === t.path ? t : { ...t, path, id: tabId(t.kind, path) };
  });
  const old = s.tabs.find((t) => t.id === s.active);
  const active = old ? tabs[s.tabs.indexOf(old)].id : s.active;
  return { tabs, active };
}

/** Closes every tab at or under `path` (after a delete). */
export function closePath(s: TabsState, path: string): TabsState {
  let out = s;
  for (const t of s.tabs) if (t.path === path || t.path.startsWith(`${path}/`)) out = closeTab(out, t.id);
  return out;
}

export const activeTab = (s: TabsState): Tab | undefined => s.tabs.find((t) => t.id === s.active);

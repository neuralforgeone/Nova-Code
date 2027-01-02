// The open project: Explorer tree, git status, editor tabs and documents. Rust does
// the IO (see ./ipc). Documents are CodeMirror EditorStates per path; the one EditorView
// sends edits back through `viewUpdated`, so the stored state is always current.

import { createSignal } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { Text, Transaction, type EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { bringIn } from "../editor/bringin";
import { setOriginal } from "../editor/changeBars";
import { revealLine } from "../editor/jump";
import { languageSlot } from "../editor/setup";
import type { Entry, FileStatus, FsChanges, ProjectInfo, RepoStatus, WorkspaceApi } from "./ipc";
import { dirname, isUnder, rebase } from "./paths";
import type { ProjectSession } from "./restore";
import * as T from "./tabs";

export interface WorkspaceDeps {
  api: WorkspaceApi;
  /** Builds the editor state for a newly opened file. */
  makeState: (path: string, text: string) => EditorState;
  /** Loads syntax support for a path (null for plain text). */
  loadLanguage?: (path: string) => Promise<import("@codemirror/state").Extension | null>;
  onError?: (message: string) => void;
  /** Saving a file whose same lines changed on disk: keep the user's text, take the disk's, or do nothing. */
  onClash?: (path: string) => Promise<Clash>;
}

export type Clash = "mine" | "disk" | "cancel";

interface Doc {
  state: EditorState;
  /** The text as last read from or written to disk. */
  saved: Text;
  eol: "\n" | "\r\n";
  bom: boolean;
  head: string | null;
}

export interface Reveal {
  path: string;
  line: number;
  /** Last line of a range to flash (a walkthrough step). */
  end?: number;
  seq: number;
}

export interface TreeState {
  /** Loaded folder listings by relative path ("" is the root). */
  children: Record<string, Entry[]>;
  expanded: Record<string, boolean>;
}

export type Workspace = ReturnType<typeof createWorkspace>;

/** The smallest single replacement turning `a` into `b`, so a reload keeps the cursor where it was. */
export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++;
  return { from: start, to: a.length - end, insert: b.slice(start, b.length - end) };
}

export function createWorkspace(deps: WorkspaceDeps) {
  const { api } = deps;
  const fail = (e: unknown) => deps.onError?.(e instanceof Error ? e.message : String(e));

  const [project, setProject] = createSignal<ProjectInfo | null>(null);
  const [branch, setBranch] = createSignal<string | null>(null);
  const [tree, setTree] = createStore<TreeState>({ children: {}, expanded: {} });
  const [selected, setSelected] = createSignal<string | null>(null);
  const [status, setStatus] = createSignal<RepoStatus | null>(null);
  const [tabs, setTabs] = createSignal<T.TabsState>(T.EMPTY_TABS);
  const [reveal, setReveal] = createSignal<Reveal | null>(null);
  const [cursor, setCursor] = createSignal<{ line: number; col: number } | null>(null);
  /** Bumped after a tab restore (see EditorArea's scroll memory). */
  const [restoreEpoch, setRestoreEpoch] = createSignal(0);
  /** Bumped per path when its disk, editor or HEAD text changes (the diff view listens). */
  const [revs, setRevs] = createStore<Record<string, number>>({});

  const docs = new Map<string, Doc>();
  const opening = new Map<string, Promise<void>>();
  let view: EditorView | null = null;
  let viewPath: string | null = null;
  let revealSeq = 0;

  // Status by path, rebuilt only when the status object changes.
  let statusKey: RepoStatus | null = null;
  let statusCache = new Map<string, FileStatus>();
  const statusOf = (path: string): FileStatus | undefined => {
    const s = status();
    if (s !== statusKey) {
      statusKey = s;
      statusCache = new Map((s?.files ?? []).map((f) => [f.path, f]));
    }
    return statusCache.get(path);
  };

  const bump = (path: string) => setRevs(path, (n) => (n ?? 0) + 1);

  /** Applies a transaction to a document, through the view when it shows it. */
  function dispatchTo(path: string, spec: TransactionSpec) {
    const d = docs.get(path);
    if (!d) return;
    if (view && viewPath === path) view.dispatch(spec);
    else d.state = d.state.update(spec).state;
  }

  function markDirty(path: string) {
    const d = docs.get(path);
    if (d) setTabs((s) => T.setDirty(s, path, !d.state.doc.eq(d.saved)));
  }

  /** Called by the editor view after every update. */
  function viewUpdated(path: string, state: EditorState, docChanged: boolean) {
    const d = docs.get(path);
    if (!d) return;
    d.state = state;
    if (docChanged) {
      markDirty(path);
      bump(path);
    }
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    setCursor({ line: line.number, col: head - line.from + 1 });
  }

  /** The view announces which document it shows (null when it shows none). */
  function attachView(v: EditorView | null, path: string | null) {
    view = v;
    viewPath = v ? path : null;
    if (v && path) applyReveal();
  }

  async function openFile(path: string): Promise<void> {
    if (docs.has(path)) {
      setTabs((s) => T.openTab(s, "file", path));
      return;
    }
    const pending = opening.get(path);
    if (pending) return pending;
    const p = (async () => {
      const ft = await api.readFile(path);
      const head = project()?.repo ? await api.headText(path).catch(() => null) : null;
      let state = deps.makeState(path, ft.text);
      if (head !== null || project()?.repo) state = state.update({ effects: setOriginal.of(head ?? "") }).state;
      docs.set(path, { state, saved: state.doc, eol: ft.eol, bom: ft.bom, head });
      setTabs((s) => T.openTab(s, "file", path));
      void deps.loadLanguage?.(path).then((ext) => {
        if (ext && docs.has(path)) dispatchTo(path, { effects: languageSlot.reconfigure(ext) });
      });
    })();
    opening.set(path, p);
    try {
      await p;
    } finally {
      opening.delete(path);
    }
  }

  /** Consumes a pending reveal once its document is the active one on screen. */
  function applyReveal() {
    const r = reveal();
    if (!r) return;
    const active = T.activeTab(tabs());
    if (!active || active.kind !== "file" || active.path !== r.path) return;
    if (view && viewPath !== r.path) return; // the view switches first, then calls back
    const d = docs.get(r.path);
    if (!d) return;
    setReveal(null);
    dispatchTo(r.path, revealLine(d.state, r.line, r.end));
    view?.focus();
  }

  /**
   * Opens `path` in the editor, scrolls to `line` (1-based) and flashes it.
   * Chat cards, find results and diff lines call this.
   */
  async function openAt(path: string, line = 1, end?: number): Promise<boolean> {
    try {
      await openFile(path);
    } catch (e) {
      fail(e);
      return false;
    }
    setReveal({ path, line, end, seq: ++revealSeq });
    applyReveal();
    return true;
  }

  async function save(path: string): Promise<boolean> {
    const d = docs.get(path);
    if (!d) return false;
    // An agent may have written the file since it was read.
    if ((await catchUp(path)) === "clash") {
      const pick = (await deps.onClash?.(path)) ?? "cancel";
      if (pick === "cancel") return false;
      if (pick === "disk") return catchUp(path, true).then((r) => r === "ok");
    }
    const snapshot = d.state.doc;
    try {
      await api.writeFile(path, snapshot.toString(), d.eol, d.bom);
    } catch (e) {
      fail(e);
      return false;
    }
    d.saved = snapshot;
    markDirty(path);
    scheduleStatus();
    return true;
  }

  /**
   * Brings the text on disk into an open file. Unsaved edits stay: when the same lines changed
   * on disk nothing is touched ("clash"), unless `over` says to take the disk's text.
   */
  async function catchUp(path: string, over = false): Promise<"ok" | "gone" | "clash"> {
    let ft: Awaited<ReturnType<typeof api.readFile>>;
    try {
      ft = await api.readFile(path);
    } catch (e) {
      if (over) fail(e);
      // Gone: saving makes it again. Anything else there now is not ours to write over.
      return /os error [23]\)/.test(String((e as Error)?.message ?? e)) ? "gone" : "clash";
    }
    const d = docs.get(path);
    if (!d) return "gone";
    const disk = Text.of(ft.text.replace(/\r\n?/g, "\n").split("\n"));
    const doc = d.state.doc;
    if (!d.saved.eq(disk)) {
      if (over || doc.eq(d.saved)) dispatchTo(path, { changes: minimalChange(doc.toString(), disk.toString()) });
      else if (!doc.eq(disk)) {
        const changes = bringIn(d.saved, doc, disk);
        if (!changes) return "clash";
        // Not in the undo history: undo takes back the user's own edits only.
        dispatchTo(path, { changes, annotations: Transaction.addToHistory.of(false) });
      }
      d.saved = disk;
      markDirty(path);
      bump(path);
    }
    d.eol = ft.eol;
    d.bom = ft.bom;
    return "ok";
  }
  const reloadFromDisk = (path: string) => catchUp(path);

  async function refreshHeads() {
    if (!project()?.repo) return;
    await Promise.all(
      [...docs.keys()].map(async (path) => {
        const head = await api.headText(path).catch(() => null);
        const d = docs.get(path);
        if (!d || d.head === head) return;
        d.head = head;
        dispatchTo(path, { effects: setOriginal.of(head ?? "") });
        bump(path);
      }),
    );
  }

  /** Forgets a document and closes its tabs. Unsaved edits are dropped: ask first. */
  function closeTab(id: string) {
    const t = tabs().tabs.find((x) => x.id === id);
    setTabs((s) => T.closeTab(s, id));
    if (t?.kind === "file") {
      docs.delete(t.path);
      if (viewPath === t.path) viewPath = null;
    }
  }

  /** 1-based cursor line of an open file. */
  function cursorLine(path: string): number | undefined {
    const d = docs.get(path);
    return d ? d.state.doc.lineAt(d.state.selection.main.head).number : undefined;
  }

  /**
   * Reopens saved tabs in order, puts each file's cursor back on its line and
   * focuses the saved active tab. Files that no longer open are skipped.
   */
  async function restoreSession(s: ProjectSession): Promise<number> {
    await refreshStatus();
    let opened = 0;
    for (const t of s.tabs) {
      if (t.kind === "file") {
        try {
          await openFile(t.path);
        } catch {
          continue;
        }
        const line = s.lines[t.path];
        const d = docs.get(t.path);
        if (line && d) {
          const pos = d.state.doc.line(Math.min(line, d.state.doc.lines)).from;
          dispatchTo(t.path, { selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
        }
      } else {
        // A diff is worth reopening while the file exists or still has changes.
        const exists = await api.readFile(t.path).then(
          () => true,
          (e: Error) => /binary|too large|UTF-8/.test(e.message),
        );
        if (!exists && !statusOf(t.path)) continue;
        setTabs((st) => T.openTab(st, "diff", t.path));
      }
      opened++;
    }
    // Each tab was on screen for a moment; the editor drops those scroll
    // positions so every file opens at its cursor.
    setRestoreEpoch((n) => n + 1);
    const a = s.tabs[s.active];
    if (a) setTabs((st) => T.activate(st, T.tabId(a.kind, a.path)));
    return opened;
  }

  async function loadDir(rel: string): Promise<void> {
    try {
      const entries = await api.listDir(rel);
      setTree("children", rel, reconcile(entries, { key: "path" }));
    } catch {
      // The folder is gone: forget it and anything under it.
      setTree(
        produce((t) => {
          for (const k of Object.keys(t.children)) if (k && isUnder(k, rel)) delete t.children[k];
          for (const k of Object.keys(t.expanded)) if (isUnder(k, rel)) delete t.expanded[k];
        }),
      );
    }
  }

  async function toggleDir(rel: string, open?: boolean) {
    const next = open ?? !tree.expanded[rel];
    setTree("expanded", produce((e) => (next ? (e[rel] = true) : delete e[rel])));
    if (next && !tree.children[rel]) await loadDir(rel);
  }

  /** Expands every folder above `path` so it is visible, and selects it. */
  async function revealInTree(path: string) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) await toggleDir(parts.slice(0, i).join("/"), true);
    setSelected(path);
  }

  function collapseAll() {
    setTree("expanded", reconcile({}));
  }

  async function createPath(parent: string, name: string, dir: boolean): Promise<string | null> {
    try {
      const path = await api.createPath(parent, name, dir);
      if (parent) await toggleDir(parent, true);
      await loadDir(parent);
      setSelected(path);
      if (!dir) await openFile(path);
      return path;
    } catch (e) {
      fail(e);
      return null;
    }
  }

  async function renamePath(from: string, newName: string): Promise<string | null> {
    try {
      const to = await api.renamePath(from, newName);
      for (const [p, d] of [...docs]) {
        if (isUnder(p, from)) {
          docs.delete(p);
          docs.set(rebase(p, from, to), d);
        }
      }
      if (viewPath && isUnder(viewPath, from)) viewPath = rebase(viewPath, from, to);
      setTabs((s) => T.renamePath(s, from, to));
      setTree(
        produce((t) => {
          for (const k of Object.keys(t.expanded)) {
            if (isUnder(k, from)) {
              delete t.expanded[k];
              t.expanded[rebase(k, from, to)] = true;
            }
          }
          for (const k of Object.keys(t.children)) if (k && isUnder(k, from)) delete t.children[k];
        }),
      );
      await loadDir(dirname(from));
      for (const k of Object.keys(tree.expanded)) if (isUnder(k, to)) await loadDir(k);
      setSelected(to);
      scheduleStatus();
      return to;
    } catch (e) {
      fail(e);
      return null;
    }
  }

  async function deletePath(path: string): Promise<boolean> {
    try {
      await api.deletePath(path);
    } catch (e) {
      fail(e);
      return false;
    }
    for (const t of tabs().tabs) if (isUnder(t.path, path)) closeTab(t.id);
    for (const p of [...docs.keys()]) if (isUnder(p, path)) docs.delete(p);
    if (selected() && isUnder(selected()!, path)) setSelected(null);
    await loadDir(dirname(path));
    scheduleStatus();
    return true;
  }

  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let statusRunning = false;
  let statusAgain = false;

  async function refreshStatus() {
    if (!project()) return;
    if (statusRunning) {
      statusAgain = true;
      return;
    }
    statusRunning = true;
    try {
      const root = project()?.root;
      const s = await api.status();
      if (project()?.root === root) {
        setStatus(s);
        if (s.branch !== branch()) setBranch(s.branch);
      }
    } catch (e) {
      console.error("novacode: git status failed", e);
    } finally {
      statusRunning = false;
      if (statusAgain) {
        statusAgain = false;
        void refreshStatus();
      }
    }
  }

  function scheduleStatus(ms = 150) {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => void refreshStatus(), ms);
  }

  async function setStaged(paths: string[], staged: boolean) {
    try {
      await (staged ? api.stage(paths) : api.unstage(paths));
    } catch (e) {
      fail(e);
    }
    await refreshStatus();
  }

  function reset() {
    docs.clear();
    view = null;
    viewPath = null;
    setTabs(T.EMPTY_TABS);
    setTree(reconcile({ children: {}, expanded: {} }));
    setSelected(null);
    setStatus(null);
    setReveal(null);
    setCursor(null);
    setRevs(reconcile({}));
  }

  async function openProject(path: string): Promise<ProjectInfo> {
    const info = await api.openProject(path);
    reset();
    setProject(info);
    setBranch(info.branch);
    await loadDir("");
    void refreshStatus();
    return info;
  }

  async function closeProject() {
    await api.closeProject().catch(() => {});
    reset();
    setProject(null);
    setBranch(null);
  }

  /** Applies a batch from the file watcher. */
  async function onChanged(c: FsChanges) {
    const p = project();
    if (!p || c.root !== p.root) return;
    if (c.rescan) {
      await Promise.all(Object.keys(tree.children).map(loadDir));
      await Promise.all([...docs.keys()].map(reloadFromDisk));
    } else {
      const dirs = new Set<string>();
      for (const path of c.paths) {
        dirs.add(dirname(path));
        if (tree.children[path]) dirs.add(path);
      }
      await Promise.all([...dirs].filter((d) => tree.children[d] !== undefined).map(loadDir));
      await Promise.all(c.paths.filter((path) => docs.has(path)).map(reloadFromDisk));
      for (const path of c.paths) bump(path);
    }
    if (c.git || c.rescan) {
      void api.branch().then((b) => project() && setBranch(b));
      await refreshHeads();
      for (const k of Object.keys(revs)) bump(k);
    }
    scheduleStatus(c.git ? 50 : 250);
  }

  let unlisten: (() => void) | undefined;
  async function listen() {
    unlisten?.();
    unlisten = await api.onChanged((c) => void onChanged(c));
  }

  return {
    // state
    project,
    branch,
    tree,
    selected,
    setSelected,
    status,
    statusOf,
    tabs,
    reveal,
    cursor,
    revs,
    // documents
    doc: (path: string) => docs.get(path),
    docText: (path: string) => docs.get(path)?.state.doc.toString(),
    isDirty: (path: string) => tabs().tabs.some((t) => t.kind === "file" && t.path === path && t.dirty),
    dirtyPaths: () => tabs().tabs.filter((t) => t.dirty).map((t) => t.path),
    openFile,
    openAt,
    openDiff: (path: string) => setTabs((s) => T.openTab(s, "diff", path)),
    /** The Browser tab (one per window). */
    openBrowser: () => setTabs((s) => T.openTab(s, "browser", "browser")),
    /** The Review tab (one per window). */
    openReview: () => setTabs((s) => T.openTab(s, "review", "review")),
    /** The project map tab (one per window). */
    openMap: () => setTabs((s) => T.openTab(s, "map", "map")),
    activate: (id: string) => setTabs((s) => T.activate(s, id)),
    cycleTab: (dir: 1 | -1) => setTabs((s) => T.cycle(s, dir)),
    closeTab,
    save,
    viewUpdated,
    attachView,
    cursorLine,
    restoreSession,
    restoreEpoch,
    applyReveal,
    // tree
    loadDir,
    toggleDir,
    revealInTree,
    collapseAll,
    createPath,
    renamePath,
    deletePath,
    // git
    refreshStatus,
    setStaged,
    // project
    openProject,
    closeProject,
    onChanged,
    listen,
    stop: () => unlisten?.(),
    api,
  };
}


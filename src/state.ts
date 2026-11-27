// App state: settings (persisted), plus window-derived measurements and UI flags
// (not persisted). Components read signals from here and call the actions.

import { createEffect, createMemo, createSignal, on } from "solid-js";
import { gotoLine } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import { loadLanguage } from "./editor/languages";
import { createEditorState } from "./editor/setup";
import { CommandRegistry } from "./lib/commands";
import { ask, confirmAction } from "./lib/dialog";
import { workspaceApi } from "./lib/ipc";
import { agentApi } from "./lib/agentapi";
import type { AgentSettings } from "./lib/agentcfg";
import { createChat } from "./lib/chat";
import { SLASH } from "./lib/slash";
import { STATUS_REPLAY } from "./lib/replay";
import { basename } from "./lib/paths";
import { sameSession, snapshot, withSession } from "./lib/restore";
import { activeTab } from "./lib/tabs";
import { createTerminals } from "./lib/terminals";
import { createWorkspace } from "./lib/workspace";
import { DEFAULT_BINDINGS, KeybindingRegistry } from "./lib/keybindings";
import {
  effectiveBottom,
  effectiveColumns,
  resetPanel as resetPanelSize,
  resetSizes,
  resizeBottom,
  resizeColumn,
  setOpen,
  toggle,
  type LayoutState,
  type Panel,
} from "./lib/layout";
import {
  pushRecent,
  type BottomTab,
  type DiffLayout,
  type SaveState,
  type Settings,
  type SettingsStore,
  type SidebarView,
  type TerminalSettings,
} from "./lib/settings";
import { ACCENTS, LOOKS, resolveLook, type Accent, type Look } from "./lib/theme";
import { toast } from "./lib/toast";

export type AppState = ReturnType<typeof createAppState>;

export function createAppState(store: SettingsStore) {
  const [settings, setSettings] = createSignal<Settings>(store.current);
  const [saveState, setSaveState] = createSignal<SaveState>("saved");
  store.onState(setSaveState);

  // Window-derived, never persisted.
  const [osLight, setOsLight] = createSignal(false);
  const [avail, setAvail] = createSignal(0);
  const [benchH, setBenchH] = createSignal(0);
  const [maximized, setMaximized] = createSignal(false);

  // Overlays.
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [findOpen, setFindOpen] = createSignal(false);
  /** Which settings section opens next (the chat's "connect a provider" link). */
  const [settingsSection, setSettingsSection] = createSignal<string>("appearance");
  /** The composer popover that is open, if any. */
  const [chatMenu, setChatMenu] = createSignal<null | "model" | "agent" | "plus" | "ctx">(null);
  /** Chat takes the whole window (the expand button in the chat header). */
  const [chatFocus, setChatFocus] = createSignal(false);
  // True once startup has reopened the last project (or found none), so the
  // first terminal starts in the project folder rather than the home folder.
  const [started, setStarted] = createSignal(false);

  const look = createMemo(() => resolveLook(settings().look, osLight()));
  const layout = () => settings().layout;
  const columns = createMemo(() => effectiveColumns(layout(), avail() || 10_000));
  const bottom = createMemo(() => effectiveBottom(layout(), benchH() || 10_000));

  /** Updates settings; `persist: false` while a drag is in progress. */
  function update(patch: Partial<Settings>, persist = true) {
    const next = { ...settings(), ...patch };
    setSettings(next);
    if (persist) store.set(next);
  }
  const setLayout = (l: LayoutState, persist = true) => update({ layout: l }, persist);

  // Workspace: project, tree, git, editor documents.
  const ws = createWorkspace({ api: workspaceApi(), makeState: createEditorState, loadLanguage, onError: toast });
  // The editor view that shows the active file (set by EditorArea).
  let editorView: EditorView | null = null;

  const chat = createChat({
    api: agentApi(),
    agent: () => settings().agent,
    setAgent: (a: AgentSettings) => update({ agent: a }),
    root: () => ws.project()?.root ?? null,
    fileText: async (rel) => {
      const open = ws.docText(rel);
      if (open !== undefined) return open;
      try {
        return (await ws.api.readFile(rel)).text;
      } catch {
        return null;
      }
    },
    toast,
    ui: {
      openModelPicker: () => setChatMenu("model"),
      openApprovals: () => setChatMenu("agent"),
      openProviders: () => {
        setSettingsSection("providers");
        setSettingsOpen(true);
      },
      openHelp: () =>
        chat.note(
          "**Commands**\n" +
            SLASH.map((c) => `- \`${c.name}\` ${c.desc}${c.later ? ` (arrives in ${c.later})` : ""}`).join("\n") +
            "\n\nType **@** to attach a project file. **Enter** sends, **shift enter** adds a line, **esc** stops a run.",
        ),
    },
  });

  const terms = createTerminals({
    scrollback: () => settings().terminal.scrollback,
    fontFamily: () => settings().terminal.fontFamily,
    shell: () => settings().terminal.shell,
    look: () => look(),
    onError: toast,
  });

  /** Asks before dropping unsaved edits. Returns false when the user cancels. */
  async function settleDirty(paths: string[], verb: string): Promise<boolean> {
    if (!paths.length) return true;
    const one = paths.length === 1;
    const id = await ask({
      title: one ? `Save changes to ${basename(paths[0])}?` : `Save changes to ${paths.length} files?`,
      body: `${one ? "It has" : "They have"} unsaved edits. ${verb} without saving loses them.`,
      cancelId: "cancel",
      options: [
        { id: "cancel", label: "cancel" },
        { id: "discard", label: "don't save", danger: true },
        { id: "save", label: one ? "save" : "save all", primary: true },
      ],
    });
    if (id === "cancel") return false;
    if (id === "save") {
      for (const p of paths) if (!(await ws.save(p))) return false;
    }
    return true;
  }

  // Open tabs per project. Saving pauses while a project opens or restores, so
  // the empty tab list of a fresh project never overwrites a saved session.
  let saveTabs = false;
  function saveSession() {
    const root = ws.project()?.root;
    if (!saveTabs || !root) return;
    const snap = snapshot(ws.tabs(), ws.cursorLine);
    if (sameSession(settings().sessions[root], snap)) return;
    update({ sessions: withSession(settings().sessions, root, snap, settings().recentProjects) });
  }
  createEffect(on(ws.tabs, saveSession, { defer: true }));

  async function openProjectPath(path: string): Promise<boolean> {
    if (ws.project() && !(await settleDirty(ws.dirtyPaths(), "Switching projects"))) return false;
    saveSession();
    saveTabs = false;
    try {
      const info = await ws.openProject(path);
      void chat.openProject(info.root);
      update({ recentProjects: pushRecent(settings().recentProjects, info.root) });
      if (!info.watching) toast("Live updates are off for this folder; use refresh in the Explorer");
      const saved = settings().sessions[info.root];
      if (saved) await ws.restoreSession(saved).catch((e) => console.error("novacode: could not restore tabs", e));
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      // No save here: a restore that failed half way must not overwrite the
      // saved session. The next tab change saves as usual.
      saveTabs = true;
    }
  }

  const isWindows = navigator.userAgent.includes("Windows");

  const actions = {
    setLook: (v: Look) => update({ look: v }),
    setAccent: (v: Accent) => update({ accent: v }),
    setSidebarView: (v: SidebarView) => update({ sidebarView: v }),
    setBottomTab: (v: BottomTab) => update({ bottomTab: v }),
    toggle: (p: Panel) => setLayout(toggle(layout(), p)),
    show: (p: Panel, open: boolean) => setLayout(setOpen(layout(), p, open)),
    resizeColumn: (p: "sidebar" | "chat", v: number, persist: boolean) => setLayout(resizeColumn(layout(), p, v, avail()), persist),
    resizeBottom: (v: number, persist: boolean) => setLayout(resizeBottom(layout(), v, benchH()), persist),
    commitLayout: () => store.set(settings()),
    resetPanel: (p: Panel) => {
      setLayout(resetPanelSize(layout(), p));
      toast(p === "chat" ? "Chat width reset" : p === "sidebar" ? "Sidebar width reset" : "Panel height reset");
    },
    resetSizes: () => {
      setLayout(resetSizes(layout()));
      toast("Panel sizes reset");
    },
    openPalette: () => setPaletteOpen(true),
    closePalette: () => setPaletteOpen(false),
    openSettings: (section?: string) => {
      setPaletteOpen(false);
      if (section) setSettingsSection(section);
      setSettingsOpen(true);
    },
    closeSettings: () => setSettingsOpen(false),
    setTerminal: (patch: Partial<TerminalSettings>) => {
      update({ terminal: { ...settings().terminal, ...patch } });
      if (patch.scrollback !== undefined) terms.setScrollback(settings().terminal.scrollback);
      if (patch.fontFamily !== undefined) terms.setFont(settings().terminal.fontFamily);
    },
    setDiffLayout: (v: DiffLayout) => update({ diffLayout: v }),
    openFolder: async () => {
      try {
        const path = await ws.api.pickFolder();
        if (path) await openProjectPath(path);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    },
    openProjectPath,
    forgetRecent: (path: string) => update({ recentProjects: settings().recentProjects.filter((p) => p !== path) }),
    closeProject: async () => {
      if (!(await settleDirty(ws.dirtyPaths(), "Closing the project"))) return;
      saveSession();
      saveTabs = false;
      await chat.openProject(null);
      await ws.closeProject();
    },
    /** Before the window closes: offers to save unsaved files; false cancels the close. */
    mayQuit: async () => {
      if (!(await settleDirty(ws.dirtyPaths(), "Closing NovaCode"))) return false;
      saveSession(); // cursor lines as they are now; the store flushes right after
      await chat.save();
      return true;
    },
    closeTab: async (id: string) => {
      const t = ws.tabs().tabs.find((x) => x.id === id);
      if (t?.kind === "file" && t.dirty && !(await settleDirty([t.path], "Closing"))) return;
      ws.closeTab(id);
    },
    saveActive: async () => {
      const t = activeTab(ws.tabs());
      if (t?.kind === "file" && (await ws.save(t.path))) toast(`Saved ${basename(t.path)}`);
    },
    deletePath: async (path: string, dir: boolean) => {
      const loses = ws.dirtyPaths().some((p) => p === path || p.startsWith(`${path}/`));
      const ok = await confirmAction(
        `Delete ${basename(path)}?`,
        `${dir ? "The folder and everything in it moves" : "The file moves"} to the ${isWindows ? "Recycle Bin" : "trash"}.${loses ? " Unsaved edits in it are lost." : ""}`,
        "move to trash",
        true,
      );
      if (ok && (await ws.deletePath(path))) toast(`Moved ${basename(path)} to the ${isWindows ? "Recycle Bin" : "trash"}`);
    },
    setEditorView: (v: EditorView | null) => {
      editorView = v;
    },
    openFind: () => {
      setPaletteOpen(false);
      setFindOpen(true);
    },
    closeFind: () => setFindOpen(false),
    showTerminal: () => {
      update({ bottomTab: "terminal" });
      setLayout(setOpen(layout(), "bottom", true));
    },
  };

  // Commands and keybindings.
  const commands = new CommandRegistry();
  const keys = new KeybindingRegistry();
  DEFAULT_BINDINGS.forEach(([c, id]) => keys.bind(c, id));
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  commands.register(
    { id: "palette.open", title: "Search commands", run: actions.openPalette },
    { id: "view.toggleSidebar", title: "Toggle left sidebar", keywords: "sessions explorer changes panel hide show", run: () => actions.toggle("sidebar") },
    { id: "view.toggleBottom", title: "Toggle bottom panel", keywords: "terminal agents status hide show", run: () => actions.toggle("bottom") },
    { id: "view.toggleChat", title: "Toggle chat", keywords: "right panel hide show", run: () => actions.toggle("chat") },
    { id: "view.resetSizes", title: "Reset panel sizes", keywords: "layout width height default", run: actions.resetSizes },
    { id: "settings.open", title: "Open settings", keywords: "preferences", run: actions.openSettings },
    ...LOOKS.map((l) => ({
      id: `look.${l}`,
      title: `Look: ${l}`,
      keywords: `theme appearance ${l === "paper" ? "light" : l === "system" ? "os auto" : "dark"}`,
      checked: () => settings().look === l,
      run: () => {
        actions.setLook(l);
        toast(`Look: ${l}`);
      },
    })),
    ...ACCENTS.map((a) => ({
      id: `accent.${a}`,
      title: `Accent: ${a}`,
      keywords: "color colour",
      checked: () => settings().accent === a,
      run: () => {
        actions.setAccent(a);
        toast(`Accent: ${a}`);
      },
    })),
    { id: "project.open", title: "Open folder…", keywords: "project workspace", run: () => void actions.openFolder() },
    { id: "project.close", title: "Close project", keywords: "folder workspace", run: () => void actions.closeProject() },
    { id: "file.save", title: "Save file", scope: "editor", run: () => void actions.saveActive() },
    {
      id: "editor.closeTab",
      title: "Close editor tab",
      scope: "editor",
      run: () => {
        const t = ws.tabs().active;
        if (t) void actions.closeTab(t);
      },
    },
    {
      id: "editor.gotoLine",
      title: "Go to line…",
      keywords: "jump number",
      scope: "editor",
      run: () => {
        const t = activeTab(ws.tabs());
        if (t?.kind === "file" && editorView) {
          editorView.focus();
          gotoLine(editorView);
        } else toast("Open a file first");
      },
    },
    { id: "editor.nextTab", title: "Next editor tab", scope: "editor", run: () => ws.cycleTab(1) },
    { id: "editor.prevTab", title: "Previous editor tab", scope: "editor", run: () => ws.cycleTab(-1) },
    {
      id: "search.findInFiles",
      title: "Find in files",
      keywords: "search grep text regex",
      run: () => (ws.project() ? actions.openFind() : toast("Open a folder first")),
    },
    {
      id: "terminal.new",
      title: "New terminal",
      keywords: "shell console pty powershell bash",
      run: () => {
        actions.showTerminal();
        queueMicrotask(() => terms.create());
      },
    },
    ...(import.meta.env.DEV
      ? [
          {
            id: "dev.replayStatus",
            title: "Developer: replay status states (subagent, browser, setup)",
            keywords: "agent demo animation",
            run: () => chat.replay(STATUS_REPLAY, 1600),
          },
        ]
      : []),
    { id: "git.refresh", title: "Refresh git status", keywords: "changes reload", run: () => void ws.refreshStatus() },
    { id: "explorer.collapse", title: "Collapse folders in Explorer", keywords: "tree", run: ws.collapseAll },
    ...(["sessions", "explorer", "changes"] as const).map((v) => ({
      id: `sidebar.${v}`,
      title: `Show ${cap(v)}`,
      keywords: "sidebar view",
      run: () => {
        actions.setSidebarView(v);
        actions.show("sidebar", true);
      },
    })),
    ...(["terminal", "agents", "status"] as const).map((t) => ({
      id: `bottom.${t}`,
      title: `Show ${cap(t)}`,
      keywords: "bottom panel tab",
      run: () => {
        actions.setBottomTab(t);
        actions.show("bottom", true);
      },
    })),
  );

  return {
    settings,
    saveState,
    look,
    layout,
    columns,
    bottom,
    avail,
    setAvail,
    benchH,
    setBenchH,
    osLight,
    setOsLight,
    maximized,
    setMaximized,
    paletteOpen,
    settingsOpen,
    findOpen,
    settingsSection,
    setSettingsSection,
    chatMenu,
    setChatMenu,
    chatFocus,
    setChatFocus,
    chat,
    started,
    setStarted,
    ws,
    terms,
    actions,
    commands,
    keys,
    store,
  };
}

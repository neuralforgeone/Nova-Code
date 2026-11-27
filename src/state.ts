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
import { agentApi, sessionApi } from "./lib/agentapi";
import type { AgentSettings, MemorySettings } from "./lib/agentcfg";
import type { EnvConfig } from "./lib/envcfg";
import type { Approvals, Effort } from "../sidecar/protocol.ts";
import { createProviders } from "./lib/providers";
import { createSessions } from "./lib/sessions";
import { SECTIONS } from "./lib/setreg";
import { createPower, tauriPowerApi } from "./lib/power";
import { createMultiRun } from "./lib/multirun";
import { createScheduler, type Task } from "./lib/scheduled";
import type { ModelRef } from "./lib/agentcfg";
import { createShip } from "./lib/ship";
import { createBrowser } from "./lib/browser";
import { browserApi } from "./lib/browserapi";
import type { BrowserSettings } from "./lib/browsercfg";
import { dialogState } from "./lib/dialog";
import { createDrafts, shipApi } from "./lib/shipapi";
import type { GitSettings } from "./lib/gitcfg";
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
  const [chatMenu, setChatMenu] = createSignal<null | "model" | "agent" | "plus" | "ctx" | "goal" | "runs">(null);
  /** Chat takes the whole window (the expand button in the chat header). */
  const [chatFocus, setChatFocus] = createSignal(false);
  /** The dashboard overlay. */
  const [dashOpen, setDashOpen] = createSignal(false);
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

  // The open project (repo root). The workspace shows the current session's
  // folder, which is a worktree of it for worktree sessions.
  const [projectRoot, setProjectRoot] = createSignal<string | null>(null);
  const dirKey = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  const sameDir = (a: string, b: string) => dirKey(a) === dirKey(b);

  const aapi = agentApi();
  const setAgent = (a: AgentSettings) => update({ agent: a });
  const providers = createProviders({ api: aapi, agent: () => settings().agent, setAgent, onChanged: () => sessions.restartAll() });

  /** Shows a session's folder in the Explorer, editor and Changes. */
  async function showFolder(folder: string) {
    const cur = ws.project()?.root;
    if (cur && sameDir(cur, folder)) return;
    if (ws.project() && !(await settleDirty(ws.dirtyPaths(), "Switching sessions"))) return;
    saveSession();
    saveTabs = false;
    try {
      await ws.openProject(folder);
      const saved = settings().sessions[folder];
      if (saved) await ws.restoreSession(saved).catch(() => {});
    } finally {
      saveTabs = true;
    }
  }

  const power = createPower({ api: tauriPowerApi, agentApi: aapi, agent: () => settings().agent, setAgent, ask: (title, body, options) => ask({ title, body, cancelId: "no", options }) });
  const sessions = createSessions({
    api: aapi,
    power,
    diffOf: (m) => shipApi().rangeDiff(m.folder, m.baseRef ?? m.base ?? "HEAD", true),
    // Late-bound: the multi-run store is made after the sessions.
    discardRuns: (m) => multi.discardAll(m),
    sapi: sessionApi(),
    providers,
    agent: () => settings().agent,
    setAgent,
    environments: () => settings().environments,
    defaultEnv: () => settings().defaultEnv,
    project: () => projectRoot(),
    showFolder,
    toast,
    ask: (title, body, options) => ask({ title, body, cancelId: "cancel", options }),
    onRemove: (id) => terms.dropGroup(id),
    branchPrefix: () => settings().git.prefix,
    fetchBase: () => ({ enabled: settings().git.fetchBase, remote: settings().git.remote, api: settings().git.api }),
    browserEnabled: () => settings().browser.enabled,
    fileText: async (rel) => {
      const open = ws.docText(rel);
      if (open !== undefined) return open;
      try {
        return (await ws.api.readFile(rel)).text;
      } catch {
        return null;
      }
    },
    ui: {
      startReview: () => {
        actions.setSidebarView("changes");
        void ship.startWalk();
      },
      focusComposer: () => requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus()),
      openModelPicker: () => setChatMenu("model"),
      openApprovals: () => setChatMenu("agent"),
      openProviders: () => {
        setSettingsSection("providers");
        setSettingsOpen(true);
      },
      openHelp: () =>
        chat()?.note(
          "**Commands**\n" +
            SLASH.map((c) => `- \`${c.name}\` ${c.desc}${c.later ? ` (arrives in ${c.later})` : ""}`).join("\n") +
            "\n\nType **@** to attach a project file. **Enter** sends, **shift enter** adds a line, **esc** stops a run.",
        ),
    },
  });

  /** The current session's chat (the chat column shows it). */
  const chat = () => sessions.current();
  const sessionsLoaded = sessions.load();

  /** A model's display name ("Opus 5.5"), for runs and tasks. */
  const modelName = (r: ModelRef | null | undefined) => {
    if (!r) return "default model";
    const p = settings().agent.providers.find((x) => x.id === r.provider);
    return p?.models.find((m) => m.id === r.id)?.name ?? r.id;
  };
  const multi = createMultiRun({
    sessions,
    diff: (m) => shipApi().rangeDiff(m.folder, m.baseRef ?? m.base ?? "HEAD", true),
    runBranchDelete: (r, b) => tauriPowerApi.runBranchDelete(r, b),
    modelName,
    ask: (title, body, options) => ask({ title, body, cancelId: "cancel", options }),
    toast,
    showFolder,
    prefix: () => settings().git.prefix,
  });
  /** Starts a scheduled task as a normal session, tagged "scheduled". */
  async function runTask(t: Task): Promise<string | null> {
    await sessionsLoaded;
    const title = t.name.trim() || (t.prompt.length > 60 ? t.prompt.slice(0, 58) + "…" : t.prompt);
    const m = sessions.create(t.project, t.envId, { title, tag: "scheduled", taskId: t.id, model: t.model ?? undefined, approvals: t.approvals, role: t.role });
    const ok = await sessions.chatFor(m.id).send(t.prompt);
    toast(ok ? "Scheduled task started: " + title : 'The scheduled task "' + title + '" could not start; its session says why');
    return m.id;
  }
  const scheduler = createScheduler({ now: () => Date.now(), load: () => sessionApi().stateLoad("scheduled"), save: (d) => sessionApi().stateSave("scheduled", d), run: runTask, toast });

  const terms = createTerminals({
    scrollback: () => settings().terminal.scrollback,
    fontFamily: () => settings().terminal.fontFamily,
    shell: () => settings().terminal.shell,
    look: () => look(),
    onError: toast,
  });

  const termFolders = new Map<string, string>();
  // Terminals follow the current session: its own tabs, started in its folder
  // with its environment's variables (secrets are added by the Rust core).
  // Review and ship for the session on screen. Drafts come back on their own channel.
  const drafts = createDrafts((cmd) => aapi.send(cmd));
  const ship = createShip({
    api: shipApi(),
    draft: (p, model, kind, input) => drafts.request(p, model, kind, input),
    git: () => settings().git,
    agent: () => settings().agent,
    meta: () => sessions.currentMeta(),
    patchMeta: (id, p) => sessions.patch(id, p),
    chatOf: (id) => sessions.chat(id),
    refreshStatus: () => ws.refreshStatus(),
    toast,
    ask: (title, body, options) => ask({ title, body, cancelId: options[0]?.id ?? "cancel", options }),
    openAt: (p, line, end) => ws.openAt(p, line, end),
    retire: (id, head) => sessions.retire(id, head),
    hidden: () => document.hidden,
  });
  document.addEventListener("visibilitychange", () => ship.onVisible());

  // The built-in browser, shared by the sessions; the agent's calls come in on the agent channel.
  const browser = createBrowser({
    api: browserApi(),
    settings: () => settings().browser,
    setSettings: (b) => update({ browser: b }),
    answer: (sid, id, a) => aapi.send({ sid, c: "browser_result", id, ok: a.ok, text: a.text, page: a.page }),
    inject: (sid, e) => sessions.chatFor(sid).inject(e),
    addExtra: (x) => sessions.chat(sessions.currentId() ?? "")?.addExtra(x),
    currentSid: () => sessions.currentId(),
    titleOf: (sid) => sessions.meta(sid)?.title ?? "another session",
    devFor: async (sid) => {
      const m = sessions.meta(sid);
      if (!m) return null;
      const env = settings().environments.find((e) => e.id === m.envId);
      let command = env?.dev ?? "";
      if (!command) {
        const { envApi } = await import("./lib/agentapi");
        command = (await envApi.detect(m.folder).catch(() => null))?.dev ?? "";
      }
      return { cwd: m.folder, command, vars: env?.vars ?? {}, envId: env?.id, secrets: env?.secrets ?? [] };
    },
    showTab: () => ws.openBrowser(),
    showDevLogs: () => {
      actions.setBottomTab("devserver");
      actions.show("bottom", true);
    },
    toast,
    covered: () => settingsOpen() || paletteOpen() || dashOpen() || !!dialogState.current() || !!chatMenu(),
  });
  createEffect(on(() => [settingsOpen(), paletteOpen(), dashOpen(), dialogState.current(), chatMenu()], () => void browser.sync(), { defer: true }));
  createEffect(on(() => sessions.currentId(), () => void ship.refresh()));

  createEffect(
    on(
      () => {
        const m = sessions.currentMeta();
        return m ? `${m.id}|${m.folder}|${m.envId}` : "";
      },
      () => {
        const m = sessions.currentMeta();
        if (!m) return;
        const e = settings().environments.find((x) => x.id === m.envId);
        // The session moved into its new worktree: its old shells were in the project folder.
        const moved = termFolders.get(m.id) !== undefined && termFolders.get(m.id) !== m.folder;
        termFolders.set(m.id, m.folder);
        if (moved) terms.dropGroup(m.id);
        terms.setGroup(m.id, { cwd: m.folder, vars: e?.vars, envId: e?.id, secrets: e?.secrets });
        if (layout().bottomOpen && settings().bottomTab === "terminal" && !terms.tabs().length) queueMicrotask(() => terms.create());
      },
    ),
  );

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
      await sessionsLoaded;
      const info = await ws.openProject(path);
      setProjectRoot(info.root);
      update({ recentProjects: pushRecent(settings().recentProjects, info.root) });
      if (!info.watching) toast("Live updates are off for this folder; use refresh in the Explorer");
      const saved = settings().sessions[info.root];
      if (saved) await ws.restoreSession(saved).catch((e) => console.error("novacode: could not restore tabs", e));
      saveTabs = true;
      await sessions.openProject(info.root);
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
    setEnvironments: (envs: EnvConfig[]) => update({ environments: envs }),
    setDefaultEnv: (id: string) => update({ defaultEnv: id }),
    setGit: (g: GitSettings) => update({ git: g }),
    setBrowser: (b: BrowserSettings) => update({ browser: b }),
    setMemory: (m: MemorySettings) => {
      update({ agent: { ...settings().agent, memory: m } });
      sessions.restartAll();
    },
    /** Global agent settings; every session's running engine gets them too. */
    setApprovals: (v: Approvals) => {
      update({ agent: { ...settings().agent, approvals: v } });
      for (const m of sessions.list()) sessions.chat(m.id)?.setApprovals(v);
    },
    setEffort: (v: Effort) => {
      update({ agent: { ...settings().agent, effort: v } });
      for (const m of sessions.list()) sessions.chat(m.id)?.setEffort(v);
    },
    setCompactAt: (v: number) => {
      update({ agent: { ...settings().agent, compactAt: v } });
      for (const m of sessions.list()) sessions.chat(m.id)?.setCompactAt(v);
    },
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
      setProjectRoot(null);
      await ws.closeProject();
    },
    /** Before the window closes: offers to save unsaved files; false cancels the close. */
    mayQuit: async () => {
      if (!(await settleDirty(ws.dirtyPaths(), "Closing NovaCode"))) return false;
      saveSession(); // cursor lines as they are now; the store flushes right after
      await Promise.all([sessions.save(), ...sessions.list().map((m) => sessions.chat(m.id)?.save())]);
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
    // Every settings section, so settings search also works from the palette.
    ...SECTIONS.map((x) => ({ id: `settings.${x.id}`, title: `Settings: ${x.title}`, keywords: x.keywords, run: () => actions.openSettings(x.id) })),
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
            run: () => chat()?.replay(STATUS_REPLAY, 1600),
          },
        ]
      : []),
    { id: "browser.open", title: "Open the Browser tab", keywords: "preview web page dev server", run: () => ws.openBrowser() },
    { id: "browser.devserver", title: "Start the dev server", keywords: "browser run serve", run: () => { const id = sessions.currentId(); if (id) void browser.startDev(id, false).then((r) => !r.ok && toast(r.text)); } },
    { id: "walkthrough.start", title: "Walk me through the changes", keywords: "review explain diff", run: () => void ship.startWalk() },
    { id: "walkthrough.next", title: "Walkthrough: next step", keywords: "review", run: () => void (ship.walk() ? ship.next() : undefined) },
    { id: "walkthrough.prev", title: "Walkthrough: previous step", keywords: "review", run: () => void (ship.walk() ? ship.prev() : undefined) },
    { id: "git.commit", title: "Commit staged changes", keywords: "git source control", run: () => void ship.commit() },
    { id: "git.push", title: "Push the session branch", keywords: "git upload", run: () => void ship.push() },
    { id: "session.new", title: "New session", keywords: "chat agent worktree", run: () => void sessions.newSession() },
    { id: "dashboard.open", title: "Open dashboard", keywords: "sessions overview waiting", run: () => setDashOpen(true) },
    { id: "mini.open", title: "Open mini chat", keywords: "pop out window always on top", run: () => void import("./lib/agentapi").then((m) => m.envApi.miniOpen()) },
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
    dashOpen,
    setDashOpen,
    /** Opens the always-on-top mini chat window. */
    openMini: async () => {
      try {
        const { envApi } = await import("./lib/agentapi");
        await envApi.miniOpen();
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    },
    providers,
    sessions,
    power,
    multi,
    scheduler,
    modelName,
    projectRoot,
    /** Starts receiving agent events for every session. */
    listenAgent: () =>
      aapi.attach((e) => {
        if (drafts.onEvent(e)) return;
        if (power.onEvent(e)) return;
        if (e.t === "browser_call") return void browser.handle(e);
        if (e.t === "done") browser.runEnded(e.sid);
        sessions.dispatch(e);
      }),
    browser,
    ship,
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

// App state: settings (persisted), plus window-derived measurements and UI flags
// (not persisted). Components read signals from here and call the actions.

import { createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { finishedElsewhere } from "./lib/elsewhere";
import { gotoLine } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import { loadLanguage } from "./editor/languages";
import { createEditorState, prefsExtension, prefsSlot, setEditorLook } from "./editor/setup";
import { setLang, t as tx } from "./lib/i18n";
import { errText } from "./lib/errtext";
import { HELP_TAIL } from "./lib/notes";
import { applyMotion } from "./lib/motion";
import type { Prefs } from "./lib/prefs";
import { CommandRegistry } from "./lib/commands";
import { ask, confirmAction } from "./lib/dialog";
import { workspaceApi } from "./lib/ipc";
import { agentApi, sessionApi } from "./lib/agentapi";
import { providerRef, resolveModel, type AgentSettings, type MemorySettings, type ModelRef, type SubagentModel } from "./lib/agentcfg";
import type { EnvConfig } from "./lib/envcfg";
import type { Approvals, Effort, MapData } from "../sidecar/protocol.ts";
import { createProviders } from "./lib/providers";
import { createSessions, metaLine, titleText } from "./lib/sessions";
import { SECTIONS } from "./lib/setreg";
import { createPower, tauriPowerApi } from "./lib/power";
import { bindInit } from "./lib/instructions";
import { createMultiRun, needsYou } from "./lib/multirun";
import { createScheduler, type Task } from "./lib/scheduled";
import { createCrash } from "./lib/crash";
import { createUsage } from "./lib/usage";
import { createUpdates, tauriUpdateApi } from "./lib/updates";
import { createNotify, onNotifyOpen, snapState, systemNotify } from "./lib/notify";
import { isMac } from "./lib/os";
import { createTray } from "./lib/tray";
import { createShip } from "./lib/ship";
import { createBrowser } from "./lib/browser";
import { browserApi, leavePage } from "./lib/browserapi";
import type { BrowserSettings } from "./lib/browsercfg";
import { dialogState } from "./lib/dialog";
import { layerOpen } from "./lib/layers";
import { createDrafts, shipApi } from "./lib/shipapi";
import type { GitSettings } from "./lib/gitcfg";
import { SLASH } from "./lib/slash";
import { appSlash, type SlashAppDeps } from "./lib/slashapp";
import { saveMarkdownFile } from "./lib/snapapi";
import { osLine } from "./lib/crash";
import { STATUS_REPLAY } from "./lib/replay";
import { basename } from "./lib/paths";
import { pathApi, pathError } from "./lib/pathmenu";
import { sameSession, snapshot, withSession } from "./lib/restore";
import { activeTab } from "./lib/tabs";
import { createTerminals } from "./lib/terminals";
import { createWorkspace, type Clash } from "./lib/workspace";
import { createMapApi } from "./lib/mapapi";
import { KeybindingRegistry, effectiveBindings } from "./lib/keybindings";
import {
  effectiveBottom,
  effectiveColumns,
  moveCol as moveColumn,
  resetLayout,
  resetPanel as resetPanelSize,
  resetSizes,
  resizeBottom,
  resizeColumn,
  setOpen,
  toggle,
  type Col,
  type LayoutState,
  type Panel,
} from "./lib/layout";
import { carryProject, fingerprintOf } from "./lib/projectmove";
import { missingPaths } from "./lib/recent";
import { mayOpen, repoPrograms } from "./lib/repogate";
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
import { providerModel } from "./lib/labels";

export type AppState = ReturnType<typeof createAppState>;

export function createAppState(store: SettingsStore) {
  const [settings, setSettings] = createSignal<Settings>(store.current);
  const [saveState, setSaveState] = createSignal<SaveState>(store.notice?.kind === "unreadable" ? "error" : "saved");
  store.onState(setSaveState);
  // A repaired or unreadable settings file is said out loud once the window is up.
  if (store.notice) {
    const n = store.notice;
    const text =
      n.kind === "unreadable"
        ? tx("NovaCode could not read its settings ({why}). Changes are not saved until it can: close other programs that may hold the file, then restart NovaCode.", { why: n.why })
        : n.kind === "restored"
          ? n.kept
            ? tx("Settings were damaged, so NovaCode restored the last good copy. The damaged file was kept as {file}.", { file: n.kept })
            : tx("The settings file was missing, so NovaCode restored the last good copy.")
          : tx("Settings were damaged and there was no good copy, so NovaCode started with defaults. The damaged file was kept as {file}.", { file: n.kept ?? "" });
    setTimeout(() => toast(text, undefined, 15_000), 1500);
  }

  // Window-derived, never persisted.
  const [osLight, setOsLight] = createSignal(false);
  const [avail, setAvail] = createSignal(0);
  const [benchH, setBenchH] = createSignal(0);
  const [maximized, setMaximized] = createSignal(false);

  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [findOpen, setFindOpen] = createSignal(false);
  /** A panel handle is being dragged or the window resized: the native browser waits it out hidden. */
  const [resizing, setResizing] = createSignal(false);
  /** A column is being moved. */
  const [moving, setMoving] = createSignal(false);
  /** The chat was resized while no editor tab was open: it keeps that size until a tab opens. */
  const [chatPinned, setChatPinned] = createSignal(false);
  const setChatDrag = (on: boolean) => on && setChatPinned(true);
  /** Which settings section opens next (the chat's "connect a provider" link). */
  const [settingsSection, setSettingsSection] = createSignal<string>("appearance");
  /** The composer popover that is open, if any. */
  const [chatMenu, setChatMenu] = createSignal<null | "model" | "agent" | "plus" | "ctx" | "goal" | "runs" | "send">(null);
  /** Chat takes the whole window (the expand button in the chat header). */
  const [chatFocus, setChatFocus] = createSignal(false);
  const [dashOpen, setDashOpen] = createSignal(false);
  /** Settings › General › Show the welcome steps. */
  const [onboardingOpen, setOnboardingOpen] = createSignal(false);
  /** Project menu › Clone from GitHub. */
  const [cloneOpen, setCloneOpen] = createSignal(false);
  // True once startup has reopened the last project (or found none), so the
  // first terminal starts in the project folder rather than the home folder.
  const [started, setStarted] = createSignal(false);

  const look = createMemo(() => resolveLook(settings().look, osLight()));
  const layout = () => settings().layout;
  const bottom = createMemo(() => effectiveBottom(layout(), benchH() || 10_000));

  /** Updates settings; `persist: false` while a drag is in progress. */
  function update(patch: Partial<Settings>, persist = true) {
    const next = { ...settings(), ...patch };
    setSettings(next);
    if (persist) store.set(next);
  }
  const setLayout = (l: LayoutState, persist = true) => update({ layout: l }, persist);

  // Workspace: project, tree, git, editor documents.
  const ws = createWorkspace({ api: workspaceApi(), makeState: createEditorState, loadLanguage, onError: (m) => toast(errText(m)), onClash: (path) => askClash(path) });
  // With no editor tab open the chat widens into the editor's room.
  const noTabs = createMemo(() => ws.tabs().tabs.length === 0);
  createEffect(() => !noTabs() && setChatPinned(false));
  const columns = createMemo(() => effectiveColumns(layout(), avail() || 10_000, { idle: noTabs() && !chatPinned() }));
  // The editor view that shows the active file (set by EditorArea).
  let editorView: EditorView | null = null;

  // The open project (repo root). The workspace shows the current session's
  // folder, which is a worktree of it for worktree sessions.
  const [projectRoot, setProjectRoot] = createSignal<string | null>(null);
  const dirKey = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  const sameDir = (a: string, b: string) => dirKey(a) === dirKey(b);

  const aapi = agentApi();
  const setAgent = (a: AgentSettings) => update({ agent: a });
  const providers = createProviders({ api: aapi, agent: () => settings().agent, setAgent, onChanged: () => sessions.restartAll(), toast });
  // The map's data, and the file to show next.
  const mapApi = createMapApi((c) => aapi.send(c));
  const [mapFile, setMapFile] = createSignal<string | null>(null);
  /** Newest map of the last few folders. */
  const [maps, setMaps] = createSignal<ReadonlyMap<string, MapData>>(new Map());
  const loadMap = async (project: string, root: string) => {
    const d = await mapApi.load(project, root);
    setMaps((m) => new Map([...[...m].filter(([r]) => r !== root).slice(-3), [root, d]]));
    return d;
  };
  /** Opens the Map tab, at `path` when given. */
  const openMap = (path?: string) => {
    // The expanded chat covers the editor.
    setChatFocus(false);
    setMapFile(path ?? null);
    ws.openMap();
  };

  /** Shows a session's folder in the Explorer, editor and Changes. */
  async function showFolder(folder: string) {
    const cur = ws.project()?.root;
    if (cur && sameDir(cur, folder)) return;
    if (ws.project() && !(await settleDirty(ws.dirtyPaths(), "Switching sessions"))) return;
    saveSession();
    saveTabs = false;
    // Keep the Map tab open.
    const map = ws.tabs().tabs.some((x) => x.kind === "map");
    const inFront = activeTab(ws.tabs())?.kind === "map";
    try {
      await ws.openProject(folder);
      const saved = settings().sessions[folder];
      if (saved) await ws.restoreSession(saved).catch(() => {});
      const front = ws.tabs().active;
      if (map) ws.openMap();
      if (map && !inFront && front) ws.activate(front);
    } finally {
      saveTabs = true;
    }
  }

  const power = createPower({ api: tauriPowerApi, agentApi: aapi, agent: () => settings().agent, setAgent, ask: (title, body, options) => ask({ title, body, cancelId: "no", options }), toast });
  const sessions = createSessions({
    api: aapi,
    power,
    diffOf: (m) => shipApi().rangeDiff(m.folder, m.baseRef ?? m.base ?? "HEAD", true),
    mapPick: mapApi.pick,
    // Late-bound: the multi-run store is made after the sessions.
    discardRuns: (m) => multi.discardAll(m),
    // Late-bound too: the drafts channel is made after the sessions.
    nameSession: (id, thread) => {
      const cur = resolveModel(sessions.effectiveAgent(id));
      return cur ? drafts.request(providerRef(cur.provider), cur.model.id, "title", { diff: "", thread }) : Promise.reject(new Error("no model"));
    },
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
    // Its dev server too: it would keep its port, and on Windows keep the worktree from being removed.
    onRemove: async (id) => {
      terms.dropGroup(id);
      await browser.stopDev(id);
    },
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
        // Stored in English, shown in the UI language (lib/notes.ts threadNote).
        chat()?.note(`**Commands**\n` + SLASH.map((c) => `- \`${c.name}\` ${c.desc}`).join("\n") + "\n\n" + HELP_TAIL),
      // Late-bound: the app-level commands need the browser, panels and settings made below.
      slash: (name, arg, sid) => appSlash(slashDeps, name, arg, sid),
    },
  });

  /** The current session's chat (the chat column shows it). */
  const chat = () => sessions.current();
  const sessionsLoaded = sessions.load();

  // /init: drafts AGENTS.md from the open folder; the card in the thread writes it.
  bindInit({
    chat,
    project: () => projectRoot(),
    folder: () => ws.project()?.root ?? null,
    listDir: (rel) => ws.api.listDir(rel),
    readFile: async (rel) => {
      const open = ws.docText(rel);
      if (open !== undefined) return open;
      try {
        return (await ws.api.readFile(rel)).text;
      } catch {
        return null;
      }
    },
    writeFile: (rel, text) => ws.api.writeFile(rel, text, "\n", false),
    toast,
    trustWritten: async (project, text) => {
      const f = await power.loadInstructions(project);
      if (f && f.files.length === 1 && f.files[0].name === "AGENTS.md" && f.files[0].text === text) power.trustInstructions(project, true, f);
    },
  });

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
    const ok = await sessions.chatFor(m.id).send(t.prompt, { later: true });
    toast(ok ? tx("Scheduled task started: {title}", { title }) : tx('The scheduled task "{title}" could not start; its session says why', { title }));
    return m.id;
  }
  const scheduler = createScheduler({ now: () => Date.now(), load: () => sessionApi().stateLoad("scheduled"), save: (d) => sessionApi().stateSave("scheduled", d), run: runTask, toast });

  // Settings › Usage: output tokens per model, from finished runs.
  const usage = createUsage({ load: () => sessionApi().stateLoad("usage"), save: (d) => sessionApi().stateSave("usage", d) });
  void usage.load();
  // Settings › About: updates (no endpoint or key ships).
  const updates = createUpdates({
    api: tauriUpdateApi,
    endpoint: () => settings().prefs.updates.endpoint,
    channel: () => settings().prefs.updates.channel,
    ask: async (title, body) => (await ask({ title, body, cancelId: "no", options: [{ id: "no", label: tx("not now"), primary: true }, { id: "yes", label: tx("restart") }] })) === "yes",
    mayQuit: () => actions.mayQuit(),
    flush: () => store.flush(),
  });
  // Settings › Privacy: opt-in crash reports, previewed before sending.
  const crash = createCrash({
    enabled: () => settings().prefs.crash.enabled,
    endpoint: () => settings().prefs.crash.endpoint,
    version: () => updates.version() || "dev",
    home: () => [homeDir],
    roots: () => [projectRoot() ?? "", ...sessions.list().flatMap((m) => [m.project, m.folder])],
    send: async (endpoint, body) => {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("crash_send", { endpoint, body });
    },
  });
  let homeDir = "";
  void import("@tauri-apps/api/path").then((p) => p.homeDir()).then((h) => (homeDir = h), () => {});
  if (typeof window !== "undefined" && !location.hash.includes("mini")) {
    crash.install();
    // Rust-core panics: the core writes a local report only while this is on; a waiting
    // one (from this run or the last) joins the others for the user's decision.
    createEffect(
      on(
        () => settings().prefs.crash.enabled,
        async (on) => {
          const { invoke } = await import("@tauri-apps/api/core").catch(() => ({ invoke: null }));
          if (!invoke) return;
          await invoke("crash_optin", { enabled: on }).catch(() => {});
          if (on) await crash.takeCore(() => invoke("crash_take_pending"));
        },
      ),
    );
    // Check for updates a little after start, when an endpoint is set.
    setTimeout(() => {
      const u = settings().prefs.updates;
      if (u.checkOnStart && u.endpoint) void updates.check();
    }, 15_000);
  }
  // Settings › Notifications: a session needs you, finished or failed while NovaCode is in the background.
  const running = (id: string) => !!sessions.chat(id)?.thread().running;
  const waitingOn = createMemo(() => needsYou(sessions.list(), sessions.state, running));
  // A session in another project finished or failed: the project is marked until it is opened.
  const [unseen, setUnseen] = createSignal<ReadonlyMap<string, "done" | "failed">>(new Map());
  const lastStates = new Map<string, string>();
  const unmark = (p: string) => setUnseen((u) => new Map([...u].filter(([x]) => x !== p)));
  /** Called with the session states of each pass of the notifications below. */
  const markElsewhere = (now: { id: string; project: string; state: string; run: boolean }[]) => {
    // Only projects with a row in the projects menu, where the mark shows and is opened from.
    const recent = new Set(untrack(() => settings().recentProjects));
    const done = untrack(() => finishedElsewhere(lastStates, now, projectRoot())).filter((s) => recent.has(s.project));
    if (!done.length) return;
    // A failure stays a failure until the project is opened.
    setUnseen((u) => new Map([...u, ...done.map((s) => [s.project, u.get(s.project) === "failed" ? "failed" : (s.state as "done" | "failed")] as const)]));
    // One toast for the pass: a second would replace the first, and its "open" with it.
    if (done.length > 1) return toast(tx("{n} sessions in other projects finished", { n: done.length }), { label: tx("Dashboard"), run: () => setDashOpen(true) });
    const s = done[0];
    toast(tx(s.state === "done" ? "“{title}” finished in {project}" : "“{title}” failed in {project}", { title: titleText(sessions.meta(s.id)?.title ?? ""), project: basename(s.project) }), {
      label: tx("open"),
      run: () => void actions.openProjectPath(s.project).then((ok) => void (ok && sessions.open(s.id))),
    });
  };
  createEffect(() => {
    const p = projectRoot();
    if (p && untrack(unseen).has(p)) unmark(p);
  });
  // A project taken off the recent list has no row to show its mark on.
  createEffect(() => {
    const recent = new Set(settings().recentProjects);
    for (const p of untrack(unseen).keys()) if (!recent.has(p)) unmark(p);
  });
  const notify = createNotify({
    prefs: () => settings().prefs.notify,
    show: (kind, id) => {
      const m = sessions.meta(id);
      if (!m) return Promise.resolve(false);
      const parent = m.runOf ? sessions.meta(m.runOf) : undefined;
      const title = parent ? `${titleText(parent.title)} · ${m.title}` : titleText(m.title);
      const body = kind === "needs" ? metaLine(m, sessions.chat(id), Date.now(), (r) => ({ chat: sessions.chat(r), meta: sessions.meta(r) })) : kind === "finished" ? tx("Finished") : tx("Failed");
      return systemNotify(id, title, body);
    },
  });
  createEffect(() => {
    const need = new Set(waitingOn().map((m) => m.id));
    const list = sessions.list().map((m) => ({ m, state: sessions.state(m) }));
    notify.update(list.map(({ m, state }) => ({ id: m.id, run: !!m.runOf, state: snapState(state, need.has(m.id)) })));
    markElsewhere(list.map(({ m, state }) => ({ id: m.id, project: m.project, state, run: !!m.runOf })));
  });
  const tray = createTray({
    on: () => settings().prefs.closeToTray,
    dirty: () => ws.dirtyPaths().length > 0,
    mayQuit: () => actions.mayQuit(),
    flush: () => store.flush(),
    hint: () => {
      if (settings().prefs.trayHintShown) return;
      void systemNotify("", "NovaCode", isMac() ? tx("NovaCode is still running in the menu bar. Right-click the icon to quit.") : tx("NovaCode is still running in the tray. Right-click the icon to quit.")).then((shown) => shown && actions.setPrefs({ trayHintShown: true }));
    },
  });
  if (typeof window !== "undefined" && !location.hash.includes("mini")) {
    createEffect(on([() => settings().prefs.closeToTray, () => settings().prefs.language], ([v]) => void tray.sync(v)));
    void tray.listen();
    // A clicked notification: Rust already brought the window back.
    void onNotifyOpen((id) => id && void sessions.open(id));
  }

  const terms = createTerminals({
    scrollback: () => settings().terminal.scrollback,
    fontFamily: () => settings().terminal.fontFamily,
    shell: () => settings().terminal.shell,
    look: () => look(),
    onError: toast,
  });

  const termFolders = new Map<string, string>();
  // Review and ship for the session on screen. Drafts come back on their own channel.
  const drafts = createDrafts((cmd) => aapi.send(cmd));
  const ship = createShip({
    api: shipApi(),
    draft: (p, model, kind, input) => drafts.request(p, model, kind, input),
    git: () => settings().git,
    agent: (id) => (id ? sessions.effectiveAgent(id) : settings().agent),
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

  /** Things that would be covered by the page. */
  const covered = createMemo(() => settingsOpen() || paletteOpen() || dashOpen() || !!dialogState.current() || !!chatMenu() || layerOpen() || resizing() || moving());
  /** Shows the Browser tab. */
  const openBrowser = () => {
    setChatFocus(false);
    ws.openBrowser();
  };
  // The built-in browser, shared by the sessions; the agent's calls come in on the agent channel.
  const browser = createBrowser({
    api: browserApi(),
    settings: () => settings().browser,
    setSettings: (b) => update({ browser: b }),
    answer: (sid, id, a) => aapi.send({ sid, c: "browser_result", id, ok: a.ok, text: a.text, page: a.page, image: a.image }),
    inject: (sid, e) => sessions.chatFor(sid).inject(e),
    addExtra: (x) => sessions.chat(sessions.currentId() ?? "")?.addExtra(x),
    currentSid: () => sessions.currentId(),
    approvals: (sid) => sessions.effectiveAgent(sid).approvals,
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
      return { cwd: m.folder, command, vars: env?.vars ?? {}, envId: env?.id, secrets: env?.secrets ?? [], project: m.project };
    },
    project: () => projectRoot(),
    projectOf: (sid) => sessions.meta(sid)?.project ?? null,
    folderOf: (sid) => sessions.meta(sid)?.folder ?? null,
    // The agent must not close the user's expanded chat.
    showTab: (agent) => (agent ? ws.openBrowser() : openBrowser()),
    showDevLogs: () => {
      actions.setBottomTab("devserver");
      actions.show("bottom", true);
    },
    toast,
    covered: () => covered(),
    keys: () => keys.list().map(([combo]) => combo),
    onKey: (e) => {
      const id = keys.match(e, isMac());
      if (!id) return;
      void leavePage().catch(() => {});
      commands.run(id);
    },
    reveal: (path) => void pathApi.reveal(path).catch((e) => toast(pathError(e))),
  });
  createEffect(on([covered, projectRoot], () => void browser.sync(), { defer: true }));
  createEffect(on(() => sessions.currentId(), () => void ship.refresh()));
  // Preferences take effect at once: language, motion, density, editor.
  createEffect(() => {
    const p = settings().prefs;
    setLang(p.language);
    applyMotion(p.motion);
    document.documentElement.dataset.density = p.density;
  });
  createEffect(() => {
    const e = settings().prefs.editor;
    setEditorLook(e);
    editorView?.dispatch({ effects: prefsSlot.reconfigure(prefsExtension(e)) });
  });

  // Terminals follow the current session: its own tabs, started in its folder
  // with its environment's variables (secrets are added by the Rust core).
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

  /** Saving over a file that changed on disk in the same lines. */
  async function askClash(path: string): Promise<Clash> {
    const id = await ask({
      title: tx("{file} changed while you were editing it", { file: basename(path) }),
      body: tx("The agent or another program changed the same lines on disk. Saving your text removes that change."),
      cancelId: "cancel",
      options: [
        { id: "cancel", label: tx("cancel"), primary: true },
        { id: "disk", label: tx("use the text on disk") },
        { id: "mine", label: tx("save my text"), danger: true },
      ],
    });
    return id === "mine" || id === "disk" ? id : "cancel";
  }

  /** Asks before dropping unsaved edits. Returns false when the user cancels. */
  async function settleDirty(paths: string[], verb: string): Promise<boolean> {
    if (!paths.length) return true;
    const one = paths.length === 1;
    const id = await ask({
      title: one ? tx("Save changes to {file}?", { file: basename(paths[0]) }) : tx("Save changes to {n} files?", { n: paths.length }),
      body: tx(one ? "It has unsaved edits. {verb} without saving loses them." : "They have unsaved edits. {verb} without saving loses them.", { verb: tx(verb) }),
      cancelId: "cancel",
      options: [
        { id: "cancel", label: tx("cancel") },
        { id: "discard", label: tx("don't save"), danger: true },
        { id: "save", label: one ? tx("save") : tx("save all"), primary: true },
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

  const gate = {
    known: () => [...settings().recentProjects, ...settings().trustedRepos],
    programs: repoPrograms,
    ask: async (title: string, body: string) => (await ask({ title, body, cancelId: "cancel", options: [{ id: "cancel", label: tx("cancel"), primary: true }, { id: "open", label: tx("open it"), danger: true }] })) === "open",
    trust: (path: string) => update({ trustedRepos: [...settings().trustedRepos, path] }),
  };

  /** `mine`: NovaCode made the folder just now, as a clone. */
  async function openProjectPath(path: string, mine = false): Promise<boolean> {
    if (!(await mayOpen(gate, path, mine))) return false;
    if (ws.project() && !(await settleDirty(ws.dirtyPaths(), "Switching projects"))) return false;
    saveSession();
    saveTabs = false;
    try {
      await sessionsLoaded;
      const info = await ws.openProject(path);
      setProjectRoot(info.root);
      const recents = pushRecent(settings().recentProjects, info.root);
      const print = await fingerprintOf(info.root);
      const gone = await missingPaths(recents);
      const moved = carryProject(settings().agent, settings().projectPrints, info.root, print, gone);
      update({ recentProjects: recents, agent: moved.agent, projectPrints: moved.prints });
      if (!info.watching) toast(tx("Live updates are off for this folder; use refresh in the Explorer"));
      if (info.gitError) toast(tx("Git cannot read this folder, so worktree sessions, snapshots and rewind are off: {why}", { why: info.gitError }));
      const saved = settings().sessions[info.root];
      if (saved) await ws.restoreSession(saved).catch((e) => console.error("novacode: could not restore tabs", e));
      saveTabs = true;
      await sessions.openProject(info.root);
      // AGENTS.md / NOVA.md: asked about on open (the first message asks too, if this was skipped).
      // Onboarding asks on its own Trust step instead.
      if (!onboardingOpen() && settings().prefs.onboarded) void power.askOnOpen(info.root);
      return true;
    } catch (e) {
      toast(errText(e));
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
    /** Settings › General and the other preference pages. */
    setPrefs: (p: Partial<Prefs>) => update({ prefs: { ...settings().prefs, ...p } }),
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
      toast(tx(p === "chat" ? "Chat width reset" : p === "sidebar" ? "Sidebar width reset" : "Panel height reset"));
    },
    resetSizes: () => {
      setLayout(resetSizes(layout()));
      toast(tx("Panel sizes reset"));
    },
    /** A column's grip: moves it to position `to` (0 is leftmost). */
    /** `persist: false` while a column is being dragged; the drop saves. */
    moveCol: (col: Col, to: number, persist = true) => {
      const order = moveColumn(layout().order, col, to);
      if (order) setLayout({ ...layout(), order }, persist);
      else if (persist) setLayout(layout());
    },
    resetLayout: () => {
      setLayout(resetLayout());
      toast(tx("Layout reset"));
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
    setSpendCap: (v: number) => {
      update({ agent: { ...settings().agent, spendCap: v } });
      for (const m of sessions.list()) sessions.chat(m.id)?.setSpendCap(v);
    },
    setSubagentModel: (v: SubagentModel | null) => {
      update({ agent: { ...settings().agent, subagentModel: v } });
      for (const m of sessions.list()) sessions.chat(m.id)?.setSubagentModel(v);
    },
    openFolder: async () => {
      try {
        const path = await ws.api.pickFolder();
        if (path) await openProjectPath(path);
      } catch (e) {
        toast(errText(e));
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
      if (t?.kind === "browser") void browser.tabClosed();
    },
    saveActive: async () => {
      const t = activeTab(ws.tabs());
      if (t?.kind === "file" && (await ws.save(t.path))) toast(tx("Saved {file}", { file: basename(t.path) }));
    },
    deletePath: async (path: string, dir: boolean) => {
      const loses = ws.dirtyPaths().some((p) => p === path || p.startsWith(`${path}/`));
      const ok = await confirmAction(
        tx("Delete {file}?", { file: basename(path) }),
        tx(dir ? (isWindows ? "The folder and everything in it moves to the Recycle Bin." : "The folder and everything in it moves to the trash.") : isWindows ? "The file moves to the Recycle Bin." : "The file moves to the trash.") + (loses ? " " + tx("Unsaved edits in it are lost.") : ""),
        tx("move to trash"),
        true,
      );
      if (ok && (await ws.deletePath(path))) toast(tx(isWindows ? "Moved {file} to the Recycle Bin" : "Moved {file} to the trash", { file: basename(path) }));
    },
    setEditorView: (v: EditorView | null) => {
      editorView = v;
      v?.dispatch({ effects: prefsSlot.reconfigure(prefsExtension(settings().prefs.editor)) });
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

  // Slash commands that act on the app (lib/slashapp.ts).
  const slashDeps: SlashAppDeps = {
    openSettings: (s) => actions.openSettings(s),
    showBottom: (tab) => {
      actions.setBottomTab(tab);
      actions.show("bottom", true);
    },
    showSessions: () => {
      actions.setSidebarView("sessions");
      actions.show("sidebar", true);
    },
    rename: (sid, name) => sessions.rename(sid, name),
    askRename: (sid) => sessions.askRename(sid),
    exportMarkdown: (sid) => sessions.exportMarkdown(sid),
    browse: async (url) => {
      if (url) await browser.go(url).catch((e) => toast(errText(e)));
      else openBrowser();
    },
    saveMarkdown: (name, text, folder) => saveMarkdownFile(name, text, folder),
    folderOf: (sid) => sessions.meta(sid)?.folder ?? null,
    openFile: async (path) => {
      const root = ws.project()?.root;
      if (!root || !dirKey(path).startsWith(dirKey(root) + "/")) return false;
      return ws.openAt(path.replace(/\\/g, "/").slice(root.replace(/[\\/]+$/, "").length + 1), 1);
    },
    bugFacts: (sid) => {
      const m = sessions.meta(sid);
      const c = sessions.chat(sid);
      const cur = c?.current();
      const items = c?.thread().items ?? [];
      return {
        version: updates.version() || "dev",
        os: osLine(navigator.userAgent),
        provider: cur ? `${cur.provider.kind} · ${cur.model.name}` : "none",
        env: m ? `${m.envType}${m.worktree ? " (worktree)" : ""}` : "none",
        last: m?.last ?? "none",
        messages: items.filter((i) => i.k === "user").length,
        errors: [...items.flatMap((i) => (i.k === "error" ? [`${i.kind}: ${i.message}`] : [])), ...crash.pending().map((r) => `${r.kind}: ${r.message}`)],
        home: [homeDir],
        roots: [projectRoot() ?? "", ...sessions.list().flatMap((x) => [x.project, x.folder])],
      };
    },
    toast,
  };

  const commands = new CommandRegistry();
  // The defaults with Settings › Keyboard shortcuts on top, applied at once;
  // hints next to commands (title bar, palette) redraw through `keysVer`.
  const [keysVer, setKeysVer] = createSignal(0);
  const keys = new KeybindingRegistry({ track: () => void keysVer(), changed: () => setKeysVer((v) => v + 1) });
  const keyOver = createMemo(() => settings().prefs.keys ?? {});
  createEffect(on(keyOver, (o) => keys.load(effectiveBindings(o)), { defer: true }));
  keys.load(effectiveBindings(keyOver()));
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  commands.register(
    { id: "palette.open", title: "Search commands", run: actions.openPalette },
    { id: "view.toggleSidebar", title: "Toggle left sidebar", keywords: "sessions explorer changes panel hide show", run: () => actions.toggle("sidebar") },
    { id: "view.toggleBottom", title: "Toggle bottom panel", keywords: "terminal agents status hide show", run: () => actions.toggle("bottom") },
    { id: "view.toggleChat", title: "Toggle chat", keywords: "right panel hide show", run: () => actions.toggle("chat") },
    { id: "view.resetSizes", title: "Reset panel sizes", keywords: "layout width height default", run: actions.resetSizes },
    { id: "view.resetLayout", title: "Reset layout", keywords: "panes order move grip default sidebar editor chat", run: actions.resetLayout },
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
        toast(tx("Look: {look}", { look: tx(l) }));
      },
    })),
    ...ACCENTS.map((a) => ({
      id: `accent.${a}`,
      title: `Accent: ${a}`,
      keywords: "color colour",
      checked: () => settings().accent === a,
      run: () => {
        actions.setAccent(a);
        toast(tx("Accent: {accent}", { accent: tx(a) }));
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
        } else toast(tx("Open a file first"));
      },
    },
    { id: "editor.nextTab", title: "Next editor tab", scope: "editor", run: () => ws.cycleTab(1) },
    { id: "editor.prevTab", title: "Previous editor tab", scope: "editor", run: () => ws.cycleTab(-1) },
    {
      id: "search.findInFiles",
      title: "Find in files",
      keywords: "search grep text regex",
      run: () => (ws.project() ? actions.openFind() : toast(tx("Open a folder first"))),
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
    { id: "browser.open", title: "Open the Browser tab", keywords: "preview web page dev server", run: openBrowser },
    { id: "map.open", title: "Open the project map", keywords: "graph files links notes", run: () => (ws.project() ? openMap() : toast(tx("Open a folder first"))) },
    { id: "browser.devserver", title: "Start the dev server", keywords: "browser run serve", run: () => { const id = sessions.currentId(); if (id) void browser.startDevFromUser(id); else toast(tx("Open a session first")); } },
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
    setResizing,
    moving,
    setMoving,
    setChatDrag,
    /** Projects with a session that finished or failed since they were last open. */
    unseen,
    settingsSection,
    setSettingsSection,
    chatMenu,
    setChatMenu,
    chatFocus,
    setChatFocus,
    chat,
    dashOpen,
    setDashOpen,
    onboardingOpen,
    setOnboardingOpen,
    cloneOpen,
    setCloneOpen,
    /** Opens the always-on-top mini chat window. */
    openMini: async () => {
      try {
        const { envApi } = await import("./lib/agentapi");
        await envApi.miniOpen();
      } catch (e) {
        toast(errText(e));
      }
    },
    providers,
    /** The app-wide agent settings (onboarding sets the default approvals). */
    setAgent,
    sessions,
    power,
    /** The project map: data and the file to show. */
    map: { load: loadMap, latest: (root: string) => maps().get(root), open: openMap, focus: mapFile, seen: () => setMapFile(null) },
    multi,
    scheduler,
    usage,
    updates,
    crash,
    notify,
    tray,
    /** Sessions waiting on the user (the footer count and "needs you" notifications). */
    waitingOn,
    modelName,
    projectRoot,
    /** Starts receiving agent events for every session. */
    listenAgent: () =>
      aapi.attach((e) => {
        if (drafts.onEvent(e)) return;
        if (power.onEvent(e)) return;
        if (mapApi.onEvent(e)) return;
        if (e.t === "browser_call") return void browser.handle(e);
        if (e.t === "done") browser.runEnded(e.sid);
        if (e.t === "cost") {
          const cur = sessions.chat(e.sid)?.current();
          const m = sessions.meta(e.sid);
          if (cur && m) usage.addCost(providerModel(cur.provider.name, cur.model.name), m.project, e.usd);
        }
        sessions.dispatch(e);
        if (e.t === "done") {
          const c = sessions.chat(e.sid);
          const cur = c?.current();
          if (c && cur) usage.add(providerModel(cur.provider.name, cur.model.name), c.thread().usage?.output ?? 0);
        }
        // The agent process died with an error while runs were going: a crash-report candidate.
        if (e.sid === "*" && e.t === "error") crash.capture("agent-exit", e.message);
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

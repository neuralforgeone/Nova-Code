import { Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { BottomPanel, Editor } from "./components/Bench";
import { Chat } from "./components/Chat";
import { Dashboard } from "./components/Dashboard";
import { Dialog } from "./components/Dialog";
import { FindInFiles } from "./components/FindInFiles";
import { languageName } from "./editor/languages";
import { Palette } from "./components/Palette";
import { Resizer } from "./components/Resizer";
import { SettingsPanel } from "./components/SettingsPanel";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { LIMITS } from "./lib/layout";
import { inTauri, isMac, windowControls } from "./lib/platform";
import { applyTheme, watchOsScheme } from "./lib/theme";
import { toastState } from "./lib/toast";
import type { AppState } from "./state";

export function App(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const l = () => app.layout();

  // Slides run only on a toggle: not on first paint, not while dragging a
  // handle, not while the window itself is resizing.
  const [booting, setBooting] = createSignal(true);
  const [dragging, setDragging] = createSignal(false);
  const [winResizing, setWinResizing] = createSignal(false);
  const still = () => booting() || dragging() || winResizing();

  let grid!: HTMLElement;
  let bench!: HTMLElement;

  createEffect(() => applyTheme(document.documentElement, app.look(), app.settings().accent));

  const measure = () => {
    const cs = getComputedStyle(grid);
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const gap = parseFloat(cs.columnGap) || 0;
    app.setAvail(Math.max(0, grid.clientWidth - pad - 2 * gap));
    app.setBenchH(bench.clientHeight);
  };
  // Hard has 1px gaps and no padding, so a look change changes the room.
  createEffect(on(app.look, () => requestAnimationFrame(measure), { defer: true }));

  const onKeyDown = (e: KeyboardEvent) => {
    const id = app.keys.match(e, isMac());
    if (!id) return;
    // Editor shortcuts (save, close tab, go to line) leave the terminal its keys.
    const inTerminal = (e.target as HTMLElement | null)?.closest?.(".xterm");
    if (inTerminal && app.commands.get(id)?.scope === "editor") return;
    e.preventDefault();
    e.stopPropagation();
    app.commands.run(id);
  };

  onMount(() => {
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let first = true;
    const gridObs = new ResizeObserver(() => {
      measure();
      if (first) {
        first = false;
        return;
      }
      setWinResizing(true);
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => setWinResizing(false), 150);
    });
    gridObs.observe(grid);
    const benchObs = new ResizeObserver(() => app.setBenchH(bench.clientHeight));
    benchObs.observe(bench);
    measure();
    requestAnimationFrame(() => requestAnimationFrame(() => setBooting(false)));

    const stopScheme = watchOsScheme(app.setOsLight);
    document.addEventListener("keydown", onKeyDown, true);

    const unlisten: (() => void)[] = [];
    const syncMax = () => void windowControls.isMaximized().then(app.setMaximized);
    syncMax();
    void windowControls.onResized(syncMax).then((u) => unlisten.push(u));
    void windowControls.onOsTheme(app.setOsLight).then((u) => unlisten.push(u));
    void windowControls.onCloseRequested(() => app.store.flush(), app.actions.mayQuit).then((u) => unlisten.push(u));

    // Live updates from the file watcher, then reopen the last project.
    void app.ws.listen().then(async () => {
      const last = app.settings().recentProjects[0];
      if (last && inTauri()) await app.actions.openProjectPath(last);
      app.setStarted(true);
    });
    unlisten.push(app.ws.stop);
    void app.listenAgent().catch((e) => console.error("novacode: agent channel", e));
    // Scheduled tasks run only while this window runs (one scheduler, here).
    if (inTauri())
      void app.scheduler.load().then(() => {
        app.scheduler.start();
        unlisten.push(app.scheduler.stop);
      });
    if (inTauri()) void import("./lib/mini").then((m) => m.startMiniSync(app.sessions)).then((stop) => unlisten.push(stop));

    onCleanup(() => {
      gridObs.disconnect();
      benchObs.disconnect();
      stopScheme();
      document.removeEventListener("keydown", onKeyDown, true);
      unlisten.forEach((u) => u());
    });
  });

  return (
    <div class="app" classList={{ noanim: still() }}>
      <TitleBar app={app} />
      <main
        class="grid"
        classList={{ focus: app.chatFocus() && l().chatOpen }}
        ref={grid}
        style={{ "--c1": `${app.columns().sidebar}px`, "--c3": `${app.columns().chat}px` }}
      >
        <aside class="col sessions" classList={{ gone: !l().sidebarOpen || (app.chatFocus() && l().chatOpen) }} inert={!l().sidebarOpen || (app.chatFocus() && l().chatOpen)} aria-label="sidebar">
          <Sidebar app={app} />
          <Resizer
            edge="r"
            label="resize the sidebar"
            hidden={!l().sidebarOpen}
            size={() => app.columns().sidebar}
            min={LIMITS.sidebar.min}
            max={() => Math.min(LIMITS.sidebar.max, app.avail() - app.columns().chat - LIMITS.editorMin)}
            onResize={(v, commit) => app.actions.resizeColumn("sidebar", v, commit)}
            onReset={() => app.actions.resetPanel("sidebar")}
            onDragging={setDragging}
          />
        </aside>
        <section class="col bench" classList={{ gone: app.chatFocus() && l().chatOpen }} ref={bench} style={{ "--bh": `${app.bottom()}px` }} aria-label="editor">
          <Editor app={app} />
          <BottomPanel app={app} onDragging={setDragging} />
        </section>
        <section class="col convo" classList={{ gone: !l().chatOpen }} inert={!l().chatOpen} aria-label="chat">
          <Chat app={app} />
          <Resizer
            edge="l"
            label="resize the chat"
            hidden={!l().chatOpen}
            size={() => app.columns().chat}
            min={LIMITS.chat.min}
            max={() => Math.min(LIMITS.chat.max, app.avail() - app.columns().sidebar - LIMITS.editorMin)}
            onResize={(v, commit) => app.actions.resizeColumn("chat", v, commit)}
            onReset={() => app.actions.resetPanel("chat")}
            onDragging={setDragging}
          />
        </section>
      </main>
      <footer class="status">
        <span classList={{ wk: app.sessions.list().some((m) => app.sessions.state(m) === "working") }}>
          {app.sessions.list().filter((m) => app.sessions.state(m) === "working").length
            ? `${app.sessions.list().filter((m) => app.sessions.state(m) === "working").length} working`
            : app.sessions.running().length
              ? ""
              : "no sessions running"}
        </span>
        <Show when={app.sessions.list().filter((m) => app.sessions.state(m) === "waiting").length}>
          {(n) => <span class="wk">{n()} waiting on you</span>}
        </Show>
        <span class="fill" />
        <Show when={app.ws.tabs().active?.startsWith("file:") && app.ws.cursor()}>
          {(c) => (
            <>
              <button class="sbtn" title="go to line" onClick={() => app.commands.run("editor.gotoLine")}>
                ln {c().line}, col {c().col}
              </button>
              <span>{languageName(app.ws.tabs().active!.slice(5))}</span>
              <span>{app.ws.doc(app.ws.tabs().active!.slice(5))?.eol === "\r\n" ? "CRLF" : "LF"}</span>
              <span>·</span>
            </>
          )}
        </Show>
        <span>telemetry off</span>
        <span>·</span>
        <span classList={{ err: app.saveState() === "error" }}>
          {app.saveState() === "error" ? "settings not saved" : app.saveState()}
        </span>
      </footer>
      <Show when={app.paletteOpen()}>
        <Palette app={app} />
      </Show>
      <Show when={app.settingsOpen()}>
        <SettingsPanel app={app} />
      </Show>
      <Show when={app.dashOpen()}>
        <Dashboard app={app} />
      </Show>
      <Show when={app.findOpen()}>
        <FindInFiles app={app} />
      </Show>
      <Dialog />
      <Show when={app.browser.lightbox()}>
        {(src) => (
          <div class="lightbox" role="dialog" aria-label="screenshot" onClick={() => app.browser.setLightbox(null)} onKeyDown={(e) => e.key === "Escape" && app.browser.setLightbox(null)} tabindex="-1" ref={(el) => queueMicrotask(() => el.focus())}>
            <img src={src()} alt="screenshot, full size" />
            <span class="lbh">click or Escape to close</span>
          </div>
        )}
      </Show>
      <div class="toast" classList={{ on: toastState.visible() }} role="status">
        {toastState.message()}
      </div>
    </div>
  );
}

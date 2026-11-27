// Center column top: editor tabs and the active file or diff. One CodeMirror
// view shows every file tab by swapping EditorStates (undo history stays with
// each file); diff tabs render their own merge view.

import { For, Match, Show, Switch, createEffect, createMemo, on, onCleanup, onMount, type JSX } from "solid-js";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { displayCombo } from "../lib/keybindings";
import { basename, dirname, folderName } from "../lib/paths";
import { activeTab, type Tab } from "../lib/tabs";
import type { AppState } from "../state";
import { DiffView } from "./DiffView";
import { BrowserView } from "./BrowserView";
import { Icon } from "./Icon";

export function EditorArea(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const active = createMemo(() => activeTab(ws.tabs()));
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  let shown: string | null = null;
  const scroll = new Map<string, number>();

  onMount(() => {
    view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: "" }),
      dispatchTransactions(trs, v) {
        v.update(trs);
        if (shown) ws.viewUpdated(shown, v.state, trs.some((t) => t.docChanged));
      },
    });
    app.actions.setEditorView(view);
    onCleanup(() => {
      app.actions.setEditorView(null);
      ws.attachView(null, null);
      view?.destroy();
    });
  });

  // After a tab restore, forget scroll positions taken while tabs flashed by.
  createEffect(on(ws.restoreEpoch, () => scroll.clear(), { defer: true }));

  // Show the active file tab's state in the view.
  createEffect(
    on(active, (t) => {
      if (!view) return;
      const path = t?.kind === "file" ? t.path : null;
      if (path === shown) return;
      // Remember where a file was scrolled. A file left at the top (or shown for
      // less than a frame, as during tab restore) scrolls to its cursor next time.
      if (shown) {
        const top = view.scrollDOM.scrollTop;
        if (top > 0) scroll.set(shown, top);
        else scroll.delete(shown);
      }
      const d = path ? ws.doc(path) : undefined;
      if (!path || !d) {
        shown = null;
        ws.attachView(null, null);
        return;
      }
      shown = path;
      view.setState(d.state);
      const top = scroll.get(path);
      const head = view.state.selection.main.head;
      if (top !== undefined) {
        const v = view;
        const set = () => shown === path && (v.scrollDOM.scrollTop = top);
        v.requestMeasure({ read: () => null, write: set });
        requestAnimationFrame(() => requestAnimationFrame(set));
      }
      // First time on screen (a restored tab): bring the cursor line into view.
      // Right after setState line heights are estimates, so scroll again once measured.
      else if (head > 0) {
        const v = view;
        const go = () => shown === path && v.dispatch({ effects: EditorView.scrollIntoView(v.state.selection.main.head, { y: "center" }) });
        go();
        requestAnimationFrame(() => requestAnimationFrame(go));
      }
      else view.requestMeasure({ read: () => null, write: () => (view!.scrollDOM.scrollTop = 0) });
      ws.attachView(view, path);
      ws.viewUpdated(path, view.state, false); // refresh the status bar's line and column
      if (!ws.reveal()) view.focus();
    }),
  );

  // Two open files with the same name show their folder too.
  const label = (t: Tab) => {
    const name = basename(t.path);
    if (t.kind === "browser") return { name: "Browser", hint: "" };
    const twins = ws.tabs().tabs.filter((x) => x.kind === t.kind && x.path !== t.path && basename(x.path) === name);
    return { name, hint: t.kind === "diff" ? "changes" : twins.length ? dirname(t.path) || "./" : "" };
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    ws.cycleTab(e.key === "ArrowRight" ? 1 : -1);
    queueMicrotask(() => (e.currentTarget as HTMLElement)?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };

  const row = (id: string, text: string) => (
    <button onClick={() => app.commands.run(id)}>
      <span>{text}</span>
      <kbd>{displayCombo(app.keys.comboFor(id) ?? "")}</kbd>
    </button>
  );

  return (
    <>
      <div class="etabs" role="tablist" aria-label="open editors" onKeyDown={onTabKey}>
        <For each={ws.tabs().tabs}>
          {(t) => (
            <div class="etab" role="tab" aria-selected={ws.tabs().active === t.id} classList={{ dirty: t.dirty }}>
              <button
                class="et"
                tabIndex={ws.tabs().active === t.id ? 0 : -1}
                title={t.path}
                onClick={() => ws.activate(t.id)}
                onAuxClick={(e) => e.button === 1 && void app.actions.closeTab(t.id)}
              >
                {label(t).name}
                <Show when={label(t).hint}>
                  <span class="eb">{label(t).hint}</span>
                </Show>
              </button>
              <button class="ex" tabIndex={-1} aria-label={`close ${label(t).name}`} title={t.dirty ? "unsaved · close" : "close"} onClick={() => void app.actions.closeTab(t.id)}>
                <span class="dot" aria-hidden="true">●</span>
                <Icon name="close" size={12} />
              </button>
            </div>
          )}
        </For>
      </div>
      <div class="editor" role="tabpanel" aria-label={active()?.path ?? "welcome"}>
        <div class="cmhost" ref={host} hidden={active()?.kind !== "file"} />
        <Switch>
          <Match when={active()?.kind === "diff" && active()}>{(t) => <DiffView app={app} path={t().path} />}</Match>
          <Match when={active()?.kind === "browser"}>
            <BrowserView app={app} />
          </Match>
          <Match when={!active() && ws.project()}>
            <div class="welcome">
              <h2>{app.projectRoot() ? folderName(app.projectRoot()!) : ws.project()!.name}</h2>
              <p>
                {app.sessions.currentMeta()?.worktree ? `This session works in its own worktree on ${app.sessions.currentMeta()!.branch}. ` : ""}Pick a file in the Explorer, or jump straight to text with find in files.
              </p>
              <div class="keys">
                {row("sidebar.explorer", "Show Explorer")}
                {row("search.findInFiles", "Find in files")}
                {row("view.toggleBottom", "Toggle terminal panel")}
                {row("palette.open", "Search commands")}
              </div>
            </div>
          </Match>
          <Match when={!active()}>
            <div class="welcome">
              <h2>No project open</h2>
              <p>Open a folder to browse its files, edit, see git changes and run a terminal in it.</p>
              <div class="keys">
                {row("project.open", "Open folder…")}
                {row("palette.open", "Search commands")}
                {row("settings.open", "Open settings")}
              </div>
              <Show when={app.settings().recentProjects.length}>
                <div class="recent">
                  <div class="rh">recent</div>
                  <For each={app.settings().recentProjects.slice(0, 5)}>
                    {(p) => (
                      <button class="rp" title={p} onClick={() => void app.actions.openProjectPath(p)}>
                        <span>{folderName(p)}</span>
                        <span class="rd">{p}</span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </Match>
        </Switch>
      </div>
    </>
  );
}

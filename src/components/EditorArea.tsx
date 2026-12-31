// Center column top: editor tabs and the active file or diff. One CodeMirror
// view shows every file tab by swapping EditorStates (undo history stays with
// each file); diff tabs render their own merge view.

import { prefsExtension, prefsSlot } from "../editor/setup";
import { For, Match, Show, Switch, createEffect, createMemo, createResource, on, onCleanup, onMount, type JSX } from "solid-js";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { t } from "../lib/i18n";
import { displayCombo } from "../lib/keybindings";
import { basename, dirname, folderName } from "../lib/paths";
import { activeTab, type Tab } from "../lib/tabs";
import { missingPaths } from "../lib/recent";
import type { AppState } from "../state";
import { Grip } from "./Grip";
import { DiffView } from "./DiffView";
import { BrowserView } from "./BrowserView";
import { Review, reviewCount } from "./Review";
import { MapView } from "./map/MapView";
import { Icon } from "./Icon";

export function EditorArea(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const active = createMemo(() => activeTab(ws.tabs()));
  const reviews = createMemo(() => reviewCount(app));
  // Recent folders that no longer exist, checked each time the empty screen shows.
  const [missing] = createResource(() => (app.projectRoot() ? null : app.settings().recentProjects.slice(0, 5)), missingPaths);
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
        if (shown) ws.viewUpdated(shown, v.state, trs.some((tr) => tr.docChanged));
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
      // A state made before an editor setting changed gets the current settings.
      view.dispatch({ effects: prefsSlot.reconfigure(prefsExtension()) });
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
  const label = (tab: Tab) => {
    const name = basename(tab.path);
    if (tab.kind === "browser") return { name: t("Browser"), hint: "" };
    if (tab.kind === "map") return { name: t("Map"), hint: "" };
    if (tab.kind === "review") return { name: t("Review"), hint: reviews() ? String(reviews()) : "" };
    const twins = ws.tabs().tabs.filter((x) => x.kind === tab.kind && x.path !== tab.path && basename(x.path) === name);
    return { name, hint: tab.kind === "diff" ? t("changes") : twins.length ? dirname(tab.path) || "./" : "" };
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    ws.cycleTab(e.key === "ArrowRight" ? 1 : -1);
    queueMicrotask(() => (e.currentTarget as HTMLElement)?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };

  /** Tabs that are not files. */
  const door = (kind: "map" | "browser", icon: "map" | "globe", text: string) => {
    const id = `${kind}.open`;
    const keys = () => displayCombo(app.keys.comboFor(id) ?? "");
    return (
      <button class="ibtn2" aria-label={t(text)} data-tip={t(text) + (keys() ? ` (${keys()})` : "")} aria-pressed={active()?.kind === kind} onClick={() => app.commands.run(id)}>
        <Icon name={icon} size={14} />
      </button>
    );
  };

  const row = (id: string, text: string) => (
    <button onClick={() => app.commands.run(id)}>
      <span>{t(text)}</span>
      <kbd>{displayCombo(app.keys.comboFor(id) ?? "")}</kbd>
    </button>
  );

  return (
    <>
      <div class="etabsbar">
      <div class="etabs" role="tablist" aria-label={t("open editors")} onKeyDown={onTabKey}>
        <For each={ws.tabs().tabs}>
          {(tab) => (
            <div class="etab" role="tab" aria-selected={ws.tabs().active === tab.id} classList={{ dirty: tab.dirty }}>
              <button
                class="et"
                tabIndex={ws.tabs().active === tab.id ? 0 : -1}
                data-tip={tab.path}
                onClick={() => ws.activate(tab.id)}
                onAuxClick={(e) => e.button === 1 && void app.actions.closeTab(tab.id)}
              >
                {label(tab).name}
                <Show when={label(tab).hint}>
                  <span class="eb">{label(tab).hint}</span>
                </Show>
              </button>
              <button class="ex" tabIndex={-1} aria-label={t("close {name}", { name: label(tab).name })} data-tip={tab.dirty ? t("unsaved · close") : t("close")} onClick={() => void app.actions.closeTab(tab.id)}>
                <span class="dot" aria-hidden="true">●</span>
                <Icon name="close" size={12} />
              </button>
            </div>
          )}
        </For>
      </div>
      {door("map", "map", "Open the project map")}
      {door("browser", "globe", "Open the Browser tab")}
      <Grip app={app} col="bench" />
      </div>
      <div class="editor" role="tabpanel" aria-label={active()?.kind === "review" ? t("Review") : active()?.kind === "map" ? t("Map") : active()?.path ?? t("welcome")}>
        <div class="cmhost" ref={host} hidden={active()?.kind !== "file"} />
        <Switch>
          <Match when={active()?.kind === "diff" && active()}>{(d) => <DiffView app={app} path={d().path} />}</Match>
          <Match when={active()?.kind === "browser"}>
            <BrowserView app={app} />
          </Match>
          <Match when={active()?.kind === "review"}>
            <Review app={app} />
          </Match>
          <Match when={active()?.kind === "map"}>
            <MapView app={app} />
          </Match>
          <Match when={!active() && ws.project()}>
            <div class="welcome">
              <h2>{app.projectRoot() ? folderName(app.projectRoot()!) : ws.project()!.name}</h2>
              <p>
                {app.sessions.currentMeta()?.worktree
                  ? t("This session works in its own worktree on {branch}. Pick a file in the Explorer, or jump straight to text with find in files.", { branch: app.sessions.currentMeta()!.branch ?? "" })
                  : t("Pick a file in the Explorer, or jump straight to text with find in files.")}
              </p>
              <div class="keys">
                {row("sidebar.explorer", "Show Explorer")}
                {row("search.findInFiles", "Find in files")}
                {row("map.open", "Open the project map")}
                {row("browser.open", "Open the Browser tab")}
                {row("view.toggleBottom", "Toggle terminal panel")}
                {row("palette.open", "Search commands")}
              </div>
            </div>
          </Match>
          <Match when={!active()}>
            <div class="welcome">
              <h2>{t("No project open")}</h2>
              <p>{t("Open a folder to browse its files, edit, see git changes and run a terminal in it.")}</p>
              <div class="keys">
                {row("project.open", "Open folder…")}
                {row("palette.open", "Search commands")}
                {row("settings.open", "Open settings")}
              </div>
              <Show when={app.settings().recentProjects.length}>
                <div class="recent">
                  <div class="rh">{t("recent")}</div>
                  <For each={app.settings().recentProjects.slice(0, 5)}>
                    {(p) => (
                      <Show
                        when={!missing()?.has(p)}
                        fallback={
                          <div class="rp gone" data-tip={p}>
                            <span>{folderName(p)}</span>
                            <span class="rd">{t("missing: the folder was moved or deleted")}</span>
                            <button class="lnk" aria-label={t("remove {name} from recent", { name: folderName(p) })} onClick={() => app.actions.forgetRecent(p)}>
                              {t("remove")}
                            </button>
                          </div>
                        }
                      >
                        <button class="rp" data-tip={p} onClick={() => void app.actions.openProjectPath(p)}>
                          <span>{folderName(p)}</span>
                          <span class="rd">{p}</span>
                        </button>
                      </Show>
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

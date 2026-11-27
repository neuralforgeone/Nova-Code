// Center column: editor tabs and editor area on top, the bottom panel
// (Terminal / Agents / Status) below. The bottom panel slides by animating the
// column's grid rows; its height comes from the layout state. Terminals stay
// mounted while another tab shows, so shells keep running.

import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { displayCombo } from "../lib/keybindings";
import { LIMITS, bottomMax } from "../lib/layout";
import { inTauri } from "../lib/platform";
import type { BottomTab } from "../lib/settings";
import type { AppState } from "../state";
import { EditorArea } from "./EditorArea";
import { Icon } from "./Icon";
import { Resizer } from "./Resizer";
import { DevServerPanel } from "./DevServerPanel";

const TABS: [BottomTab, string][] = [
  ["terminal", "Terminal"],
  ["devserver", "Dev server"],
  ["agents", "Agents"],
  ["status", "Status"],
];

export function Editor(props: { app: AppState }): JSX.Element {
  return <EditorArea app={props.app} />;
}

function TerminalTabs(props: { app: AppState }): JSX.Element {
  const terms = props.app.terms;
  const [menu, setMenu] = createSignal(false);
  const defaultShell = () => {
    const want = props.app.settings().terminal.shell;
    return terms.shells().find((s) => s.id === want)?.id ?? terms.shells()[0]?.id;
  };
  let btn!: HTMLButtonElement;
  const close = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest(".shellpop, .tnew")) setMenu(false);
  };
  document.addEventListener("mousedown", close);
  onCleanup(() => document.removeEventListener("mousedown", close));
  const pos = () => {
    const r = btn?.getBoundingClientRect();
    return r ? { right: `${innerWidth - r.right}px`, bottom: `${innerHeight - r.top + 6}px` } : {};
  };
  return (
    <div class="ttabs" role="tablist" aria-label="terminals">
      <For each={terms.tabs()}>
        {(t, i) => (
          <div class="ttab" role="tab" aria-selected={terms.active() === t.key} classList={{ exited: t.exited }}>
            <button class="tt" onClick={() => terms.select(t.key)} title={t.exited ? "exited" : t.title}>
              {t.title}
              <Show when={terms.tabs().length > 1}>
                <span class="n">{i() + 1}</span>
              </Show>
            </button>
            <button class="tx" aria-label={`close ${t.title}`} title="kill and close" onClick={() => terms.close(t.key)}>
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
      </For>
      <button
        ref={btn}
        class="ibtn2 tnew"
        aria-label="new terminal"
        title="new terminal (right-click to pick a shell)"
        onClick={() => terms.create()}
        onContextMenu={(e) => {
          e.preventDefault();
          void terms.loadShells().then(() => setMenu(true));
        }}
      >
        <Icon name="plus" size={14} />
      </button>
      <button
        class="ibtn2 tnew"
        aria-label="pick a shell"
        title="pick a shell"
        onClick={() => void terms.loadShells().then(() => setMenu(!menu()))}
      >
        <Icon name="chev" size={12} />
      </button>
      <Show when={menu()}>
        <div class="pop menu shellpop" role="menu" style={pos()}>
          <div class="h">new terminal</div>
          <For each={terms.shells()} fallback={<div class="h">no shells found</div>}>
            {(s) => (
              <button
                class="it2"
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  terms.create(s.id);
                }}
              >
                {s.name}
                <span class="k">{defaultShell() === s.id ? "default" : ""}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

export function BottomPanel(props: { app: AppState; onDragging: (on: boolean) => void }): JSX.Element {
  const app = props.app;
  const tab = () => app.settings().bottomTab;
  const open = () => app.layout().bottomOpen;
  let termHost!: HTMLDivElement;

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (!(e.target as HTMLElement).classList.contains("btab")) return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t[0] === tab());
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0];
    app.actions.setBottomTab(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-t="${next}"]`)?.focus();
  };

  onMount(() => {
    app.terms.attach(termHost);
    onCleanup(() => app.terms.attach(null));
  });

  // The first terminal starts the first time the Terminal tab is on screen.
  createEffect(
    on(
      () => app.started() && open() && tab() === "terminal",
      (visible) => {
        if (!visible || !inTauri()) return;
        app.terms.ensure();
        app.terms.fit();
      },
    ),
  );
  // Recolor terminals after a look or accent change (once the CSS variables apply).
  createEffect(on([app.look, () => app.settings().accent], () => requestAnimationFrame(() => app.terms.retheme()), { defer: true }));

  return (
    <div class="bpanel" classList={{ gone: !open() }} inert={!open()} aria-hidden={!open()} onTransitionEnd={() => app.terms.fit()}>
      <Resizer
        edge="top"
        label="resize the bottom panel"
        hidden={!open()}
        size={() => app.bottom()}
        min={LIMITS.bottom.min}
        max={() => bottomMax(app.benchH())}
        onResize={(v, commit) => app.actions.resizeBottom(v, commit)}
        onReset={() => app.actions.resetPanel("bottom")}
        onDragging={props.onDragging}
      />
      <div class="btabs" role="tablist" aria-label="panel" onKeyDown={onTabKey}>
        {TABS.map(([t, label]) => (
          <button
            class="btab"
            role="tab"
            data-t={t}
            aria-selected={tab() === t}
            tabIndex={tab() === t ? 0 : -1}
            onClick={() => app.actions.setBottomTab(t)}
          >
            {label}
          </button>
        ))}
        <span class="sp" />
        <Show when={tab() === "terminal" && inTauri()}>
          <TerminalTabs app={app} />
        </Show>
        <button
          class="ibtn2"
          aria-label="hide panel"
          title={`hide panel (${displayCombo(app.keys.comboFor("view.toggleBottom") ?? "")})`}
          onClick={() => app.actions.show("bottom", false)}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div class="bbody" role="tabpanel" aria-label={tab()}>
        <div class="terms" ref={termHost} hidden={tab() !== "terminal"} />
        <Show when={tab() === "terminal" && (!inTauri() || !app.terms.tabs().length)}>
          <div class="empty sm">
            <Show when={inTauri()} fallback={<>Terminals run in the NovaCode desktop app, not in a browser preview.</>}>
              <b>No terminal</b>
              <button class="btn" onClick={() => app.terms.create()}>
                new terminal
              </button>
            </Show>
          </div>
        </Show>
        <Switch>
          <Match when={tab() === "agents"}>
            <Show
              when={(app.chat()?.thread().items ?? []).some((i) => i.k === "step" && i.kind === "agent")}
              fallback={
                <div class="empty sm">
                  <b>No subagents yet</b>
                  When the agent hands work to a subagent, it shows up here. Parallel runs arrive in M6.
                </div>
              }
            >
              <div class="atree">
                <div class="an">
                  <div class="ah">
                    <b>{app.chat()?.current()?.model.name ?? "agent"}</b>
                    <span class="m">main agent · {app.chat()?.thread().running ? "working" : "idle"}</span>
                  </div>
                </div>
                <For each={(app.chat()?.thread().items ?? []).filter((i) => i.k === "step" && i.kind === "agent") as { id: string; target: string; state: string; meta: string }[]}>
                  {(s) => (
                    <div class="an child">
                      <div class="ah">
                        <b>{s.target}</b>
                        <span class="m">subagent · {s.state === "run" ? "working" : s.state === "ok" ? "done" : s.meta}</span>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Match>
          <Match when={tab() === "devserver"}>
            <DevServerPanel app={app} />
          </Match>
          <Match when={tab() === "status"}>
            <dl class="diag">
              <dt>version</dt>
              <dd>0.1.0 (M2)</dd>
              <dt>shell</dt>
              <dd>{inTauri() ? "Tauri 2" : "browser preview"}</dd>
              <dt>project</dt>
              <dd>{app.ws.project()?.root ?? "none"}</dd>
              <dt>git</dt>
              <dd>
                {app.ws.project() ? (app.ws.project()!.repo ? `${app.ws.branch() ?? "?"} · ${app.ws.status()?.files.length ?? 0} changed` : "not a repository") : "none"}
              </dd>
              <dt>file watcher</dt>
              <dd>{app.ws.project() ? (app.ws.project()!.watching ? "on" : "off") : "idle"}</dd>
              <dt>terminals</dt>
              <dd>{app.terms.tabs().length}</dd>
              <dt>look</dt>
              <dd>
                {app.settings().look}
                {app.settings().look === "system" ? ` (showing ${app.look()})` : ""} · {app.settings().accent}
              </dd>
              <dt>telemetry</dt>
              <dd>none: NovaCode sends nothing</dd>
              <dt>settings</dt>
              <dd>{app.saveState()}</dd>
            </dl>
          </Match>
        </Switch>
      </div>
    </div>
  );
}

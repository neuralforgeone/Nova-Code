// Center column: editor on top, the bottom panel (Terminal / Agents / Status) below.
// The panel slides by animating the column's grid rows. Terminals stay mounted
// while another tab shows, so shells keep running.

import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { zoomOf } from "../lib/menupos";
import { layer } from "../lib/layers";
import { stepMeta } from "../lib/stepmeta";
import { displayCombo } from "../lib/keybindings";
import { LIMITS, bottomMax } from "../lib/layout";
import { inTauri } from "../lib/platform";
import type { BottomTab } from "../lib/settings";
import type { AppState } from "../state";
import { EditorArea } from "./EditorArea";
import { Icon } from "./Icon";
import { Resizer } from "./Resizer";
import { DevServerPanel } from "./DevServerPanel";
import { sessionLinks, textEvents } from "./chat/links";
import { createHealth, diagnostics, type Health, type McpEntry } from "../lib/health";
import { repoServerId } from "../lib/powercfg";
import { osLine } from "../lib/crash";
import { toast } from "../lib/toast";
import type { Item } from "../lib/thread";
import { DetailCard, SubLogCard } from "./chat/Cards";

type AgentStep = Extract<Item, { k: "step" }>;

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
    if (!btn) return {};
    const r = btn.getBoundingClientRect();
    const zoom = zoomOf(btn);
    return { right: `${(innerWidth - r.right) / zoom}px`, bottom: `${(innerHeight - r.top + 6) / zoom}px` };
  };
  return (
    <div class="ttabs">
      <div class="tablist" role="tablist" aria-label={t("terminals")}>
      <For each={terms.tabs()}>
        {(tab, i) => (
          <div class="ttab" classList={{ exited: tab.exited }}>
            <button
              class="tt"
              role="tab"
              aria-selected={terms.active() === tab.key}
              aria-keyshortcuts="Delete"
              onClick={() => terms.select(tab.key)}
              onKeyDown={(e) => e.key === "Delete" && terms.close(tab.key)}
              data-tip={tab.exited ? t("exited") : t("{name} (Delete closes it)", { name: t(tab.title) })}
            >
              {t(tab.title)}
              <Show when={terms.tabs().length > 1}>
                <span class="n">{i() + 1}</span>
              </Show>
            </button>
            {/* Mouse only: the tab itself closes with Delete, so the tablist holds only tabs. */}
            <button class="tx" tabIndex={-1} aria-hidden="true" data-tip={t("kill and close")} onClick={() => terms.close(tab.key)}>
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
      </For>
      </div>
      <button
        ref={btn}
        class="ibtn2 tnew"
        aria-label={t("new terminal")}
        data-tip={t("new terminal (right-click to pick a shell)")}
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
        aria-label={t("pick a shell")}
        data-tip={t("pick a shell")}
        onClick={() => void terms.loadShells().then(() => setMenu(!menu()))}
      >
        <Icon name="chev" size={12} />
      </button>
      <Show when={menu()}>
        <div class="pop menu shellpop" ref={(el) => layer(el)} role="menu" style={pos()}>
          <div class="h">{t("new terminal")}</div>
          <For each={terms.shells()} fallback={<div class="h">{t("no shells found")}</div>}>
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
                <span class="k">{defaultShell() === s.id ? t("default") : ""}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** What the Status tab checks: the configured providers, the engine, this project's MCP servers. */
function healthFor(app: AppState): Health {
  const mcp = (): McpEntry[] => {
    const project = app.projectRoot();
    const p = app.power.power();
    const mine = p.mcp
      .filter((m) => m.enabled && (m.project === null || m.project === project))
      .map((m) => ({ id: m.id, name: m.name, needsTrust: false, probe: () => app.power.probe(m.id, app.power.specOf(m), project ?? ".") }));
    if (!project) return mine;
    const trusted = app.power.trusted(project, "mcp");
    const repo = (app.power.repo()[project]?.mcp?.servers ?? [])
      .filter((r) => p.repoMcp[project]?.[r.name]?.enabled ?? true)
      .map((r) => ({ id: repoServerId(r.name), name: r.name, needsTrust: !trusted, probe: () => app.power.probe(repoServerId(r.name), app.power.repoSpec(r), project) }));
    return [...mine, ...repo];
  };
  return createHealth({
    providers: () => app.settings().agent.providers,
    fetchModels: (p) => app.providers.fetchModels(p),
    engine: async () => {
      if (!inTauri()) return { state: "error", detail: t("the engine runs in the desktop app") };
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<{ state: string; detail: string }>("agent_health");
    },
    mcp,
    mcpStatus: () => app.power.status(),
  });
}

function StatusHealth(props: { app: AppState; health: Health; visible: () => boolean }): JSX.Element {
  const app = props.app;
  const h = props.health;
  const probe = async () => {
    const project = app.projectRoot();
    if (project) await app.power.loadRepo(project).catch(() => {});
    await h.probe();
  };
  // The first time the tab is on screen it probes on its own (not at launch with the panel
  // closed); later looks keep the last results and recheck the engine.
  createEffect(on(props.visible, (v) => v && void (h.checked() ? h.checkEngine() : probe())));
  const copy = async () => {
    const { homeDir } = await import("@tauri-apps/api/path").catch(() => ({ homeDir: null }));
    const home = inTauri() && homeDir ? await homeDir().catch(() => "") : "";
    const roots = [app.projectRoot() ?? "", ...app.sessions.list().flatMap((m) => [m.project, m.folder])];
    const text = diagnostics(h.rows(), { version: app.updates.version() || "dev", os: osLine(navigator.userAgent), extra: [["terminals", String(app.terms.tabs().length)], ["settings", app.saveState()]] }, [home], roots);
    try {
      await navigator.clipboard.writeText(text);
      toast(t("Diagnostics copied"));
    } catch (e) {
      toast(t("Could not copy: {err}", { err: e instanceof Error ? e.message : String(e) }));
    }
  };
  return (
    <div class="health">
      <For each={h.rows()}>
        {(r) => (
          <div class="hrow">
            <span class={`sdot ${r.dot}`} aria-hidden="true" />
            <span class="hn">{r.name}</span>
            <span class="hd" classList={{ bad: r.dot === "no" }}>
              {r.text}
            </span>
          </div>
        )}
      </For>
      <div class="hacts">
        <button class="btn" disabled={h.busy()} onClick={() => void probe()}>
          {h.busy() ? t("probing…") : t("probe again")}
        </button>
        <button class="btn" onClick={() => void copy()}>
          {t("copy diagnostics")}
        </button>
        <span class="hnote">{t("Diagnostics leave out keys, tokens and your home folder.")}</span>
      </div>
    </div>
  );
}

export function BottomPanel(props: { app: AppState; onDragging: (on: boolean) => void }): JSX.Element {
  const app = props.app;
  const tab = () => app.settings().bottomTab;
  const open = () => app.layout().bottomOpen;
  let termHost!: HTMLDivElement;
  // Made the first time the Status tab shows, then kept (results stay while you switch tabs).
  let made: Health | undefined;
  const health = () => (made ??= healthFor(app));
  // Agents tab: the subagents whose work is unfolded.
  const [openSub, setOpenSub] = createSignal(new Set<string>());
  const toggleSub = (id: string) => {
    const s = new Set(openSub());
    if (!s.delete(id)) s.add(id);
    setOpenSub(s);
  };
  const jump = (p: string, line: number) => {
    if (app.chatFocus()) app.setChatFocus(false);
    void app.ws.openAt(p, line);
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (!(e.target as HTMLElement).classList.contains("btab")) return;
    e.preventDefault();
    const i = TABS.findIndex((x) => x[0] === tab());
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0];
    app.actions.setBottomTab(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-t="${next}"]`)?.focus();
  };

  onMount(() => {
    app.terms.attach(termHost, sessionLinks(app));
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
        app.terms.showActive();
      },
    ),
  );
  // Recolor terminals after a look or accent change (once the CSS variables apply).
  createEffect(on([app.look, () => app.settings().accent], () => requestAnimationFrame(() => app.terms.retheme()), { defer: true }));
  createEffect(on(() => app.settings().prefs.density, () => requestAnimationFrame(() => app.terms.rescale()), { defer: true }));

  return (
    <div class="bpanel" classList={{ gone: !open() }} inert={!open()} aria-hidden={!open()} onTransitionEnd={() => app.terms.fit()}>
      <Resizer
        edge="top"
        label={t("resize the bottom panel")}
        hidden={!open()}
        size={() => app.bottom()}
        min={LIMITS.bottom.min}
        max={() => bottomMax(app.benchH())}
        onResize={(v, commit) => app.actions.resizeBottom(v, commit)}
        onReset={() => app.actions.resetPanel("bottom")}
        onDragging={props.onDragging}
      />
      <div class="btabs">
        <div class="tablist" role="tablist" aria-label={t("panel")} onKeyDown={onTabKey}>
        {TABS.map(([id, label]) => (
          <button
            class="btab"
            role="tab"
            data-t={id}
            aria-selected={tab() === id}
            tabIndex={tab() === id ? 0 : -1}
            onClick={() => app.actions.setBottomTab(id)}
          >
            {t(label)}
          </button>
        ))}
        </div>
        <span class="sp" />
        <Show when={tab() === "terminal" && inTauri()}>
          <TerminalTabs app={app} />
        </Show>
        <button
          class="ibtn2"
          aria-label={t("hide panel")}
          data-tip={`${t("hide panel")} (${displayCombo(app.keys.comboFor("view.toggleBottom") ?? "")})`}
          onClick={() => app.actions.show("bottom", false)}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div class="bbody" role="tabpanel" aria-label={t(TABS.find((x) => x[0] === tab())?.[1] ?? "Terminal")}>
        <div class="terms" ref={termHost} hidden={tab() !== "terminal"} />
        <Show when={tab() === "terminal" && (!inTauri() || !app.terms.tabs().length)}>
          <div class="empty sm">
            <Show when={inTauri()} fallback={<>{t("Terminals run in the NovaCode desktop app, not in a browser preview.")}</>}>
              <b>{t("No terminal")}</b>
              <button class="btn" onClick={() => app.terms.create()}>
                {t("new terminal")}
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
                  <b>{t("No subagents yet")}</b>
                  {t("When the agent hands work to a subagent, it shows up here. Runs on several models show in the session's compare view.")}
                </div>
              }
            >
              <div class="atree" {...textEvents(sessionLinks(app))}>
                <div class="an">
                  <div class="ah">
                    <b>{app.chat()?.current()?.model.name ?? t("agent")}</b>
                    <span class="m">{t("main agent · {state}", { state: app.chat()?.thread().running ? t("working") : t("idle") })}</span>
                  </div>
                </div>
                <For each={(app.chat()?.thread().items ?? []).filter((i): i is AgentStep => i.k === "step" && i.kind === "agent")}>
                  {(s) => (
                    <div class="an child">
                      <button class="ah" aria-expanded={openSub().has(s.id)} onClick={() => toggleSub(s.id)}>
                        <b>{s.target}</b>
                        <span class="m">{t("subagent · {state}", { state: s.state === "run" ? t("working") : s.state === "ok" ? t("done") : stepMeta(s.meta) })}</span>
                      </button>
                      <Show when={openSub().has(s.id)}>
                        <SubLogCard name={s.target} log={s.log ?? []} running={s.state === "run"} prompt={s.prompt} />
                        <Show when={s.state !== "run" && s.detail}>
                          {(d) => <DetailCard d={d()} kind="agent" jump={jump} />}
                        </Show>
                      </Show>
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
            <div class="statusp">
              <StatusHealth app={app} health={health()} visible={() => open() && tab() === "status"} />
              <dl class="diag">
                <dt>{t("version")}</dt>
                <dd>{app.updates.version() || t("dev build")}</dd>
                <dt>{t("shell")}</dt>
                <dd>{inTauri() ? "Tauri 2" : t("browser preview")}</dd>
                <dt>{t("project")}</dt>
                <dd>{app.ws.project()?.root ?? t("none")}</dd>
                <dt>git</dt>
                <dd>
                  {app.ws.project() ? (app.ws.project()!.repo ? t("{branch} · {n} changed", { branch: app.ws.branch() ?? "?", n: app.ws.status()?.files.length ?? 0 }) : t("not a repository")) : t("none")}
                </dd>
                <dt>{t("file watcher")}</dt>
                <dd>{app.ws.project() ? (app.ws.project()!.watching ? t("on") : t("off")) : t("idle")}</dd>
                <dt>{t("terminals")}</dt>
                <dd>{app.terms.tabs().length}</dd>
                <dt>{t("look")}</dt>
                <dd>
                  {t(app.settings().look)}
                  {app.settings().look === "system" ? ` ${t("(showing {look})", { look: t(app.look()) })}` : ""} · {t(app.settings().accent)}
                </dd>
                <dt>{t("telemetry")}</dt>
                <dd>{t("none: NovaCode sends nothing")}</dd>
                <dt>{t("settings")}</dt>
                <dd>{t(app.saveState())}</dd>
              </dl>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  );
}

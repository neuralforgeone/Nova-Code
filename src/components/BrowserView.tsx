// The editor's Browser tab: toolbar, the agent's banner, and the area the
// native browser webview is placed over (the page itself is a separate
// webview the core keeps on top of this element; nothing here renders it).

import { For, Show, createEffect, onCleanup, onMount, type JSX } from "solid-js";
import { addressOf, COOKIE_LABEL, COOKIE_MODES, VIEWPORTS } from "../lib/browsercfg";
import { confirmAction } from "../lib/dialog";
import { toast } from "../lib/toast";
import type { AppState } from "../state";
import { Icon } from "./Icon";

export function BrowserView(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const b = app.browser;
  const sid = () => app.sessions.currentId();
  const dev = () => (sid() ? b.dev()[sid()!] : undefined);
  let host!: HTMLDivElement;

  const measure = () => {
    if (!host) return;
    const r = host.getBoundingClientRect();
    b.setHost(r.width > 4 && r.height > 4 ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null);
  };
  onMount(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    addEventListener("resize", measure);
    // Panels slide (sidebar, bottom panel): follow the layout as it settles.
    const t = setInterval(measure, 500);
    measure();
    onCleanup(() => {
      ro.disconnect();
      removeEventListener("resize", measure);
      clearInterval(t);
      b.setHost(null);
      b.setMenu(null);
    });
  });
  createEffect(() => {
    app.layout();
    queueMicrotask(measure);
  });

  const submit = (e: Event) => {
    e.preventDefault();
    const u = addressOf(b.address());
    if (!u) return toast("Type an address, like localhost:4317/login");
    void b.go(u).catch((err) => toast(String(err instanceof Error ? err.message : err)));
  };

  const menuOff = () => b.setMenu(null);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && b.menu()) {
      e.stopPropagation();
      menuOff();
    }
  };
  onMount(() => document.addEventListener("keydown", onKey, true));
  onCleanup(() => document.removeEventListener("keydown", onKey, true));

  const viewportLabel = () => VIEWPORTS.find((v) => v.id === app.settings().browser.viewport)?.label ?? "Responsive";

  const clear = async () => {
    if (!(await confirmAction("Clear browsing data?", "Cookies, storage and the cache of NovaCode's browser are deleted. Sites you are signed in to will ask again.", "continue", true))) return;
    if (!(await confirmAction("Delete it now?", "This cannot be undone.", "clear browsing data", true))) return;
    await b.clearData();
    toast("Browsing data cleared");
  };

  return (
    <div class="bview">
      <Show when={b.agent() || b.takeover()}>
        <div class="pvagent" classList={{ mine: b.takeover() }} role="status">
          <span class="dotw" aria-hidden="true" />
          <span class="pvat">{b.takeover() ? "You have the browser. NovaCode waits for you." : `NovaCode is using the browser: ${b.agent()!.label}`}</span>
          <span class="sp" />
          <Show when={b.takeover()} fallback={<button class="btn" onClick={() => b.takeOver()}>take over</button>}>
            <button class="btn pri" onClick={() => b.handBack()}>
              hand back
            </button>
          </Show>
          <button class="btn" onClick={() => b.stop()}>
            stop
          </button>
        </div>
      </Show>
      <form class="pvbar" onSubmit={submit}>
        <button type="button" class="ib" aria-label="back" title="back" disabled={!b.opened()} onClick={() => void b.back()}>
          <Icon name="back" />
        </button>
        <button type="button" class="ib" aria-label="forward" title="forward" disabled={!b.opened()} onClick={() => void b.forward()}>
          <Icon name="fwd" />
        </button>
        <button type="button" class="ib" aria-label="reload" title="reload" disabled={!b.opened()} onClick={() => void b.reload()}>
          <Icon name="refresh" />
        </button>
        <label class="sr" for="pvaddr">
          Address
        </label>
        <input id="pvaddr" class="pvaddr" value={b.address()} onInput={(e) => b.setAddress(e.currentTarget.value)} placeholder="localhost:4317/login" autocomplete="off" spellcheck={false} />
        <div class="pvm">
          <button type="button" class="csel" aria-haspopup="true" aria-expanded={b.menu() === "viewport"} title="viewport" onClick={() => b.setMenu(b.menu() === "viewport" ? null : "viewport")}>
            {viewportLabel()} <Icon name="chev" size={12} />
          </button>
          <Show when={b.menu() === "viewport"}>
            <div class="pvpop" role="menu">
              <For each={[...VIEWPORTS]}>
                {(v) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={app.settings().browser.viewport === v.id}
                    onClick={() => {
                      b.setViewport(v.id);
                      menuOff();
                    }}
                  >
                    {v.label}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
        <button type="button" class="ib" aria-pressed={b.picking()} aria-label="pick an element" title={b.picking() ? "picking: click an element in the page (Escape cancels)" : "pick an element to send to the agent"} disabled={!b.opened()} onClick={() => void b.pick()}>
          <Icon name="cursor" />
        </button>
        <button type="button" class="ib" aria-label="screenshot to chat" title="attach a screenshot to your message" disabled={!b.opened()} onClick={() => void b.screenshotToChat()}>
          <Icon name="camera" />
        </button>
        <Show when={b.errors()}>
          <button type="button" class="pverr" title="console errors on this page" onClick={() => b.setMenu("console")}>
            {b.errors()} error{b.errors() === 1 ? "" : "s"}
          </button>
        </Show>
        <div class="pvm">
          <button type="button" class="ib" aria-label="browser settings" title="browser settings" aria-haspopup="true" aria-expanded={b.menu() === "settings"} onClick={() => b.setMenu(b.menu() === "settings" ? null : "settings")}>
            <Icon name="more" />
          </button>
          <Show when={b.menu() === "settings"}>
            <div class="pvpop right" role="menu">
              <button type="button" role="menuitem" disabled={!b.opened()} onClick={() => { menuOff(); void b.openExternal(b.url()).catch((e) => toast(String(e))); }}>
                open in default browser
              </button>
              <button type="button" role="menuitem" disabled={!b.opened()} onClick={() => { menuOff(); void navigator.clipboard?.writeText(b.url()).then(() => toast("Link copied")); }}>
                copy link
              </button>
              <button type="button" role="menuitem" disabled={!b.opened()} onClick={() => { menuOff(); void b.screenshotToChat(); }}>
                attach screenshot
              </button>
              <button type="button" role="menuitem" disabled={!b.opened() || !sid()} onClick={() => { menuOff(); void b.saveScreenshot(); }}>
                save screenshot
              </button>
              <button type="button" role="menuitem" onClick={() => { menuOff(); app.actions.setBottomTab("devserver"); app.actions.show("bottom", true); }}>
                show dev-server logs
              </button>
              <div class="pvsep" />
              <div class="pvh">keep cookies</div>
              <For each={[...COOKIE_MODES]}>
                {(m) => (
                  <button type="button" role="menuitemradio" aria-checked={app.settings().browser.cookies === m} onClick={() => { app.actions.setBrowser({ ...app.settings().browser, cookies: m }); toast(`Cookies: ${COOKIE_LABEL[m]}. Applies when the browser opens next`); menuOff(); }}>
                    {COOKIE_LABEL[m]}
                  </button>
                )}
              </For>
              <div class="pvsep" />
              <button type="button" role="menuitem" class="danger" onClick={() => { menuOff(); void clear(); }}>
                clear browsing data…
              </button>
              <button type="button" role="menuitem" onClick={() => { menuOff(); app.actions.openSettings("browser"); }}>
                Browser settings
              </button>
            </div>
          </Show>
        </div>
        <Show when={dev()?.running}>
          <button type="button" class="ib" aria-label="stop the dev server" title="stop the dev server" onClick={() => void b.stopDev(sid()!)}>
            <Icon name="stopsq" />
          </button>
        </Show>
      </form>
      <Show when={b.menu() === "console"}>
        <div class="pvcon" role="log" aria-label="console">
          <div class="pvconh">
            <span>console · {b.consoleLines().length} lines</span>
            <span class="sp" />
            <button class="lnkb" onClick={menuOff}>
              close
            </button>
          </div>
          <div class="pvconb">
            <For each={b.consoleLines().slice(-80)}>{(l) => <div class={`cl ${l.level}`}>{l.text}</div>}</For>
          </div>
        </div>
      </Show>
      <div class="pvhost" ref={host}>
        <Show when={!b.opened() || !b.visible()}>
          <div class="pvempty">
            <Show
              when={!b.opened()}
              fallback={<div class="pvcovered">{b.menu() ? "" : "The page shows again when this closes."}</div>}
            >
              <b>No page open</b>
              <span>Start the dev server and your app shows up here. Pick any element to send it to the agent.</span>
              <div class="row">
                <Show
                  when={dev()?.url}
                  fallback={
                    <button class="btn pri" disabled={!sid() || dev()?.running} onClick={() => void b.startDev(sid()!, false).then((r) => !r.ok && toast(r.text))}>
                      {dev()?.running ? "starting…" : "start dev server"}
                    </button>
                  }
                >
                  <button class="btn pri" onClick={() => void b.go(dev()!.url!)}>
                    open {dev()!.url!.replace(/^https?:\/\//, "")}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

// The editor's Browser tab: toolbar, the agent's banner, and the area the
// native browser webview is placed over (the page itself is a separate
// webview the core keeps on top of this element; nothing here renders it).

import { For, Show, createEffect, onCleanup, onMount, type JSX } from "solid-js";
import { openDevPage } from "../lib/browser";
import { addressOf, COOKIE_LABEL, COOKIE_MODES, VIEWPORTS, clipBoxes, inward, visibleBox } from "../lib/browsercfg";
import { confirmAction } from "../lib/dialog";
import { t, tn } from "../lib/i18n";
import { errText } from "../lib/errtext";
import { createTicker, reducedMotion } from "../lib/motion";
import { toast } from "../lib/toast";
import type { AppState } from "../state";
import { GLY } from "./chat/StatusLine";
import { Icon } from "./Icon";

export function BrowserView(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const b = app.browser;
  const sid = () => app.sessions.currentId();
  /** The dev server of this folder, from any session. */
  const server = () => (sid() ? b.devOf(sid()!) : null);
  const dev = () => server()?.state;
  let host!: HTMLDivElement;
  let addr!: HTMLInputElement;
  let scale = devicePixelRatio;
  /** Offset of the page inside this box, in whole pixels. */
  let inset = { x: 0, y: 0 };

  const measure = () => {
    if (!host) return;
    // The same box has another place on a screen with other scaling.
    if (scale !== devicePixelRatio) {
      scale = devicePixelRatio;
      void b.sync();
    }
    // Only what the panes around it show: the native webview would otherwise cover the chat.
    const own = host.getBoundingClientRect();
    const r = visibleBox(own, clipBoxes(host));
    const box = r ? inward(r, devicePixelRatio || 1) : null;
    if (box) inset = { x: box.x - own.left, y: box.y - own.top };
    b.setHost(box);
  };
  /** Keeps an open menu inside the editor column: when the wrapped toolbar puts its button near an edge, it moves over. */
  const fit = (el: HTMLElement) =>
    requestAnimationFrame(() => {
      const col = el.closest(".editor")?.getBoundingClientRect();
      if (!col) return;
      el.style.maxWidth = el.style.minWidth = "";
      if (col.width - 8 < el.offsetWidth) el.style.maxWidth = el.style.minWidth = `${col.width - 8}px`;
      const r = el.getBoundingClientRect();
      const dx = r.right > col.right - 4 ? col.right - 4 - r.right : r.left < col.left + 4 ? col.left + 4 - r.left : 0;
      el.style.transform = dx ? `translateX(${Math.round(dx)}px)` : "";
    });
  // Follow a sliding panel every frame, or the page covers it.
  let frame = 0;
  let until = 0;
  const step = (now: number) => {
    measure();
    frame = now < until ? requestAnimationFrame(step) : 0;
  };
  const onSlide = (e: TransitionEvent) => {
    if (!e.propertyName.startsWith("grid-template")) return;
    until = performance.now() + 600;
    frame ||= requestAnimationFrame(step);
  };
  onMount(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    addEventListener("resize", measure);
    document.addEventListener("transitionrun", onSlide);
    measure();
    onCleanup(() => {
      ro.disconnect();
      removeEventListener("resize", measure);
      document.removeEventListener("transitionrun", onSlide);
      cancelAnimationFrame(frame);
      b.setHost(null);
      b.setMenu(null);
      b.editAddress(false);
    });
  });
  // Finds moves without a transition.
  let poll: ReturnType<typeof setInterval> | undefined;
  createEffect(() => {
    clearInterval(poll);
    poll = b.opened() ? setInterval(measure, 500) : undefined;
  });
  onCleanup(() => clearInterval(poll));
  createEffect(() => {
    app.layout();
    queueMicrotask(measure);
  });

  const submit = (e: Event) => {
    e.preventDefault();
    const u = addressOf(b.address());
    if (!u) return toast(t("Type an address, like {example}", { example: "localhost:4317/login" }));
    // The next click selects the address again.
    addr.blur();
    void b.go(u).catch((err) => toast(errText(err)));
  };

  /** The first click selects the address, like other browsers. */
  let fresh = false;
  const onAddrUp = (e: PointerEvent & { currentTarget: HTMLInputElement }) => {
    const i = e.currentTarget;
    if (fresh && i.selectionStart === i.selectionEnd) i.select();
    fresh = false;
  };
  const onAddrKey = (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (e.key !== "Escape") return;
    // Stops the key here, so it does not stop the agent.
    e.preventDefault();
    b.resetAddress();
    e.currentTarget.select();
  };

  const menuOff = () => b.setMenu(null);
  const toggle = (m: string) => b.setMenu(b.menu() === m ? null : m);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !(b.menu() || b.picking())) return;
    e.stopPropagation();
    if (b.menu()) menuOff();
    else void b.pick();
  };
  onMount(() => document.addEventListener("keydown", onKey, true));
  onCleanup(() => document.removeEventListener("keydown", onKey, true));

  const viewportLabel = () => t(VIEWPORTS.find((v) => v.id === app.settings().browser.viewport)?.label ?? "Responsive");

  const clear = async () => {
    if (!(await confirmAction(t("Clear browsing data?"), t("Cookies, storage and the cache of NovaCode's browser are deleted. Sites you are signed in to will ask again."), t("continue"), true))) return;
    if (!(await confirmAction(t("Delete it now?"), t("This cannot be undone."), t("clear browsing data"), true))) return;
    await b.clearData().then(() => toast(t("Browsing data cleared")), (e) => toast(errText(e)));
  };

  const loading = () => b.here() && b.busy();
  const tick = createTicker(110, () => loading() && !reducedMotion());
  /** Compact density scales the app, not the page. */
  const zoom = () => (host.clientWidth ? host.getBoundingClientRect().width / host.clientWidth : 1);

  return (
    <div class="bview">
      <Show when={b.agent() || b.takeover()}>
        <div class="pvagent" classList={{ mine: b.takeover() }} role="status">
          <span class="dotw" aria-hidden="true" />
          <span class="pvat">{b.takeover() ? t("You have the browser. NovaCode waits for you.") : t("NovaCode is using the browser: {action}", { action: b.agent()!.label })}</span>
          <span class="sp" />
          <Show when={b.takeover()} fallback={<button class="btn" onClick={() => b.takeOver()}>{t("take over")}</button>}>
            <button class="btn pri" onClick={() => b.handBack()}>
              {t("hand back")}
            </button>
          </Show>
          <button class="btn" onClick={() => b.stop()}>
            {t("stop")}
          </button>
        </div>
      </Show>
      <form class="pvbar" onSubmit={submit}>
        <button type="button" class="ib" aria-label={t("back")} data-tip={t("back")} disabled={!b.here() || !b.history().back} onClick={() => void b.back()}>
          <Icon name="back" />
        </button>
        <button type="button" class="ib" aria-label={t("forward")} data-tip={t("forward")} disabled={!b.here() || !b.history().forward} onClick={() => void b.forward()}>
          <Icon name="fwd" />
        </button>
        <Show
          when={loading()}
          fallback={
            <button type="button" class="ib" aria-label={t("reload")} data-tip={t("reload")} disabled={!b.here()} onClick={() => void b.reload()}>
              <Icon name="refresh" />
            </button>
          }
        >
          <button type="button" class="ib" aria-label={t("stop loading")} data-tip={t("stop loading")} onClick={() => void b.stopLoad()}>
            <Icon name="close" />
          </button>
        </Show>
        <label class="sr" for="pvaddr">
          {t("Address")}
        </label>
        <div class="pvaw">
          <input
            id="pvaddr"
            ref={addr}
            class="pvaddr"
            value={b.address()}
            onInput={(e) => b.setAddress(e.currentTarget.value)}
            onFocus={() => {
              fresh = true;
              b.editAddress(true);
            }}
            onBlur={() => b.editAddress(false)}
            onPointerUp={onAddrUp}
            onKeyDown={onAddrKey}
            placeholder="localhost:4317/login"
            autocomplete="off"
            spellcheck={false}
          />
          <Show when={loading()}>
            <span class="pvload" role="status" aria-label={t("loading")}>
              {GLY.read[tick() % GLY.read.length]}
            </span>
          </Show>
        </div>
        <Show when={b.ownerLabel()}>
          <span class="pvowner" style={{ color: "var(--dim)", "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis", "min-width": "0" }}>{b.ownerLabel()}</span>
        </Show>
        <div class="pvm">
          <button type="button" class="csel" aria-haspopup="true" aria-expanded={b.menu() === "viewport"} data-tip={t("viewport")} onClick={() => toggle("viewport")}>
            {viewportLabel()} <Icon name="chev" size={12} />
          </button>
          <Show when={b.menu() === "viewport"}>
            <div class="pvpop" role="menu" ref={fit}>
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
                    {t(v.label)}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
        <button type="button" class="ib" aria-pressed={b.picking()} aria-label={t("pick an element")} data-tip={b.picking() ? t("picking: click an element in the page (Escape cancels)") : t("pick an element to send to the agent")} disabled={!b.here()} onClick={() => void b.pick().catch((e) => toast(errText(e)))}>
          <Icon name="cursor" />
        </button>
        <button type="button" class="ib" aria-label={t("screenshot to chat")} data-tip={t("attach a screenshot to your message")} disabled={!b.here()} onClick={() => void b.screenshotToChat()}>
          <Icon name="camera" />
        </button>
        <Show when={b.here() && b.errors()}>
          <button type="button" class="pverr" data-tip={t("console errors on this page")} aria-expanded={b.menu() === "console"} onClick={() => toggle("console")}>
            {tn(b.errors(), "{n} error", "{n} errors")}
          </button>
        </Show>
        <div class="pvm">
          <button type="button" class="ib" aria-label={t("browser settings")} data-tip={t("browser settings")} aria-haspopup="true" aria-expanded={b.menu() === "settings"} onClick={() => toggle("settings")}>
            <Icon name="more" />
          </button>
          <Show when={b.menu() === "settings"}>
            <div class="pvpop right" role="menu" ref={fit}>
              <button type="button" role="menuitem" disabled={!b.here()} onClick={() => { menuOff(); void b.openExternal(b.url()).catch((e) => toast(errText(e))); }}>
                {t("open in default browser")}
              </button>
              <button type="button" role="menuitem" disabled={!b.here()} onClick={() => { menuOff(); void navigator.clipboard?.writeText(b.url()).then(() => toast(t("Link copied"))); }}>
                {t("copy link")}
              </button>
              <button type="button" role="menuitem" disabled={!b.here()} onClick={() => { menuOff(); void b.screenshotToChat(); }}>
                {t("attach screenshot")}
              </button>
              <button type="button" role="menuitem" disabled={!b.here() || !sid()} onClick={() => { menuOff(); void b.saveScreenshot(); }}>
                {t("save screenshot")}
              </button>
              <button type="button" role="menuitem" disabled={!b.here()} onClick={() => b.setMenu("console")}>
                {t("show the console")}
              </button>
              <button type="button" role="menuitem" onClick={() => { menuOff(); app.actions.setBottomTab("devserver"); app.actions.show("bottom", true); }}>
                {t("show dev-server logs")}
              </button>
              <div class="pvsep" />
              <div class="pvh">{t("keep cookies")}</div>
              <For each={[...COOKIE_MODES]}>
                {(m) => (
                  <button type="button" role="menuitemradio" aria-checked={app.settings().browser.cookies === m} onClick={() => { app.actions.setBrowser({ ...app.settings().browser, cookies: m }); toast(t("Cookies: {mode}. Applies when the browser opens next", { mode: t(COOKIE_LABEL[m]) })); menuOff(); }}>
                    {t(COOKIE_LABEL[m])}
                  </button>
                )}
              </For>
              <div class="pvsep" />
              <button type="button" role="menuitem" class="danger" onClick={() => { menuOff(); void clear(); }}>
                {t("clear browsing data…")}
              </button>
              <button type="button" role="menuitem" onClick={() => { menuOff(); app.actions.openSettings("browser"); }}>
                {t("Browser settings")}
              </button>
            </div>
          </Show>
        </div>
        <Show when={dev()?.running}>
          <button type="button" class="ib" aria-label={t("stop the dev server")} data-tip={t("stop the dev server")} onClick={() => void b.stopDev(server()!.sid)}>
            <Icon name="stopsq" />
          </button>
        </Show>
      </form>
      <Show when={b.menu() === "console"}>
        <div class="pvcon" role="log" aria-label={t("console")}>
          <div class="pvconh">
            <span>{tn(b.consoleLines().length, "console · {n} line", "console · {n} lines")}</span>
            <span class="sp" />
            <button class="lnkb" onClick={menuOff}>
              {t("close")}
            </button>
          </div>
          <div class="pvconb">
            <For each={b.consoleLines().slice(-80)}>{(l) => <div class={`cl ${l.level}`}>{l.text}</div>}</For>
          </div>
        </div>
      </Show>
      <div class="pvhost" ref={host}>
        <Show when={!b.visible()}>
          <div class="pvempty">
            <Show
              when={!b.here()}
              fallback={<div class="pvcovered">{b.menu() ? "" : t("The page shows again when this closes.")}</div>}
            >
              <b>{t("No page open")}</b>
              <span>{b.pageOf() ? t("The browser has a page of {project} open. A page you open here takes its place.", { project: b.pageOf()! }) : t("Start the dev server and your app shows up here. Pick any element to send it to the agent.")}</span>
              <div class="row">
                <Show
                  when={dev()?.url}
                  fallback={
                    <button class="btn pri" disabled={!sid() || dev()?.running} onClick={() => void b.startDev(sid()!, false).then((r) => !r.ok && toast(r.text))}>
                      {dev()?.running ? t("starting…") : t("start dev server")}
                    </button>
                  }
                >
                  <button class="btn pri" onClick={() => void openDevPage(b, dev()!.url!, toast)}>
                    {t("open {url}", { url: dev()!.url!.replace(/^https?:\/\//, "") })}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
        {/* The picture stays below the page until it is gone, so nothing blinks. */}
        <Show when={b.frozen()}>{(f) => <img class="pvfrozen" src={f().src} alt="" style={{ left: `${(inset.x + f().x) / zoom()}px`, top: `${inset.y / zoom()}px`, width: `${f().w / zoom()}px` }} />}</Show>
      </div>
    </div>
  );
}

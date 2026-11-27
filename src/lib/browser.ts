// The built-in browser, UI side: the webview's place on screen, the toolbar's
// actions, the agent's browser calls (site permission, take over, stop, the
// visible cursor), the element picker, screenshots and per-session dev servers.

import { createSignal } from "solid-js";
import type { AgentEvent, BrowserOp, Envelope } from "../../sidecar/protocol.ts";
import { stepLabel } from "../../sidecar/browsertools.ts";
import { isLocalOrigin, originOf, siteVerdict, VIEWPORTS, type BrowserSettings, type Viewport } from "./browsercfg";
import { centerJs, CURSOR_HIDE_JS, cursorJs, focusJs, hasTextJs, keyEvents, PAGE_INFO_JS, PICK_CANCEL_JS, PICK_POLL_JS, PICK_START_JS, SNAPSHOT_JS } from "./pagejs";

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BrowserApi {
  open(url: string, b: Bounds, cookies: string): Promise<void>;
  place(b: Bounds, visible: boolean): Promise<void>;
  close(): Promise<void>;
  cdp(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  screenshot(sid: string, clip?: { x: number; y: number; width: number; height: number; scale: number } | null): Promise<{ file: string; url: string }>;
  shotRead(file: string): Promise<string>;
  openExternal(url: string): Promise<void>;
  clearData(): Promise<void>;
  testExternal(): Promise<string | null>;
  events(cb: (e: Record<string, unknown>) => void): Promise<void>;
  devStart(sid: string, cwd: string, command: string, vars: Record<string, string>, cb: (e: Record<string, unknown>) => void, env?: { id: string; secrets: string[] }): Promise<void>;
  devStop(sid: string): Promise<void>;
  /** Sessions whose dev server the core still runs (after the window reloaded). */
  devRunning?(): Promise<string[]>;
}

export interface BrowserAnswer {
  ok: boolean;
  text: string;
  page?: { origin: string; text: string };
}

export interface Extra {
  id: string;
  label: string;
  text: string;
  image?: string;
}

export interface BrowserDeps {
  api: BrowserApi;
  settings: () => BrowserSettings;
  setSettings: (s: BrowserSettings) => void;
  /** Sends the answer to a browser call back to the sidecar. */
  answer: (sid: string, id: string, a: BrowserAnswer) => Promise<void>;
  /** Puts an event in a session's thread (screenshot and site cards). */
  inject: (sid: string, e: AgentEvent) => void;
  /** Adds a chip to the composer of the session on screen. */
  addExtra: (x: Extra) => void;
  currentSid: () => string | null;
  /** A session's title, for "Browser busy with …". */
  titleOf?: (sid: string) => string;
  /** The folder, dev command and variables for a session's dev server. */
  devFor: (sid: string) => Promise<{ cwd: string; command: string; vars: Record<string, string>; envId?: string; secrets?: string[] } | null>;
  showTab: () => void;
  showDevLogs: () => void;
  toast: (s: string) => void;
  /** Overlays (settings, palette, dialogs, menus) the native webview would cover. */
  covered: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ConsoleLine {
  level: "log" | "info" | "warn" | "error" | "debug";
  text: string;
  at: number;
}

export interface DevState {
  running: boolean;
  lines: { stream: string; line: string }[];
  url: string | null;
}

const PRESS_BEFORE = 420;

/** The value inside a Runtime.evaluate answer (our scripts return JSON strings). */
function evalValue<T>(r: Record<string, unknown>): T | null {
  const res = (r.result ?? {}) as { value?: unknown };
  const ex = r.exceptionDetails as { text?: string } | undefined;
  if (ex) throw new Error(ex.text ?? "the page script failed");
  return typeof res.value === "string" ? (JSON.parse(res.value) as T) : null;
}

export function createBrowser(d: BrowserDeps) {
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = d.now ?? (() => Date.now());

  const [opened, setOpened] = createSignal(false);
  const [url, setUrl] = createSignal("");
  const [title, setTitle] = createSignal("");
  const [address, setAddress] = createSignal("");
  const [host, setHost] = createSignal<Bounds | null>(null);
  const [consoleLines, setConsole] = createSignal<ConsoleLine[]>([]);
  const [errors, setErrors] = createSignal(0);
  const [agent, setAgent] = createSignal<{ sid: string; label: string } | null>(null);
  const [takeover, setTakeover] = createSignal(false);
  const [picking, setPicking] = createSignal(false);
  const [menu, setMenu] = createSignal<string | null>(null);
  const [dev, setDev] = createSignal<Record<string, DevState>>({});
  const [lightbox, setLightbox] = createSignal<string | null>(null);
  /** The session driving the browser; another session's calls wait for it. */
  const [owner, setOwner] = createSignal<string | null>(null);
  let freed: (() => void)[] = [];
  const [testExternal, setTestExternal] = createSignal<string | null>(null);
  const stopped = new Set<string>();
  /** Origins the user allowed once, per session, for the current run. */
  const onceAllowed = new Map<string, Set<string>>();
  const siteWaits = new Map<string, (d: "once" | "always" | "block") => void>();
  let resume: (() => void)[] = [];
  let agentTimer: ReturnType<typeof setTimeout> | undefined;
  let listening = false;

  void d.api.testExternal().then(setTestExternal).catch(() => {});
  // Dev servers keep running in the core when the window reloads: show them, so they can be stopped.
  void d.api.devRunning?.().then((sids) => {
    for (const sid of sids) setDev((m) => (m[sid] ? m : { ...m, [sid]: { running: true, lines: [{ stream: "sys", line: "running since before this window loaded; stop it to see new output" }], url: null } }));
  }).catch(() => {});

  /** Where the webview goes: the tab's area, narrowed to the viewport preset. */
  function bounds(): Bounds | null {
    const h = host();
    if (!h) return null;
    const vp = VIEWPORTS.find((v) => v.id === d.settings().viewport) ?? VIEWPORTS[0];
    const w = vp.width && vp.width < h.w ? vp.width : h.w;
    return { x: h.x + Math.round((h.w - w) / 2), y: h.y, w, h: h.h };
  }

  const visible = () => opened() && !!host() && !d.covered() && !menu() && !lightbox();

  /** Keeps the native webview over the tab, or hidden when something covers it. */
  async function sync() {
    const b = bounds();
    if (!opened()) return;
    await d.api.place(b ?? { x: 0, y: 0, w: 1, h: 1 }, visible() && !!b).catch(() => {});
  }

  async function listen() {
    if (listening) return;
    listening = true;
    await d.api.events(onEvent).catch(() => (listening = false));
  }

  function pushConsole(level: ConsoleLine["level"], text: string) {
    setConsole((l) => [...l.slice(-199), { level, text: text.slice(0, 2000), at: now() }]);
    if (level === "error") setErrors((n) => n + 1);
  }

  function onEvent(e: Record<string, unknown>) {
    if (e.kind === "newWindow" && typeof e.url === "string") {
      if (d.settings().openLinks === "default") void d.api.openExternal(e.url).catch(() => {});
      else void go(e.url);
      return;
    }
    if (e.kind !== "cdp") return;
    const p = (e.params ?? {}) as Record<string, unknown>;
    switch (e.method) {
      case "Runtime.consoleAPICalled": {
        const args = (p.args as { value?: unknown; description?: string }[] | undefined) ?? [];
        const text = args.map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? ""))).join(" ");
        const t = String(p.type ?? "log");
        pushConsole(t === "error" || t === "assert" ? "error" : t === "warning" ? "warn" : t === "info" ? "info" : t === "debug" ? "debug" : "log", text);
        break;
      }
      case "Runtime.exceptionThrown": {
        const x = (p.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
        pushConsole("error", x.exception?.description ?? x.text ?? "Uncaught error");
        break;
      }
      case "Page.frameNavigated": {
        const f = (p.frame ?? {}) as { parentId?: string; url?: string };
        if (!f.parentId && f.url) {
          setUrl(f.url);
          setAddress(f.url);
          setErrors(0);
        }
        break;
      }
      case "Page.loadEventFired":
        void info();
        break;
    }
  }

  async function info() {
    try {
      const r = evalValue<{ url: string; title: string; ready: string }>(await d.api.cdp("Runtime.evaluate", { expression: PAGE_INFO_JS, returnByValue: true }));
      if (r) {
        setUrl(r.url);
        setTitle(r.title);
        if (!address() || address() === url()) setAddress(r.url);
      }
      return r;
    } catch {
      return null;
    }
  }

  async function evalJs<T>(expr: string): Promise<T | null> {
    return evalValue<T>(await d.api.cdp("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: false }));
  }

  /** Opens `target` in the browser (the tab is brought up first). */
  async function go(target: string) {
    d.showTab();
    for (let i = 0; i < 20 && !host(); i++) await sleep(50);
    const b = bounds() ?? { x: 0, y: 0, w: 800, h: 600 };
    await listen();
    await d.api.open(target, b, d.settings().cookies);
    setOpened(true);
    setUrl(target);
    setAddress(target);
    setErrors(0);
    await sync();
    await settle();
  }

  /** Waits for the page to finish loading (a few quiet polls), up to `ms`. */
  async function settle(ms = 8000) {
    const end = now() + ms;
    let quiet = 0;
    while (now() < end) {
      await sleep(200);
      const r = await info();
      if (r?.ready === "complete") {
        if (++quiet >= 2) return true;
      } else quiet = 0;
    }
    return false;
  }

  async function back() {
    await evalJs("JSON.stringify(history.back() ?? true)").catch(() => {});
    await settle(4000);
  }
  async function forward() {
    await evalJs("JSON.stringify(history.forward() ?? true)").catch(() => {});
    await settle(4000);
  }
  async function reload() {
    await d.api.cdp("Page.reload", {}).catch(() => {});
    setErrors(0);
    await settle(6000);
  }

  async function mouseClick(x: number, y: number) {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await d.api.cdp("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }

  async function pressKey(key: string): Promise<boolean> {
    const ev = keyEvents(key);
    if (!ev) return false;
    for (const k of ev) {
      await d.api.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...k });
      await d.api.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
    }
    return true;
  }

  const origin = () => originOf(url()) ?? "about:blank";

  // ── the agent's calls ───────────────────────────────────────

  /** A waiting state in the session's status line (a hold names its own wait). */
  const hold = (sid: string, kind: "hold" | "approve" | "browse", target: string) => d.inject(sid, { t: "status", kind, target });

  /** Waits while the user has the browser; false if they stopped it meanwhile. */
  async function waitHandBack(sid: string): Promise<boolean> {
    if (takeover() && !stopped.has(sid)) hold(sid, "hold", "Waiting for you to hand back the browser");
    while (takeover() && !stopped.has(sid)) await new Promise<void>((r) => resume.push(r));
    return !stopped.has(sid);
  }

  /** The browser belongs to one session at a time; others wait until it is free. */
  async function claim(sid: string) {
    if (owner() && owner() !== sid) hold(sid, "hold", `Browser busy with ${d.titleOf?.(owner()!) ?? "another session"}`);
    while (owner() && owner() !== sid) await new Promise<void>((r) => freed.push(r));
    setOwner(sid);
  }
  function release(sid: string) {
    if (owner() !== sid) return;
    setOwner(null);
    const f = freed;
    freed = [];
    f.forEach((x) => x());
  }

  async function askSite(sid: string, o: string): Promise<"once" | "always" | "block"> {
    const id = `site-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const p = new Promise<"once" | "always" | "block">((r) => siteWaits.set(id, r));
    d.inject(sid, { t: "site", id, origin: o });
    hold(sid, "approve", o);
    const decision = await p;
    d.inject(sid, { t: "site", id, origin: o, decision });
    hold(sid, "browse", o);
    if (decision !== "once") d.setSettings({ ...d.settings(), sites: { ...d.settings().sites, [o]: decision === "always" ? "allow" : "block" } });
    return decision;
  }

  /** The user answered a site card. */
  function decideSite(id: string, decision: "once" | "always" | "block") {
    siteWaits.get(id)?.(decision);
    siteWaits.delete(id);
  }

  /**
   * The site rule for an origin, asking first when needed. Applies to every
   * page call: a click, a form or a redirect can land on another site.
   */
  async function gate(sid: string, target: string): Promise<"allow" | "block"> {
    const o = originOf(target);
    if (!o) return "block";
    let v = siteVerdict(target, d.settings(), testExternal());
    if (v === "ask" && onceAllowed.get(sid)?.has(o)) v = "allow";
    if (v === "ask") {
      const decision = await askSite(sid, o);
      if (decision === "once") onceAllowed.set(sid, new Set([...(onceAllowed.get(sid) ?? []), o]));
      v = decision === "block" ? "block" : "allow";
    }
    return v;
  }

  async function run(sid: string, op: BrowserOp, a: Record<string, unknown>): Promise<BrowserAnswer> {
    const s = (k: string) => String(a[k] ?? "");
    const need = async () => {
      if (!opened()) throw new Error("No page is open. Use browser_navigate first.");
      const here = url();
      if (here && here !== "about:blank" && (await gate(sid, here)) === "block") throw new Error(`The user blocked ${originOf(here) ?? here}, where the page is now. Do not use it; tell the user what you wanted to check there.`);
    };
    switch (op) {
      case "dev_server_start":
        return startDev(sid, true);
      case "browser_navigate": {
        const target = s("url");
        const o = originOf(target);
        if (!o) return { ok: false, text: `${target} is not an http(s) address.` };
        const v = await gate(sid, target);
        if (v === "block") return { ok: false, text: `The user blocked ${o}. Do not open it again; tell the user what you wanted to check there.` };
        await go(target);
        const i = await info();
        // The title is the page's own text: it goes inside the untrusted fence.
        return { ok: true, text: `Opened ${i?.url ?? target}.`, page: { origin: originOf(i?.url ?? target) ?? o, text: `title: ${i?.title ?? ""}` } };
      }
      case "browser_snapshot": {
        await need();
        const r = await evalJs<{ url: string; title: string; lines: string[] }>(SNAPSHOT_JS);
        if (!r) return { ok: false, text: "The page did not answer." };
        return { ok: true, text: `Snapshot of ${r.url}: ${r.lines.length} lines. Use the refs with browser_click and browser_type.`, page: { origin: originOf(r.url) ?? origin(), text: [`title: ${r.title}`, ...r.lines].join("\n") } };
      }
      case "browser_click": {
        await need();
        const c = await evalJs<{ x: number; y: number; label: string }>(centerJs(s("ref")));
        if (!c) return { ok: false, text: `No element ${s("ref")} on the page. Take a new snapshot.` };
        await evalJs(cursorJs(c.x, c.y, "", true)).catch(() => {});
        await sleep(PRESS_BEFORE);
        await mouseClick(c.x, c.y);
        await sleep(250);
        await settle(5000);
        return { ok: true, text: `Clicked ${s("ref")}. The page is now ${url()}.`, page: { origin: origin(), text: `clicked element: ${c.label}` } };
      }
      case "browser_type": {
        await need();
        const c = await evalJs<{ x: number; y: number; type: string }>(centerJs(s("ref")));
        if (!c) return { ok: false, text: `No element ${s("ref")} on the page. Take a new snapshot.` };
        const secret = c.type === "password";
        // Credentials only ever go to sites on this computer.
        if (secret && !isLocalOrigin(origin(), testExternal())) return { ok: false, text: "NovaCode does not type into password fields on sites that are not on this computer. Ask the user to sign in themselves." };
        await evalJs(cursorJs(c.x, c.y, secret ? "typing ••••" : `typing “${s("text").slice(0, 24)}”`, true)).catch(() => {});
        await sleep(PRESS_BEFORE);
        await mouseClick(c.x, c.y);
        await evalJs(focusJs(s("ref")));
        await d.api.cdp("Input.insertText", { text: s("text") });
        if (a.submit) {
          await pressKey("Enter");
          await sleep(250);
          await settle(5000);
        }
        return { ok: true, text: `Typed ${s("text").length} characters into ${s("ref")}${a.submit ? " and pressed Enter" : ""}. The page is now ${url()}.` };
      }
      case "browser_press": {
        await need();
        if (!(await pressKey(s("key")))) return { ok: false, text: `Unknown key ${s("key")}. Use Enter, Tab, Escape, Backspace, Space or the arrow keys.` };
        await sleep(200);
        await settle(3000);
        return { ok: true, text: `Pressed ${s("key")}.` };
      }
      case "browser_scroll": {
        await need();
        const dir = s("direction") === "up" ? -1 : 1;
        await evalJs(`JSON.stringify(window.scrollBy(0, ${dir} * Math.round(innerHeight * 0.8)) ?? true)`);
        return { ok: true, text: `Scrolled ${dir < 0 ? "up" : "down"}.` };
      }
      case "browser_wait_for": {
        await need();
        const ms = Math.min(30_000, Math.max(250, Number(a.timeout_ms) || 5000));
        const end = now() + ms;
        while (now() < end) {
          if (await evalJs<boolean>(hasTextJs(s("text"))).catch(() => false)) return { ok: true, text: `Found “${s("text")}” on ${url()}.` };
          await sleep(250);
        }
        return { ok: false, text: `Timed out after ${ms} ms waiting for “${s("text")}” on ${url()}.` };
      }
      case "browser_screenshot": {
        await need();
        await evalJs(CURSOR_HIDE_JS).catch(() => {});
        const shot = await d.api.screenshot(sid, null);
        d.inject(sid, { t: "shot", id: `shot-${shot.file}`, file: shot.file, caption: s("caption").slice(0, 200), url: url() });
        return { ok: true, text: `Posted the screenshot of ${url()} in the chat.` };
      }
      case "browser_console": {
        const lines = consoleLines().slice(-30);
        return { ok: true, text: `${lines.length} recent console lines, ${errors()} errors since the page loaded.`, page: { origin: origin(), text: lines.map((l) => `[${l.level}] ${l.text}`).join("\n") || "(empty)" } };
      }
    }
    return { ok: false, text: `Unknown browser tool ${op}.` };
  }

  /** One browser call from the agent: answered whatever happens. */
  async function handle(e: Envelope<Extract<AgentEvent, { t: "browser_call" }>>) {
    const sid = e.sid;
    let res: BrowserAnswer;
    if (!d.settings().enabled) res = { ok: false, text: "The browser is turned off in Settings › Browser." };
    else if (stopped.has(sid) || (await claim(sid), !(await waitHandBack(sid)))) res = { ok: false, text: "The user stopped the browser for this run. Do not use the browser tools again in this run; carry on without them." };
    else {
      hold(sid, "browse", stepLabel(e.op, e.args));
      clearTimeout(agentTimer);
      setAgent({ sid, label: stepLabel(e.op, e.args) });
      try {
        res = await run(sid, e.op, e.args);
      } catch (err) {
        res = { ok: false, text: err instanceof Error ? err.message : String(err) };
      }
      agentTimer = setTimeout(() => setAgent(null), 2500);
    }
    await d.answer(sid, e.id, res).catch(() => {});
  }

  /** The agent's run ended: its stop and the banner are over. */
  function runEnded(sid: string) {
    release(sid);
    stopped.delete(sid);
    onceAllowed.delete(sid);
    if (agent()?.sid === sid) {
      setAgent(null);
      void evalJs(CURSOR_HIDE_JS).catch(() => {});
    }
  }

  function takeOver() {
    setTakeover(true);
    void evalJs(CURSOR_HIDE_JS).catch(() => {});
  }
  function handBack() {
    setTakeover(false);
    const r = resume;
    resume = [];
    r.forEach((f) => f());
  }
  function stop() {
    const a = agent();
    if (a) stopped.add(a.sid);
    if (a) release(a.sid);
    else for (const sid of Object.keys(dev())) stopped.add(sid);
    handBack();
    setAgent(null);
    void evalJs(CURSOR_HIDE_JS).catch(() => {});
  }

  // ── dev servers ─────────────────────────────────────────────

  function patchDev(sid: string, f: (s: DevState) => DevState) {
    setDev((m) => ({ ...m, [sid]: f(m[sid] ?? { running: false, lines: [], url: null }) }));
  }

  async function startDev(sid: string, wait: boolean): Promise<BrowserAnswer> {
    const cur = dev()[sid];
    if (cur?.running && cur.url) return { ok: true, text: `The dev server is running at ${cur.url}` };
    const cfg = await d.devFor(sid);
    if (!cfg?.command) return { ok: false, text: "This session's environment has no dev-server command. Set one in Settings › Environments." };
    patchDev(sid, () => ({ running: true, lines: [{ stream: "sys", line: `$ ${cfg.command}` }], url: null }));
    await d.api.devStart(sid, cfg.cwd, cfg.command, cfg.vars, (e) => {
      if (e.exit) {
        patchDev(sid, (s) => ({ ...s, running: false, lines: [...s.lines, { stream: "sys", line: "the dev server stopped" }] }));
        return;
      }
      patchDev(sid, (s) => ({ ...s, lines: [...s.lines.slice(-999), { stream: String(e.stream), line: String(e.line) }], url: s.url ?? (typeof e.url === "string" ? e.url : null) }));
    }, cfg.envId ? { id: cfg.envId, secrets: cfg.secrets ?? [] } : undefined);
    if (!wait) return { ok: true, text: "Starting the dev server." };
    for (let i = 0; i < 100; i++) {
      const s = dev()[sid];
      if (s?.url) return { ok: true, text: `The dev server is running at ${s.url}` };
      if (s && !s.running) break;
      await sleep(200);
    }
    const tail = (dev()[sid]?.lines ?? []).slice(-8).map((l) => l.line).join("\n");
    return { ok: false, text: `The dev server did not print an address within 20 s.`, page: { origin: "dev server output", text: tail || "(no output)" } };
  }

  async function stopDev(sid: string) {
    await d.api.devStop(sid).catch(() => {});
    patchDev(sid, (s) => ({ ...s, running: false }));
  }

  // ── the user's tools ────────────────────────────────────────

  async function screenshotToChat() {
    const sid = d.currentSid();
    if (!sid || !opened()) return d.toast("Open a page first");
    const shot = await d.api.screenshot(sid, null);
    d.addExtra({ id: shot.file, label: `screenshot · ${(originOf(url()) ?? url()).replace(/^https?:\/\//, "")}`, text: `A screenshot of ${url()} (“${title()}”), saved by NovaCode as ${shot.file}.`, image: shot.file });
    d.toast("Screenshot attached to your message");
  }

  async function saveScreenshot() {
    const sid = d.currentSid();
    if (!sid || !opened()) return d.toast("Open a page first");
    const shot = await d.api.screenshot(sid, null);
    d.toast(`Screenshot saved in NovaCode's data folder: shots/${shot.file}`);
  }

  async function pick() {
    const sid = d.currentSid();
    if (!sid || !opened()) return d.toast("Open a page first");
    if (picking()) {
      await evalJs(PICK_CANCEL_JS).catch(() => {});
      setPicking(false);
      return;
    }
    setPicking(true);
    await evalJs(PICK_START_JS);
    try {
      for (let i = 0; i < 600 && picking(); i++) {
        await sleep(200);
        const p = await evalJs<{ cancelled?: boolean; selector: string; html: string; text: string; rect: { x: number; y: number; width: number; height: number }; url: string }>(PICK_POLL_JS).catch(() => null);
        if (!p) continue;
        if (p.cancelled) return;
        const pad = 6;
        const clip = { x: Math.max(0, p.rect.x - pad), y: Math.max(0, p.rect.y - pad), width: Math.max(4, p.rect.width + pad * 2), height: Math.max(4, p.rect.height + pad * 2), scale: 1 };
        const shot = await d.api.screenshot(sid, clip).catch(() => null);
        d.addExtra({
          id: `pick-${now()}`,
          label: p.selector.length > 40 ? "…" + p.selector.slice(-39) : p.selector,
          text: `An element the user picked on ${p.url}:\nselector: ${p.selector}\n${p.text ? `text: ${p.text}\n` : ""}outer HTML: ${p.html}${shot ? `\nscreenshot: ${shot.file}` : ""}`,
          image: shot?.file,
        });
        return;
      }
    } finally {
      setPicking(false);
    }
  }

  async function clearData() {
    await d.api.clearData();
    setOpened(false);
    setUrl("");
    setTitle("");
    setAddress("");
    setConsole([]);
    setErrors(0);
  }

  return {
    opened,
    url,
    title,
    address,
    setAddress,
    host,
    setHost: (b: Bounds | null) => {
      setHost(b);
      void sync();
    },
    sync,
    visible,
    consoleLines,
    errors,
    agent,
    owner,
    takeover,
    picking,
    menu,
    setMenu: (m: string | null) => {
      setMenu(m);
      void sync();
    },
    dev,
    lightbox,
    setLightbox,
    testExternal,
    go,
    back,
    forward,
    reload,
    handle,
    runEnded,
    decideSite,
    takeOver,
    handBack,
    stop,
    startDev,
    stopDev,
    screenshotToChat,
    saveScreenshot,
    pick,
    clearData,
    setViewport: (v: Viewport) => {
      d.setSettings({ ...d.settings(), viewport: v });
      void sync();
    },
    shotRead: (file: string) => d.api.shotRead(file),
    openExternal: (u: string) => d.api.openExternal(u),
  };
}

export type BrowserStore = ReturnType<typeof createBrowser>;

// The built-in browser, UI side: the webview's place on screen, the toolbar's
// actions, the agent's browser calls (site permission, take over, stop, the
// visible cursor), the element picker, screenshots and per-session dev servers.

import { createSignal } from "solid-js";
import type { AgentEvent, Approvals, BrowserOp, Envelope, ImageRef } from "../../sidecar/protocol.ts";
import { stepLabel } from "../../sidecar/browsertools.ts";
import { isLocalOrigin, originOf, siteVerdict, VIEWPORTS, type BrowserSettings, type Viewport } from "./browsercfg";
import { errText } from "./errtext";
import { t } from "./i18n";
import { shotRef } from "./images";
import { centerJs, CURSOR_HIDE_JS, cursorJs, FOCUSED_FIELD_JS, focusJs, hasTextJs, isPasteCombo, keyEvents, NEW_OVERLAYS_JS, OVERLAY_MARK_JS, PAGE_INFO_JS, PICK_CANCEL_JS, PICK_POLL_JS, PICK_START_JS, SNAPSHOT_JS } from "./pagejs";

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Far enough that a window resize, which Tauri scales by position, keeps a parked page off screen. */
export const PARK_X = -100000;
/** A page not on screen: parked at the same size, never hidden or zero-sized, so it keeps rendering. */
export const parked = (b: Bounds): Bounds => ({ ...b, x: PARK_X });

/** Where the page's webview goes and whether it is shown: over the tab, else parked at the tab's last size. */
export function placement(box: Bounds | null, last: Bounds, shown: boolean): { b: Bounds; shown: boolean } {
  if (shown && box) return { b: box, shown: true };
  return { b: parked(box ?? last), shown: false };
}

export interface BrowserApi {
  open(url: string, b: Bounds, cookies: string): Promise<void>;
  /** Moves the page; `shown` false parks it off screen (the core never hides it). */
  place(b: Bounds, shown: boolean): Promise<void>;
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
  /** Dev servers the core still runs (after the window reloaded). */
  devRunning?(): Promise<RunningDevServer[]>;
}

export interface RunningDevServer {
  sid: string;
  cwd: string;
  url: string | null;
}

export interface BrowserAnswer {
  ok: boolean;
  text: string;
  page?: { origin: string; text: string };
  /** browser_screenshot: the saved picture, which the engine shows the model. */
  image?: ImageRef;
}

/** Widest screenshot the model gets, in pixels: readable, and a few thousand tokens at most. */
const SHOT_MAX_W = 1280;

/** How long a call waits for the browser while another session has it. A run can last hours, and the agent reads no message while a call waits. */
const BUSY_WAIT_MS = 60_000;

/** Page.getLayoutMetrics, the parts a capture clip needs. */
type Metrics = { cssVisualViewport?: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }; visualViewport?: { clientWidth: number } } | null;

/** The display scale: the deprecated viewport is in device pixels, the css one in CSS pixels. */
const dprOf = (m: Metrics) => (m?.visualViewport?.clientWidth && m.cssVisualViewport?.clientWidth ? m.visualViewport.clientWidth / m.cssVisualViewport.clientWidth : 1);

/** The visible page as a capture clip (document coordinates), scaled down to SHOT_MAX_W pixels wide. Null: capture as it is. */
export function shotClip(m: Metrics) {
  const css = m?.cssVisualViewport;
  if (!css?.clientWidth || !css.clientHeight) return null;
  return { x: css.pageX, y: css.pageY, width: css.clientWidth, height: css.clientHeight, scale: Math.min(1, SHOT_MAX_W / (css.clientWidth * dprOf(m))) };
}

/**
 * A picked element's capture clip. The element's box is relative to the visible area; a clip
 * is in document coordinates, so the page's scroll is added. Scaled down like shotClip.
 */
export function elementClip(r: { x: number; y: number; width: number; height: number }, m: Metrics, pad = 6) {
  const width = Math.max(4, r.width + pad * 2);
  return {
    x: Math.max(0, r.x - pad) + (m?.cssVisualViewport?.pageX ?? 0),
    y: Math.max(0, r.y - pad) + (m?.cssVisualViewport?.pageY ?? 0),
    width,
    height: Math.max(4, r.height + pad * 2),
    scale: Math.min(1, SHOT_MAX_W / (width * dprOf(m))),
  };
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
  /** A session's approvals: in full auto the agent opens sites without asking (blocked sites stay blocked). */
  approvals?: (sid: string) => Approvals;
  /** A session's title, for "Browser busy with …". */
  titleOf?: (sid: string) => string;
  /** The folder, dev command and variables for a session's dev server. */
  devFor: (sid: string) => Promise<{ cwd: string; command: string; vars: Record<string, string>; envId?: string; secrets?: string[]; project?: string } | null>;
  /** The folder of a session. */
  folderOf?: (sid: string) => string | null;
  showTab: () => void;
  /** The project on screen, and the project a session belongs to. Without them every page counts as on screen. */
  project?: () => string | null;
  projectOf?: (sid: string) => string | null;
  showDevLogs: () => void;
  toast: (s: string, action?: { label: string; run: () => void }) => void;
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
  /** The folder it serves; another session in the same folder reuses it. */
  cwd?: string;
  /** The project it belongs to; a session in another folder of the project gets its own server, and a failed start names this one. */
  project?: string;
}

const PRESS_BEFORE = 420;
/** browser_resize: the viewport in CSS px, and the sizes it is clamped to. */
const RESIZE_W = [240, 3840] as const;
const RESIZE_H = [240, 2160] as const;
const clamp = (n: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, n));

/** Credential words as whole words: "tokens" in "Search tokens" does not count. */
const CREDENTIAL = /(?<![a-z])(pass(word|code|phrase)|token|api[-_ ]?key|secret|one[-_ ]?time|otp)(?![a-z])/i;
/** Autocomplete values that mark a credential field. */
const CREDENTIAL_AUTOCOMPLETE = new Set(["current-password", "new-password", "one-time-code"]);
const CREDENTIAL_REFUSAL = "NovaCode does not type credentials into fields on sites that are not on this computer. Ask the user to sign in themselves.";
const PASTE_REFUSAL = "NovaCode does not paste from the clipboard. Use browser_type to enter text.";

interface FieldInfo {
  type?: string;
  label?: string;
  id?: string;
  autocomplete?: string;
  labelText?: string;
}

function isCredentialField(f: FieldInfo): boolean {
  return f.type === "password" || [f.label, f.id, f.labelText].some((s) => CREDENTIAL.test(s ?? "")) || (f.autocomplete ?? "").toLowerCase().split(/\s+/).some((t) => CREDENTIAL_AUTOCOMPLETE.has(t));
}

/** Opens the dev server's address. Errors show in the page. */
export function openDevPage(b: { go(url: string): Promise<unknown> }, url: string, fail: (s: string) => void): Promise<unknown> {
  return b.go(url).catch((e) => fail(errText(e)));
}

/** Follow new lines when this close to the end. */
export const followsEnd = (b: { scrollTop: number; scrollHeight: number; clientHeight: number }) => b.scrollHeight - b.scrollTop - b.clientHeight <= 24;

const folderKey = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
const folderName = (p: string | null) => (p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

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
  /** The project whose session loaded the page now in the webview. */
  const [pageProject, setPageProject] = createSignal<string | null>(null);
  const [testExternal, setTestExternal] = createSignal<string | null>(null);
  const stopped = new Set<string>();
  /** Origins the user allowed once, per session, for the current run. */
  const onceAllowed = new Map<string, Set<string>>();
  const siteWaits = new Map<string, (d: "once" | "always" | "block") => void>();
  let resume: (() => void)[] = [];
  /** The session whose browser_resize is holding the page at a set size; cleared when its run ends. */
  let sized: string | null = null;
  let agentTimer: ReturnType<typeof setTimeout> | undefined;
  let listening = false;
  /** Whether a new page is on its way, and why the last one did not come (see onLoad). */
  let loading = false;
  let loadError: string | null = null;

  void d.api.testExternal().then(setTestExternal).catch(() => {});
  // Dev servers keep running in the core when the window reloads: show them, so they can be stopped.
  void d.api.devRunning?.().then((sids) => {
    for (const { sid, cwd, url } of sids) setDev((m) => (m[sid] ? m : { ...m, [sid]: { running: true, lines: [{ stream: "sys", line: "running since before this window loaded; stop it to see new output" }], url, cwd } }));
  }).catch(() => {});

  /** Where the webview goes: the tab's area, narrowed to the viewport preset. */
  function bounds(): Bounds | null {
    const h = host();
    if (!h) return null;
    const vp = VIEWPORTS.find((v) => v.id === d.settings().viewport) ?? VIEWPORTS[0];
    const w = vp.width && vp.width < h.w ? vp.width : h.w;
    return { x: h.x + Math.round((h.w - w) / 2), y: h.y, w, h: h.h };
  }

  const onScreen = (p: string | null) => !d.project || (!!p && !!d.project() && folderKey(p) === folderKey(d.project()!));
  /** Whether the page is on screen: the tab shows it, and no panel, menu or project's own session covers it. */
  const visible = () => opened() && !!host() && onScreen(pageProject()) && !d.covered() && !menu() && !lightbox();

  /**
   * Keeps the native webview over the tab, or parked off screen when it is not shown (another
   * project's page, a hidden tab, a panel or menu over it). One move at a time: calls that come
   * while one runs end in a single move to where it is by then.
   */
  let placing = false;
  let again = false;
  let current: Promise<void> = Promise.resolve();
  /** The tab's last box: a parked page keeps its size while the tab is not shown. */
  let lastBox: Bounds = { x: 0, y: 0, w: 800, h: 600 };
  function sync(): Promise<void> {
    if (placing) {
      again = true;
      return current;
    }
    current = placeLoop();
    return current;
  }
  async function placeLoop() {
    // Set and cleared inside this one call: a sync() between the loop ending and a later tick is never lost.
    placing = true;
    try {
      do {
        again = false;
        const box = bounds();
        if (box) lastBox = box;
        if (!opened()) return;
        const p = placement(box, lastBox, visible());
        await d.api.place(p.b, p.shown).catch(() => {});
      } while (again);
    } finally {
      placing = false;
    }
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

  /**
   * A load that started or failed. Only macOS reports these: WebKit keeps the old page until the new
   * one answers, and has no error page, so without them a dead server looks like the page before it.
   */
  function onLoad(e: Record<string, unknown>) {
    loading = e.state === "started";
    if (loading) return void (loadError = null);
    if (typeof e.why !== "string") return;
    // Some of WebKit's sentences end with a full stop and some do not.
    loadError = e.why.replace(/\.$/, "");
    const target = typeof e.url === "string" ? e.url : "";
    pushConsole("error", `${target} did not load: ${loadError}`);
    // The agent hears it in its answer.
    if (!agent()) d.toast(t("{url} did not load: {why}", { url: target, why: loadError }));
  }

  function onEvent(e: Record<string, unknown>) {
    if (e.kind === "newWindow" && typeof e.url === "string") {
      if (d.settings().openLinks === "default") void d.api.openExternal(e.url).catch(() => {});
      else void go(e.url, pageProject());
      return;
    }
    if (e.kind === "load") return onLoad(e);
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
        if (!f.parentId) loading = false;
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
  async function go(target: string, from: string | null = d.project?.() ?? null) {
    setPageProject(from);
    if (onScreen(from)) d.showTab();
    for (let i = 0; i < 20 && onScreen(from) && !host(); i++) await sleep(50);
    const box = bounds();
    await listen();
    // Opened parked unless the tab shows it: the first sync() then places it over the tab.
    await d.api.open(target, box && onScreen(from) ? box : parked(box ?? lastBox), d.settings().cookies);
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
      if (r?.ready === "complete" && !loading) {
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
    await d.api.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...ev });
    await d.api.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: ev.key, code: ev.code, windowsVirtualKeyCode: ev.windowsVirtualKeyCode, modifiers: ev.modifiers });
    return true;
  }

  /** Whether a printable key would type into a credential field, or into a frame we cannot read, off this computer. */
  async function typesCredential(key: string): Promise<boolean> {
    const ev = keyEvents(key);
    if (!ev || ev.text === undefined || ev.key === "Enter") return false;
    if (isLocalOrigin(origin(), testExternal())) return false;
    const f = await evalJs<FieldInfo & { unreadable?: boolean }>(FOCUSED_FIELD_JS);
    return !!f && (!!f.unreadable || isCredentialField(f));
  }

  const origin = () => originOf(url()) ?? "about:blank";

  /** A waiting state in the session's status line (a hold names its own wait). */
  const hold = (sid: string, kind: "hold" | "approve" | "browse", target: string) => d.inject(sid, { t: "status", kind, target });

  /** Waits while the user has the browser; false if they stopped it meanwhile. */
  async function waitHandBack(sid: string): Promise<boolean> {
    if (takeover() && !stopped.has(sid)) hold(sid, "hold", t("Waiting for you to hand back the browser"));
    while (takeover() && !stopped.has(sid)) await new Promise<void>((r) => resume.push(r));
    return !stopped.has(sid);
  }

  /** How many runs of each session have ended: a call from an ended run must not take the browser. */
  const ended = new Map<string, number>();

  /**
   * The browser belongs to one session at a time; others wait up to BUSY_WAIT_MS for it. False
   * when it stayed busy, or the waiting session's own run ended meanwhile.
   */
  async function claim(sid: string): Promise<boolean> {
    const run = ended.get(sid) ?? 0;
    const until = now() + BUSY_WAIT_MS;
    if (owner() && owner() !== sid) hold(sid, "hold", t("Browser busy with {session}", { session: d.titleOf?.(owner()!) ?? t("another session") }));
    while (owner() && owner() !== sid) {
      if (now() >= until) return false;
      await sleep(250);
      if ((ended.get(sid) ?? 0) !== run) return false;
    }
    setOwner(sid);
    return true;
  }
  function release(sid: string) {
    if (owner() !== sid) return;
    if (sized === sid) {
      sized = null;
      void d.api.cdp("Emulation.clearDeviceMetricsOverride", {}).catch(() => {});
    }
    setOwner(null);
  }

  /** "in use by <session> · <project>" while a session drives the browser. */
  const ownerLabel = () => {
    const o = owner();
    if (!o) return null;
    return t("in use by {session} · {project}", { session: d.titleOf?.(o) ?? t("another session"), project: folderName(d.projectOf?.(o) ?? null) });
  };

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
    if (v === "ask" && (onceAllowed.get(sid)?.has(o) || d.approvals?.(sid) === "full auto")) v = "allow";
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
      case "dev_server_start": {
        // `check`: the engine asks before its approval card whether one is already up.
        if (a.check) {
          const up = await runningFor(sid);
          return up ? { ok: true, text: reuseText(up) } : { ok: false, text: "No dev server is running." };
        }
        return startDev(sid, true);
      }
      case "browser_navigate": {
        const target = s("url");
        const o = originOf(target);
        if (!o) return { ok: false, text: `${target} is not an http(s) address.` };
        const v = await gate(sid, target);
        if (v === "block") return { ok: false, text: `The user blocked ${o}. Do not open it again; tell the user what you wanted to check there.` };
        loadError = null;
        await go(target, d.projectOf?.(sid) ?? null);
        const i = await info();
        if (loadError) return { ok: false, text: `${target} did not load: ${loadError}. The browser still shows ${i?.url ?? "the page before it"}.` };
        if (loading) return { ok: false, text: `${target} has not answered yet. The browser still shows ${i?.url ?? "the page before it"}. Wait with browser_wait_for or open it again.` };
        // The title is the page's own text: it goes inside the untrusted fence.
        return { ok: true, text: `Opened ${i?.url ?? target}.`, page: { origin: originOf(i?.url ?? target) ?? o, text: `title: ${i?.title ?? ""}` } };
      }
      case "browser_snapshot": {
        await need();
        const r = await evalJs<{ url: string; title: string; lines: string[]; cut: boolean }>(SNAPSHOT_JS);
        if (!r) return { ok: false, text: "The page did not answer." };
        const cut = r.cut ? " The page is too large, so the snapshot stops early and leaves out the rest." : "";
        return { ok: true, text: `Snapshot of ${r.url}: ${r.lines.length} lines.${cut} Use the refs with browser_click and browser_type.`, page: { origin: originOf(r.url) ?? origin(), text: [`title: ${r.title}`, ...r.lines].join("\n") } };
      }
      case "browser_click": {
        await need();
        const c = await evalJs<{ x: number; y: number; label: string }>(centerJs(s("ref")));
        if (!c) return { ok: false, text: `No element ${s("ref")} on the page. Take a new snapshot.` };
        await evalJs(OVERLAY_MARK_JS).catch(() => {});
        await evalJs(cursorJs(c.x, c.y, "", true)).catch(() => {});
        await sleep(PRESS_BEFORE);
        await mouseClick(c.x, c.y);
        await sleep(250);
        await settle(5000);
        // A dialog or menu the click opened: its name is the page's own text, so it goes in the page part.
        const pop = (await evalJs<{ kind: string; name: string }[]>(NEW_OVERLAYS_JS).catch(() => null))?.[0];
        const opened = pop ? ` A ${pop.kind} opened: its name is in the page part. Close it or use it before clicking elsewhere.` : "";
        const lines = [`clicked element: ${c.label}`, ...(pop ? [`${pop.kind} opened: "${pop.name}"`] : [])];
        return { ok: true, text: `Clicked ${s("ref")}. The page is now ${url()}.${opened}`, page: { origin: origin(), text: lines.join("\n") } };
      }
      case "browser_type": {
        await need();
        const ref = s("ref");
        const local = isLocalOrigin(origin(), testExternal());
        if (ref) {
          const c = await evalJs<FieldInfo & { x: number; y: number }>(centerJs(ref));
          if (!c) return { ok: false, text: `No element ${ref} on the page. Take a new snapshot.` };
          const secret = isCredentialField(c);
          // Only type credentials on this computer.
          if (secret && !local) return { ok: false, text: CREDENTIAL_REFUSAL };
          await evalJs(cursorJs(c.x, c.y, secret ? t("typing ••••") : t("typing “{text}”", { text: s("text").slice(0, 24) }), true)).catch(() => {});
          await sleep(PRESS_BEFORE);
          await mouseClick(c.x, c.y);
          await evalJs(focusJs(ref));
        } else {
          // No ref: use the focused field.
          const f = await evalJs<FieldInfo & { unreadable?: boolean }>(FOCUSED_FIELD_JS);
          if (!f) return { ok: false, text: "No text field has focus. Click the field with browser_click, or give browser_type the field's ref from browser_snapshot." };
          if (!local && (f.unreadable || isCredentialField(f))) return { ok: false, text: CREDENTIAL_REFUSAL };
        }
        await d.api.cdp("Input.insertText", { text: s("text") });
        if (a.submit) {
          await pressKey("Enter");
          await sleep(250);
          await settle(5000);
        }
        return { ok: true, text: `Typed ${s("text").length} characters into ${ref || "the focused field"}${a.submit ? " and pressed Enter" : ""}. The page is now ${url()}.` };
      }
      case "browser_press": {
        await need();
        if (isPasteCombo(s("key"))) return { ok: false, text: PASTE_REFUSAL };
        if (await typesCredential(s("key"))) return { ok: false, text: CREDENTIAL_REFUSAL };
        if (!(await pressKey(s("key")))) return { ok: false, text: `Unknown key ${s("key")}. Use Enter, Tab, Escape, Backspace, Delete, Home, End, PageUp, PageDown, Space, the arrow keys, F1 to F12, a letter or a digit, with Shift+, Control+, Alt+ or Meta+ in front (e.g. Shift+Tab, Control+a).` };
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
      case "browser_resize": {
        await need();
        const width = Math.round(Number(a.width));
        if (!Number.isFinite(width)) return { ok: false, text: "Give the width in CSS px, e.g. 360 for a phone, or 0 to go back to the panel's size." };
        if (width === 0) {
          sized = null;
          await d.api.cdp("Emulation.clearDeviceMetricsOverride", {});
          return { ok: true, text: "The page is back at the panel's size." };
        }
        const given = a.height === undefined || a.height === null ? (await metrics())?.cssVisualViewport?.clientHeight ?? 800 : Number(a.height);
        const w = clamp(width, RESIZE_W);
        const h = clamp(Math.round(Number.isFinite(given) ? given : 800), RESIZE_H);
        sized = sid;
        await d.api.cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: false });
        return { ok: true, text: `The page is now ${w}×${h} CSS px. browser_resize with width 0 goes back to the panel size.` };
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
        // The chat keeps the full picture; the model gets one scaled down to SHOT_MAX_W.
        const clip = shotClip(await metrics());
        const small = clip && clip.scale < 1 ? await d.api.screenshot(sid, clip).catch(() => shot) : shot;
        return { ok: true, text: `Posted the screenshot of ${url()} in the chat; it is attached here too.`, image: shotRef(small.file) };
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
    const attempt = () => run(sid, e.op, e.args).catch((err): BrowserAnswer => ({ ok: false, text: err instanceof Error ? err.message : String(err) }));
    const off: BrowserAnswer = { ok: false, text: "The user stopped the browser for this run. Do not use the browser tools again in this run; carry on without them." };
    let res: BrowserAnswer;
    if (!d.settings().enabled) res = { ok: false, text: "The browser is turned off in Settings › Browser." };
    else if (e.op === "dev_server_start") {
      // Neither the check nor the start touches a page: another session's run must not hold them up.
      if (e.args.check) res = await attempt();
      else if (stopped.has(sid)) res = off;
      else {
        hold(sid, "browse", stepLabel(e.op, e.args));
        res = await attempt();
      }
    } else if (stopped.has(sid)) res = off;
    else if (!(await claim(sid))) res = { ok: false, text: "The browser is in use by another session and did not become free within a minute. Carry on without it and try again later, or tell the user what you could not check." };
    else if (!(await waitHandBack(sid))) res = off;
    else {
      hold(sid, "browse", stepLabel(e.op, e.args));
      clearTimeout(agentTimer);
      setAgent({ sid, label: stepLabel(e.op, e.args) });
      res = await attempt();
      agentTimer = setTimeout(() => setAgent(null), 2500);
    }
    await d.answer(sid, e.id, res).catch(() => {});
  }

  /** The agent's run ended: its stop and the banner are over. */
  function runEnded(sid: string) {
    ended.set(sid, (ended.get(sid) ?? 0) + 1);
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
    const sid = agent()?.sid ?? owner();
    if (sid) {
      stopped.add(sid);
      release(sid);
    }
    handBack();
    setAgent(null);
    void evalJs(CURSOR_HIDE_JS).catch(() => {});
  }

  function patchDev(sid: string, f: (s: DevState) => DevState) {
    setDev((m) => ({ ...m, [sid]: f(m[sid] ?? { running: false, lines: [], url: null }) }));
  }

  /**
   * A dev server this session reuses: its own (`other` names its folder when that is not the
   * session's folder any more, a draft before its first message moved it into a worktree), or
   * one another session started in the same folder. A server another folder of the project
   * runs serves that folder's files, so it is not reused: the session starts its own.
   */
  async function runningFor(sid: string, cfg?: { cwd: string; project?: string } | null): Promise<{ url: string; other?: string } | null> {
    const c = cfg === undefined ? await d.devFor(sid) : cfg;
    const dir = c?.cwd;
    const own = dev()[sid];
    if (own?.running && own.url) return own.cwd && dir && folderKey(own.cwd) !== folderKey(dir) ? { url: own.url, other: folderName(own.cwd) } : { url: own.url };
    if (!dir) return null;
    const here = Object.values(dev()).find((s) => s.running && s.url && s.cwd && folderKey(s.cwd) === folderKey(dir));
    return here?.url ? { url: here.url } : null;
  }

  /** Another folder's dev server for the project, named when this session's own server fails: it serves those files. */
  function elsewhere(sid: string, cfg: { project?: string } | null | undefined): string {
    const proj = cfg?.project;
    const there = proj ? Object.entries(dev()).find(([id, s]) => id !== sid && s.running && s.url && s.project && folderKey(s.project) === folderKey(proj)) : undefined;
    const s = there?.[1];
    return s ? ` The project's dev server from ${folderName(s.cwd ?? null)} is running at ${s.url}, but it serves that folder's files, not this session's.` : "";
  }

  /** What the agent is told about a dev server it should reuse (English: the model reads it). */
  const reuseText = (u: { url: string; other?: string }) =>
    u.other ? `The project's dev server is already running at ${u.url}, started from another folder of this project (${u.other}), so it serves that folder's files. Use it; do not start another one.` : `The dev server is already running at ${u.url} (use it; do not start another one)`;

  /** Each start of a session's dev server: what a replaced one still sends is ignored. */
  const devStarts = new Map<string, number>();

  /** The running server of a folder, this session's first. */
  function folderServer(sid: string, dir: string | undefined): { sid: string; state: DevState } | null {
    const own = dev()[sid];
    if (own?.running && own.cwd && dir && folderKey(own.cwd) === folderKey(dir)) return { sid, state: own };
    if (!dir) return null;
    const hit = Object.entries(dev()).find(([, s]) => s.running && s.cwd && folderKey(s.cwd) === folderKey(dir));
    return hit ? { sid: hit[0], state: hit[1] } : null;
  }

  /** The server to show: this session's, one in its folder, or the old output. */
  function devOf(sid: string): { sid: string; state: DevState } | null {
    const own = dev()[sid];
    if (own?.running) return { sid, state: own };
    const other = folderServer(sid, d.folderOf?.(sid) ?? undefined);
    if (other) return other;
    return own ? { sid, state: own } : null;
  }

  /** Waits up to 20 s for the server's address. */
  async function awaitAddress(sid: string, cfg: { cwd: string; project?: string }): Promise<BrowserAnswer> {
    // Session whose server output is shown.
    let who = sid;
    for (let i = 0; i < 100; i++) {
      const s = folderServer(sid, cfg.cwd);
      if (s) who = s.sid;
      if (s?.state.url) return { ok: true, text: `The dev server is running at ${s.state.url}` };
      if (!s) break;
      await sleep(200);
    }
    const running = folderServer(sid, cfg.cwd) !== null;
    const tail = (dev()[who]?.lines ?? []).slice(-8).map((l) => l.line).join("\n");
    // In English, for the model.
    const why = running
      ? "The dev server is running, but it has not printed a local address within 20 s. Call dev_server_start again to keep waiting, or open the address with browser_navigate if you know it."
      : "The dev server stopped before it printed an address. Its last lines are in the page part.";
    return { ok: false, text: `${why}${elsewhere(sid, cfg)}`, page: { origin: "dev server output", text: tail || "(no output)" } };
  }

  async function startDev(sid: string, wait: boolean): Promise<BrowserAnswer> {
    const cfg = await d.devFor(sid);
    const up = await runningFor(sid, cfg);
    if (up) return { ok: true, text: up.other ? reuseText(up) : `The dev server is running at ${up.url}` };
    if (!cfg?.command) {
      // From the toolbar (wait false) the text is a toast; for the agent it stays English.
      const text = "This session's environment has no dev-server command. Set one in Settings › Environments.";
      return { ok: false, text: wait ? text : t("This session's environment has no dev-server command. Set one in Settings › Environments.") };
    }
    // Wait for a slow server instead of starting it again.
    if (folderServer(sid, cfg.cwd)) return wait ? awaitAddress(sid, cfg) : { ok: false, text: t("The dev server is still starting. Its output is in the Dev server tab.") };
    patchDev(sid, () => ({ running: true, lines: [{ stream: "sys", line: `$ ${cfg.command}` }], url: null, cwd: cfg.cwd, project: cfg.project }));
    const gen = (devStarts.get(sid) ?? 0) + 1;
    devStarts.set(sid, gen);
    try {
      await d.api.devStart(sid, cfg.cwd, cfg.command, cfg.vars, (e) => {
        // The process this start replaced ends after it: its exit is not this one's.
        if (devStarts.get(sid) !== gen) return;
        if (e.exit) {
          patchDev(sid, (s) => ({ ...s, running: false, url: null, lines: [...s.lines, { stream: "sys", line: "the dev server stopped" }] }));
          return;
        }
        patchDev(sid, (s) => ({ ...s, lines: [...s.lines.slice(-999), { stream: String(e.stream), line: String(e.line) }], url: s.url ?? (typeof e.url === "string" ? e.url : null) }));
      }, cfg.envId ? { id: cfg.envId, secrets: cfg.secrets ?? [] } : undefined);
    } catch (e) {
      // It never started (the folder is gone, the command cannot run): it is not shown as running.
      const why = e instanceof Error ? e.message : String(e);
      // A newer start owns the state now; otherwise a server this one was to replace may still run (the core
      // checks the folder and command before it stops the old one), and it is stopped, not left unseen.
      if (devStarts.get(sid) === gen) {
        await d.api.devStop(sid).catch(() => {});
        patchDev(sid, (s) => ({ ...s, running: false, lines: [...s.lines, { stream: "sys", line: why }] }));
      }
      return { ok: false, text: wait ? `The dev server did not start: ${why}` : t("The dev server did not start: {why}", { why }) };
    }
    if (!wait) return { ok: true, text: "Starting the dev server." };
    return awaitAddress(sid, cfg);
  }

  /** The palette's "Start the dev server": says where it runs, with "open". */
  async function startDevFromUser(sid: string) {
    const open = (u: string) => ({ label: t("open"), run: () => void go(u) });
    const up = await runningFor(sid);
    if (up) return d.toast(up.other ? t("The project's dev server is already running at {url} (from {folder})", { url: up.url, folder: up.other }) : t("The dev server is already running at {url}", { url: up.url }), open(up.url));
    const r = await startDev(sid, false);
    if (!r.ok) return d.toast(r.text);
    d.toast(t("Starting the dev server…"));
    for (let i = 0; i < 100; i++) {
      await sleep(200);
      const s = dev()[sid];
      if (s?.url) return d.toast(t("The dev server is running at {url}", { url: s.url }), open(s.url));
      if (s && !s.running) return d.toast(t("The dev server stopped. Its output is in the Dev server tab."));
    }
    d.toast(t("The dev server did not print an address yet. Its output is in the Dev server tab."));
  }

  async function stopDev(sid: string) {
    await d.api.devStop(sid).catch(() => {});
    patchDev(sid, (s) => ({ ...s, running: false, url: null }));
  }

  const metrics = () => d.api.cdp("Page.getLayoutMetrics", {}).catch(() => null) as Promise<Metrics>;

  async function screenshotToChat() {
    const sid = d.currentSid();
    if (!sid || !opened()) return d.toast(t("Open a page first"));
    // The chip's picture goes to the model: scaled down like the agent's own screenshots.
    const shot = await d.api.screenshot(sid, shotClip(await metrics()));
    d.addExtra({ id: shot.file, label: t("screenshot · {site}", { site: (originOf(url()) ?? url()).replace(/^https?:\/\//, "") }), text: `A screenshot of ${url()} (“${title()}”), saved by NovaCode as ${shot.file}.`, image: shot.file });
    d.toast(t("Screenshot attached to your message"));
  }

  async function saveScreenshot() {
    const sid = d.currentSid();
    if (!sid || !opened()) return d.toast(t("Open a page first"));
    const shot = await d.api.screenshot(sid, null);
    d.toast(t("Screenshot saved in NovaCode's data folder: {path}", { path: `shots/${shot.file}` }));
  }

  async function pick() {
    const sid = d.currentSid();
    if (!sid || !opened()) return d.toast(t("Open a page first"));
    if (picking()) {
      await evalJs(PICK_CANCEL_JS).catch(() => {});
      setPicking(false);
      return;
    }
    setPicking(true);
    try {
      await evalJs(PICK_START_JS);
      for (let i = 0; i < 600 && picking(); i++) {
        await sleep(200);
        const p = await evalJs<{ cancelled?: boolean; selector: string; html: string; text: string; rect: { x: number; y: number; width: number; height: number }; url: string }>(PICK_POLL_JS).catch(() => null);
        if (!p) continue;
        if (p.cancelled) return;
        const shot = await d.api.screenshot(sid, elementClip(p.rect, await metrics())).catch(() => null);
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
    try {
      await d.api.clearData();
    } finally {
      // The core closes the page first, so it is gone even when the data could not be deleted.
      setOpened(false);
      setUrl("");
      setTitle("");
      setAddress("");
      setConsole([]);
      setErrors(0);
    }
  }

  return {
    opened,
    url,
    title,
    address,
    setAddress,
    host,
    setHost: (b: Bounds | null) => {
      // The tab is measured every 500 ms: only a real move reaches the native webview.
      const h = host();
      if (b === h || (b && h && b.x === h.x && b.y === h.y && b.w === h.w && b.h === h.h)) return;
      setHost(b);
      void sync();
    },
    sync,
    visible,
    consoleLines,
    errors,
    agent,
    owner,
    ownerLabel,
    takeover,
    picking,
    menu,
    setMenu: (m: string | null) => {
      setMenu(m);
      void sync();
    },
    dev,
    devOf,
    lightbox,
    setLightbox,
    testExternal,
    go,
    startDevFromUser,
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

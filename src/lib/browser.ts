// The built-in browser on the UI side: toolbar, loads, dialogs, agent calls, picker and dev servers.

import { createSignal } from "solid-js";
import type { AgentEvent, Approvals, BrowserOp, Envelope, ImageRef } from "../../sidecar/protocol.ts";
import { stepLabel } from "../../sidecar/browsertools.ts";
import { isLocalOrigin, originOf, siteVerdict, VIEWPORTS, type BrowserSettings, type Viewport } from "./browsercfg";
import { errText } from "./errtext";
import { t } from "./i18n";
import { shotRef } from "./images";
import type { KeyLike } from "./keybindings";
import { isMac } from "./os";
import { consoleText, entryLine, levelOf, type ConsoleLine, type RemoteObject } from "./pageconsole";
import { aimedFieldJs, centerJs, chooseOptionJs, CURSOR_HIDE_JS, cursorJs, FIELD_AFTER_JS, FOCUSED_FIELD_JS, focusJs, hasTextJs, isPasteCombo, keyEvents, NEW_OVERLAYS_JS, OVERLAY_MARK_JS, PAGE_INFO_JS, PICK_CANCEL_JS, PICK_POLL_JS, PICK_START_JS, scrollJs, setValueJs, SNAPSHOT_JS } from "./pagejs";
import { KEY_BINDING, KEY_WORLD, keyPress, keysJs } from "./pagekeys";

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
  /** Moves the page. `shown` false parks it off screen, `quiet` mutes it. */
  place(b: Bounds, shown: boolean, quiet: boolean): Promise<void>;
  close(): Promise<void>;
  cdp(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  screenshot(sid: string, clip?: { x: number; y: number; width: number; height: number; scale: number } | null): Promise<{ file: string; url: string; path?: string }>;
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
  /** Opens the Browser tab. `agent`: keep the rest of the layout. */
  showTab: (agent: boolean) => void;
  /** The project on screen, and the project a session belongs to. Without them every page counts as on screen. */
  project?: () => string | null;
  projectOf?: (sid: string) => string | null;
  showDevLogs: () => void;
  toast: (s: string, action?: { label: string; run: () => void }) => void;
  /** Overlays (settings, palette, dialogs, menus) the native webview would cover. */
  covered: () => boolean;
  /** NovaCode's shortcuts that also work in pages. */
  keys?: () => string[];
  onKey?: (e: KeyLike) => void;
  /** Shows a file in its folder. */
  reveal?: (path: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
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
const CREDENTIAL = /(?<![a-z])(pass(word|code|phrase)|passwd|pwd|şifre|parola|token|api[-_ ]?key|secret|one[-_ ]?time|otp)(?![a-z])/i;
/** Autocomplete values that mark a credential field. */
const CREDENTIAL_AUTOCOMPLETE = new Set(["current-password", "new-password", "one-time-code"]);
/** An open alert, confirm or prompt. The page answers nothing until it closes. */
class DialogOpen extends Error {}
/** Steps that can open a dialog. */
const ACTS = new Set<BrowserOp>(["browser_navigate", "browser_click", "browser_type", "browser_press"]);
/** Most time to wait for a picture of the page. */
const PICTURE_MS = 250;
const CRASHED = "The page crashed. Open it again with browser_navigate.";
const STOPPED = "The user stopped the browser for this run. Do not use the browser tools again in this run; carry on without them.";
const CREDENTIAL_REFUSAL = "NovaCode does not type credentials into fields on sites that are not on this computer. Ask the user to sign in themselves.";
const PASTE_REFUSAL = "NovaCode does not paste from the clipboard. Use browser_type to enter text.";

interface FieldInfo {
  type?: string;
  label?: string;
  id?: string;
  autocomplete?: string;
  labelText?: string;
  name?: string;
  placeholder?: string;
  title?: string;
  readOnly?: boolean;
  /** -1 means no limit. */
  maxLength?: number;
  takesText?: boolean;
}

/** Input types that take a whole value. */
const VALUE_TYPES = ["date", "time", "month", "week", "datetime-local", "color", "range"];

/** Whether the picker runs, and what it picked. */
interface PickState {
  there: boolean;
  pick: { cancelled?: boolean; selector: string; html: string; text: string; rect: { x: number; y: number; width: number; height: number }; url: string } | null;
}

/** Point to click on an element, with its fields (see centerJs). */
type Aim = FieldInfo & { tag?: string; x: number; y: number; disabled?: boolean };
/** Answer of centerJs. */
type Probe = Aim | { state: "hidden" } | { state: "covered"; by: string } | null;

function isCredentialField(f: FieldInfo): boolean {
  return f.type === "password" || [f.label, f.id, f.labelText, f.name, f.placeholder, f.title].some((s) => CREDENTIAL.test(s ?? "")) || (f.autocomplete ?? "").toLowerCase().split(/\s+/).some((t) => CREDENTIAL_AUTOCOMPLETE.has(t));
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

type SiteAnswer = "once" | "always" | "block";

export function createBrowser(d: BrowserDeps) {
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = d.now ?? (() => Date.now());

  const [opened, setOpened] = createSignal(false);
  const [url, setUrl] = createSignal("");
  const [title, setTitle] = createSignal("");
  /** Typed in the address bar but not opened. */
  const [typed, setTyped] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal(false);
  const [host, setHost] = createSignal<Bounds | null>(null);
  const [consoleLines, setConsole] = createSignal<ConsoleLine[]>([]);
  const [errors, setErrors] = createSignal(0);
  const [agent, setAgent] = createSignal<{ sid: string; label: string } | null>(null);
  const [takeover, setTakeover] = createSignal(false);
  /** The session the user took the browser from. */
  let takenFrom: string | null = null;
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
  const siteWaits = new Map<string, { sid: string; done: (d: SiteAnswer | null) => void }>();
  let resume: (() => void)[] = [];
  /** The session whose browser_resize is holding the page at a set size; cleared when its run ends. */
  let sized: string | null = null;
  let agentTimer: ReturnType<typeof setTimeout> | undefined;
  let listening = false;
  /** A page is loading. */
  const [busy, setBusy] = createSignal(false);
  /** Loading state and the last error. `page`: the browser shows its own error page. */
  let loading = false;
  let failed: { url: string; why: string; page: boolean } | null = null;
  const failure = () => failed;
  /** A crashed page answers no script, so fail at once. */
  let crashed = false;
  let mainFrame: string | null = null;
  const [history, setHistory] = createSignal({ back: true, forward: true });
  const [dialog, setDialog] = createSignal<{ type: string; message: string } | null>(null);
  /** Calls that wait for an open dialog. */
  const held = new Set<() => void>();
  /** Picture shown while something covers the page. `x` and `w`: its place and width. */
  const [frozen, setFrozen] = createSignal<{ src: string; x: number; w: number } | null>(null);
  /** Tab closed while an agent used the page. It closes when the run ends. */
  let left = false;
  /** An agent step is running, so its keys are not the user's. */
  let acting = false;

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
  /** An open page of this project. */
  const here = () => opened() && onScreen(pageProject());
  /** Whether the page is on screen and not covered. */
  const visible = () => here() && !!host() && !d.covered() && (!menu() || menu() === "console") && !lightbox();
  /** Text in the address bar: typed text, else the page's address. */
  const address = () => typed() ?? (here() ? url() : "");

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
  /** Whether the page was on screen after the last move. */
  let onTop = false;
  async function placeLoop() {
    // Set and cleared inside this one call: a sync() between the loop ending and a later tick is never lost.
    placing = true;
    try {
      do {
        again = false;
        const box = bounds();
        if (box) lastBox = box;
        if (!opened()) return;
        if (onTop && box && here() && !visible()) await freeze(box);
        const p = placement(box, lastBox, visible());
        // Sound may go on behind a menu, but not without the tab.
        await d.api.place(p.b, p.shown, !box || !here()).catch(() => {});
        onTop = p.shown;
        if (p.shown || !box) setFrozen(null);
        await hold();
      } while (again);
    } finally {
      placing = false;
    }
  }

  /** Takes a picture before something covers the page. */
  async function freeze(box: Bounds) {
    if (dialog()) return;
    const shot = await Promise.race([d.api.cdp("Page.captureScreenshot", { format: "jpeg", quality: 80 }).catch(() => null), sleep(PICTURE_MS).then(() => null)]);
    const data = (shot as { data?: unknown } | null)?.data;
    if (typeof data !== "string" || !data) return;
    setFrozen({ src: `data:image/jpeg;base64,${data}`, x: box.x - (host()?.x ?? box.x), w: box.w });
    // Two frames, so the picture shows before the page leaves.
    await sleep(34);
  }

  /** Width from the viewport menu. Wider than the panel is drawn smaller. */
  let drawn: { width: number; height: number; scale: number } | null = null;
  async function hold() {
    const h = host();
    if (!h || !opened() || sized) return;
    const width = VIEWPORTS.find((v) => v.id === d.settings().viewport)?.width ?? 0;
    const want = width > h.w ? { width, height: Math.round((h.h * width) / h.w), scale: h.w / width } : null;
    if (want?.width === drawn?.width && want?.height === drawn?.height) return;
    drawn = want;
    await (want ? d.api.cdp("Emulation.setDeviceMetricsOverride", { ...want, deviceScaleFactor: 0, mobile: false }) : d.api.cdp("Emulation.clearDeviceMetricsOverride", {})).catch(() => {});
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

  /** A load started, failed or crashed. No `why`: it was stopped or replaced. */
  function onLoad(e: Record<string, unknown>) {
    const target = typeof e.url === "string" ? e.url : "";
    loading = e.state === "started";
    setBusy(loading);
    if (loading) {
      // The browser's error page tries again by itself: that is the same failure, not a new load.
      if (!target || target !== failed?.url) failed = null;
      return;
    }
    if (e.state === "crashed") {
      crashed = true;
      pushConsole("error", "The page crashed.");
      if (!agent()) d.toast(t("The page crashed. Reload it to go on."));
      return;
    }
    if (typeof e.why !== "string") return;
    // Some of WebKit's sentences end with a full stop and some do not.
    failed = { url: target, why: e.why.replace(/\.$/, ""), page: e.page === true };
    pushConsole("error", `${target} did not load: ${failed.why}`);
    // The agent or the error page reports it.
    if (!agent() && !failed.page) d.toast(t("{url} did not load: {why}", { url: target, why: failed.why }));
  }

  /** The page's address changed. Typed text stays. */
  function moved(to: string) {
    setUrl(to);
    if (!editing()) setTyped(null);
  }

  /** The main frame shows a new page or an error page. */
  function onPage(f: { id?: string; url?: string; unreachableUrl?: string }) {
    loading = crashed = false;
    mainFrame = f.id ?? null;
    setDialog(null);
    const at = f.unreachableUrl || f.url;
    if (!at) return;
    if (!f.unreachableUrl) failed = null;
    else if (failed?.url !== at) failed = { url: at, why: "the browser could not open it", page: true };
    moved(at);
    setErrors(0);
    setConsole((l) => [...l.slice(-199), { level: "page", text: at, at: now() }]);
    void readHistory();
  }

  function onEvent(e: Record<string, unknown>) {
    if (e.kind === "newWindow" && typeof e.url === "string") {
      if (d.settings().openLinks === "default") void d.api.openExternal(e.url).catch(() => {});
      else void go(e.url, pageProject(), !!agent()).catch(() => {});
      return;
    }
    if (e.kind === "gone") {
      d.toast(t("The browser closed by itself. Open the page again."));
      return void closePage();
    }
    if (e.kind === "load") return onLoad(e);
    if (e.kind !== "cdp") return;
    const p = (e.params ?? {}) as Record<string, unknown>;
    switch (e.method) {
      case "Runtime.consoleAPICalled": {
        const text = consoleText((p.args as RemoteObject[] | undefined) ?? []);
        // console.groupEnd() prints nothing.
        if (text) pushConsole(levelOf(p.type), text);
        break;
      }
      case "Runtime.exceptionThrown": {
        const x = (p.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
        pushConsole("error", x.exception?.description ?? x.text ?? "Uncaught error");
        break;
      }
      case "Log.entryAdded": {
        const line = entryLine((p.entry ?? {}) as Parameters<typeof entryLine>[0]);
        if (line) pushConsole(line.level, line.text);
        break;
      }
      case "Runtime.bindingCalled": {
        const press = acting ? null : keyPress(p);
        if (press) d.onKey?.(press);
        break;
      }
      case "Page.frameNavigated": {
        const f = (p.frame ?? {}) as { id?: string; parentId?: string; url?: string; unreachableUrl?: string };
        if (!f.parentId) onPage(f);
        break;
      }
      case "Page.navigatedWithinDocument":
        if (typeof p.url !== "string" || (mainFrame && p.frameId !== mainFrame)) break;
        moved(p.url);
        void readHistory();
        break;
      case "Page.loadEventFired":
        setBusy(false);
        void info();
        break;
      case "Page.javascriptDialogOpening":
        setDialog({ type: String(p.type ?? "alert"), message: String(p.message ?? "") });
        for (const off of [...held]) off();
        break;
      case "Page.javascriptDialogClosed":
        setDialog(null);
        break;
    }
  }

  /** One DevTools call. Gives up while a dialog is open. */
  function cdp(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (dialog()) return Promise.reject(new DialogOpen());
    if (crashed && method.startsWith("Runtime.")) return Promise.reject(new Error(CRASHED));
    return new Promise((res, rej) => {
      const off = () => rej(new DialogOpen());
      held.add(off);
      void d.api.cdp(method, params).then(res, rej).finally(() => held.delete(off));
    });
  }

  async function info() {
    try {
      const r = evalValue<{ url: string; title: string; ready: string }>(await cdp("Runtime.evaluate", { expression: PAGE_INFO_JS, returnByValue: true }));
      if (!r) return null;
      // Keep the address that failed, not the error page's.
      if (!r.url.startsWith("chrome-error:")) moved(r.url);
      setTitle(r.title);
      return { ...r, url: url() };
    } catch {
      return null;
    }
  }

  /** Whether back and forward work. macOS cannot tell, so both stay on. */
  async function readHistory() {
    const h = (await cdp("Page.getNavigationHistory", {}).catch(() => null)) as { currentIndex?: number; entries?: unknown[] } | null;
    if (h?.entries) setHistory({ back: (h.currentIndex ?? 0) > 0, forward: (h.currentIndex ?? 0) < h.entries.length - 1 });
  }

  async function evalJs<T>(expr: string): Promise<T | null> {
    return evalValue<T>(await cdp("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: false }));
  }

  /** Only one webview can open at a time. */
  let opening: Promise<void> = Promise.resolve();
  function open(target: string, b: Bounds): Promise<void> {
    opening = opening.catch(() => {}).then(async () => {
      await listen();
      await d.api.open(target, b, d.settings().cookies);
    });
    return opening;
  }

  /** Opens `target`. `byAgent`: the user did not ask for it. */
  async function go(target: string, from: string | null = d.project?.() ?? null, byAgent = false) {
    setPageProject(from);
    left = false;
    if (onScreen(from)) d.showTab(byAgent);
    for (let i = 0; i < 20 && onScreen(from) && !host(); i++) await sleep(50);
    const box = bounds();
    setErrors(0);
    // Opened parked unless the tab shows it: the first sync() then places it over the tab.
    await open(target, box && onScreen(from) ? box : parked(box ?? lastBox));
    const first = !opened();
    setOpened(true);
    setUrl(target);
    if (!byAgent || !editing()) setTyped(null);
    if (first) void setup();
    await sync();
    await settle();
  }

  /** Adds the shortcuts to the webview once. macOS uses its menu. */
  async function setup() {
    const keys = d.keys?.() ?? [];
    if (!keys.length) return;
    const source = keysJs(keys);
    try {
      await d.api.cdp("Runtime.addBinding", { name: KEY_BINDING, executionContextName: KEY_WORLD });
      await d.api.cdp("Page.addScriptToEvaluateOnNewDocument", { source, worldName: KEY_WORLD });
      // The open page started without it.
      const tree = (await d.api.cdp("Page.getFrameTree", {})) as { frameTree?: { frame?: { id?: string } } };
      const frameId = tree.frameTree?.frame?.id;
      if (!frameId) return;
      const world = await d.api.cdp("Page.createIsolatedWorld", { frameId, worldName: KEY_WORLD });
      await d.api.cdp("Runtime.evaluate", { expression: source, contextId: world.executionContextId });
    } catch {
      // Pages work without them.
    }
  }

  /** Nothing is open. */
  function reset() {
    setOpened(false);
    setUrl("");
    setTitle("");
    setTyped(null);
    setConsole([]);
    setErrors(0);
    setBusy(false);
    setDialog(null);
    setFrozen(null);
    loading = left = onTop = crashed = false;
    failed = mainFrame = drawn = null;
  }

  async function closePage() {
    reset();
    await d.api.close().catch(() => {});
  }

  /** Closing the tab closes the page, or it would play on unseen. */
  async function tabClosed() {
    if (owner()) left = true;
    else if (opened()) await closePage();
  }

  /** Waits for the page to finish loading (a few quiet polls), up to `ms`. */
  async function settle(ms = 8000) {
    const end = now() + ms;
    let quiet = 0;
    while (now() < end) {
      await sleep(200);
      if (dialog()) return false;
      // A loading page answers late, so the wait has a limit.
      const r = await Promise.race([info(), sleep(Math.max(0, end - now())).then(() => null)]);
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
    await cdp("Page.reload", {}).catch(() => {});
    setErrors(0);
    await settle(6000);
  }
  async function stopLoad() {
    await cdp("Page.stopLoading", {}).catch(() => evalJs("JSON.stringify(window.stop() ?? true)").catch(() => {}));
    loading = false;
    setBusy(false);
  }

  async function mouseClick(x: number, y: number) {
    // Pointer places scale with a smaller page. macOS does this in mac.rs.
    const k = isMac() ? 1 : (drawn?.scale ?? 1);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await cdp("Input.dispatchMouseEvent", { type, x: x * k, y: y * k, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }

  /** Where a click lands, or why it cannot. `what` completes "... does nothing". */
  async function aimAt(ref: string, what: string): Promise<{ at: Aim } | { no: BrowserAnswer }> {
    const c = await evalJs<Probe>(centerJs(ref));
    if (!c) return { no: { ok: false, text: `No element ${ref} on the page. Take a new snapshot.` } };
    if ("state" in c) {
      if (c.state === "hidden") return { no: { ok: false, text: `${ref} is not visible any more. Take a new snapshot.` } };
      return { no: { ok: false, text: `Another element covers ${ref}; it is in the page part. Close it or scroll, then take a new snapshot.`, page: { origin: origin(), text: `covering element: ${c.by}` } } };
    }
    if (c.disabled) return { no: { ok: false, text: `${ref} is disabled, so ${what} does nothing.` } };
    return { at: c };
  }

  /** Types into a field. Lists and date fields are set directly. */
  async function typeAt(ref: string, text: string, submit: boolean, local: boolean): Promise<BrowserAnswer> {
    const aim = await aimAt(ref, "typing");
    if ("no" in aim) return aim.no;
    const c = aim.at;
    const secret = isCredentialField(c);
    // Only type credentials on this computer.
    if (secret && !local) return { ok: false, text: CREDENTIAL_REFUSAL };
    await evalJs(cursorJs(c.x, c.y, secret ? t("typing ••••") : t("typing “{text}”", { text: text.slice(0, 24) }), true)).catch(() => {});
    await sleep(PRESS_BEFORE);
    const choice = await setChoice(ref, c, text);
    if (choice) {
      if (choice.ok && submit) await pressEnter();
      return choice;
    }
    // The element may have moved, so ask again.
    const again = await aimAt(ref, "typing");
    if ("no" in again) return again.no;
    await mouseClick(again.at.x, again.at.y);
    await evalJs(focusJs(ref));
    return typeChars(ref, text, submit, again.at, secret);
  }

  /** Result for a list, read-only or date field. Null when the text must be typed. */
  async function setChoice(ref: string, c: Aim, text: string): Promise<BrowserAnswer | null> {
    if (c.tag === "SELECT") {
      const r = await evalJs<{ option?: string; options?: string[] }>(chooseOptionJs(ref, text));
      if (r?.option !== undefined) return { ok: true, text: `Chose an option in ${ref}.`, page: { origin: origin(), text: `option: ${r.option}` } };
      return { ok: false, text: `${ref} has no such option. Its options are in the page part.`, page: { origin: origin(), text: (r?.options ?? []).join("\n") } };
    }
    if (c.readOnly) return { ok: false, text: `${ref} is read-only.` };
    if (VALUE_TYPES.includes(c.type ?? "")) {
      const r = await evalJs<{ held: boolean }>(setValueJs(ref, text));
      if (!r?.held) return { ok: false, text: `${ref} did not take the text. A date is YYYY-MM-DD, a time HH:MM, a month YYYY-MM, a color #rrggbb.` };
      return { ok: true, text: `Typed ${text.length} characters into ${ref}. The page is now ${url()}.` };
    }
    if (c.takesText === false) return { ok: false, text: `${ref} takes no text. Use browser_click.` };
    return null;
  }

  /** Types the text, reads the field back, and presses Enter only when it fits. */
  async function typeChars(ref: string, text: string, submit: boolean, field: { maxLength?: number }, secret: boolean): Promise<BrowserAnswer> {
    const target = ref || "the focused field";
    await evalJs(aimedFieldJs(ref)).catch(() => {});
    const oneByOne = field.maxLength !== undefined && field.maxLength >= 0 && field.maxLength < text.length;
    if (oneByOne) for (const ch of text) await cdp("Input.insertText", { text: ch });
    else await cdp("Input.insertText", { text });
    const after = await evalJs<{ value: string; moved: boolean }>(FIELD_AFTER_JS);
    const n = text.length;
    // Editors may change line breaks and double spaces.
    const bare = (v: string) => v.replace(/\s+/g, "");
    if (!bare(after?.value ?? "").includes(bare(text))) {
      const no = submit ? " Enter was not pressed." : "";
      if (oneByOne && after?.moved) return { ok: true, text: `Typed ${n} characters one by one; the focus moved on to other fields.${no}` };
      if (secret) return { ok: true, text: `Typed ${n} characters into ${target}, but the field does not hold them as typed.${no}` };
      return { ok: true, text: `Typed ${n} characters into ${target}, but the field holds something else now; it is in the page part.${no}`, page: { origin: origin(), text: `field value: ${(after?.value ?? "").slice(0, 120)}` } };
    }
    if (submit) await pressEnter();
    return { ok: true, text: `Typed ${n} characters into ${target}${submit ? " and pressed Enter" : ""}. The page is now ${url()}.` };
  }

  async function pressEnter() {
    await pressKey("Enter");
    await sleep(250);
    await settle(5000);
  }

  async function pressKey(key: string): Promise<boolean> {
    const ev = keyEvents(key);
    if (!ev) return false;
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...ev });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: ev.key, code: ev.code, windowsVirtualKeyCode: ev.windowsVirtualKeyCode, modifiers: ev.modifiers });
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
  const say = (sid: string, kind: "hold" | "approve" | "browse", target: string) => d.inject(sid, { t: "status", kind, target });

  /** Waits while the user has the browser. `over`: nobody waits any more. */
  async function waitHandBack(sid: string, over: () => boolean): Promise<void> {
    if (takeover() && !over()) say(sid, "hold", t("Waiting for you to hand back the browser"));
    while (takeover() && !over()) await new Promise<void>((r) => resume.push(r));
  }
  const wake = () => resume.splice(0).forEach((f) => f());

  /** How many runs of each session have ended: a call from an ended run must not take the browser. */
  const ended = new Map<string, number>();

  /**
   * The browser belongs to one session at a time; others wait up to BUSY_WAIT_MS for it. False
   * when it stayed busy, or the waiting session's own run ended meanwhile.
   */
  async function claim(sid: string): Promise<boolean> {
    const run = ended.get(sid) ?? 0;
    const until = now() + BUSY_WAIT_MS;
    if (owner() && owner() !== sid) say(sid, "hold", t("Browser busy with {session}", { session: d.titleOf?.(owner()!) ?? t("another session") }));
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
    if (sized === sid) void ownSize();
    setOwner(null);
    if (left) void closePage();
  }

  /** Use the panel's width, or the one from the menu. */
  async function ownSize() {
    sized = drawn = null;
    await d.api.cdp("Emulation.clearDeviceMetricsOverride", {}).catch(() => {});
    await hold();
  }

  /** "in use by <session> · <project>" while a session drives the browser. */
  const ownerLabel = () => {
    const o = owner();
    if (!o) return null;
    return t("in use by {session} · {project}", { session: d.titleOf?.(o) ?? t("another session"), project: folderName(d.projectOf?.(o) ?? null) });
  };

  /** Null: nobody waits any more. */
  async function askSite(sid: string, o: string): Promise<SiteAnswer | null> {
    const id = `site-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const p = new Promise<SiteAnswer | null>((done) => siteWaits.set(id, { sid, done }));
    d.inject(sid, { t: "site", id, origin: o });
    say(sid, "approve", o);
    const decision = await p;
    if (!decision) {
      d.inject(sid, { t: "site", id, origin: o, expired: true });
      return null;
    }
    d.inject(sid, { t: "site", id, origin: o, decision });
    say(sid, "browse", o);
    if (decision !== "once") d.setSettings({ ...d.settings(), sites: { ...d.settings().sites, [o]: decision === "always" ? "allow" : "block" } });
    return decision;
  }

  /** The user answered a site card. */
  function decideSite(id: string, decision: SiteAnswer) {
    siteWaits.get(id)?.done(decision);
    siteWaits.delete(id);
  }

  /** The run is over, so its cards expire. */
  function dropSites(sid: string) {
    for (const [id, w] of siteWaits)
      if (w.sid === sid) {
        siteWaits.delete(id);
        w.done(null);
      }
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
      if (!decision) throw new Error(STOPPED);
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
          const cfg = await d.devFor(sid);
          const up = await runningFor(sid, cfg);
          if (up) return { ok: true, text: reuseText(up) };
          // A starting server needs no new approval.
          return cfg && folderServer(sid, cfg.cwd) ? awaitAddress(sid, cfg) : { ok: false, text: "No dev server is running." };
        }
        return startDev(sid, true);
      }
      case "browser_navigate": {
        const target = s("url");
        const o = originOf(target);
        if (!o) return { ok: false, text: `${target} is not an http(s) address.` };
        const v = await gate(sid, target);
        if (v === "block") return { ok: false, text: `The user blocked ${o}. Do not open it again; tell the user what you wanted to check there.` };
        failed = null;
        await go(target, d.projectOf?.(sid) ?? null, true);
        const i = await info();
        const still = `The browser still shows ${i?.url ?? "the page before it"}.`;
        if (dialog()) throw new DialogOpen();
        const no = failure();
        if (no) return { ok: false, text: `${target} did not load: ${no.why}.${no.page ? "" : ` ${still}`}` };
        if (loading) return { ok: false, text: `${target} has not answered yet. ${still} Wait with browser_wait_for or open it again.` };
        // The title is the page's own text: it goes inside the untrusted fence.
        return { ok: true, text: `Opened ${i?.url ?? target}.`, page: { origin: originOf(i?.url ?? target) ?? o, text: `title: ${i?.title ?? ""}` } };
      }
      case "browser_snapshot": {
        await need();
        const r = await evalJs<{ url: string; title: string; lines: string[]; cut: boolean; before: number; after: number }>(SNAPSHOT_JS);
        if (!r) return { ok: false, text: "The page did not answer." };
        const cut = r.cut ? " The page is too large, so the snapshot stops early and leaves out the rest." : "";
        const long = r.before + r.after > 0 ? ` The page is long: ${r.before} lines above and ${r.after} lines below are left out. Scroll and read again to see them.` : "";
        return { ok: true, text: `Snapshot of ${url()}: ${r.lines.length} lines.${cut}${long} Use the refs with browser_click and browser_type.`, page: { origin: originOf(r.url) ?? origin(), text: [`title: ${r.title}`, ...r.lines].join("\n") } };
      }
      case "browser_click": {
        await need();
        const ref = s("ref");
        const aim = await aimAt(ref, "a click");
        if ("no" in aim) return aim.no;
        // Lists and file inputs open native windows, so a press does nothing.
        if (aim.at.tag === "SELECT") {
          await evalJs(focusJs(ref)).catch(() => {});
          return { ok: true, text: `${ref} is a list. Choose an option with browser_type and the option's text.` };
        }
        if (aim.at.type === "file") return { ok: false, text: `${ref} opens a file dialog, which only the user can use. Ask them to choose the file.` };
        await evalJs(OVERLAY_MARK_JS).catch(() => {});
        await evalJs(cursorJs(aim.at.x, aim.at.y, "", true)).catch(() => {});
        await sleep(PRESS_BEFORE);
        // The element may have moved, so ask again.
        const again = await aimAt(ref, "a click");
        if ("no" in again) return again.no;
        const c = again.at;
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
        const text = s("text");
        const submit = a.submit === true;
        const local = isLocalOrigin(origin(), testExternal());
        if (ref) return typeAt(ref, text, submit, local);
        // No ref: use the focused field.
        const f = await evalJs<FieldInfo & { unreadable?: boolean }>(FOCUSED_FIELD_JS);
        if (!f) return { ok: false, text: "No text field has focus. Click the field with browser_click, or give browser_type the field's ref from browser_snapshot." };
        const secret = !!f.unreadable || isCredentialField(f);
        // Only type credentials on this computer.
        if (!local && secret) return { ok: false, text: CREDENTIAL_REFUSAL };
        if (f.readOnly) return { ok: false, text: "The focused field is read-only." };
        return typeChars("", text, submit, f, secret);
      }
      case "browser_press": {
        await need();
        if (isPasteCombo(s("key"))) return { ok: false, text: PASTE_REFUSAL };
        if (await typesCredential(s("key"))) return { ok: false, text: CREDENTIAL_REFUSAL };
        if (!(await pressKey(s("key")))) return { ok: false, text: `Unknown key ${s("key")}. Use Enter, Tab, Escape, Backspace, Delete, Home, End, PageUp, PageDown, Space, the arrow keys, F1 to F12, a letter, a digit or another single character, with Shift+, Control+, Alt+ or Meta+ in front (e.g. Shift+Tab, Control+a).` };
        await sleep(200);
        await settle(3000);
        return { ok: true, text: `Pressed ${s("key")}.` };
      }
      case "browser_scroll": {
        await need();
        const dir = s("direction") === "up" ? -1 : 1;
        const r = await evalJs<{ moved: boolean; pct?: number }>(scrollJs(dir));
        if (!r?.moved) return { ok: true, text: dir < 0 ? "Nothing moved: it is at the top already." : "Nothing moved: it is at the bottom already." };
        return { ok: true, text: `Scrolled ${dir < 0 ? "up" : "down"}, now at ${r.pct}%.` };
      }
      case "browser_resize": {
        await need();
        const width = Math.round(Number(a.width));
        if (!Number.isFinite(width)) return { ok: false, text: "Give the width in CSS px, e.g. 360 for a phone, or 0 to go back to the panel's size." };
        if (width === 0) {
          await ownSize();
          return { ok: true, text: "The page is back at the panel's size." };
        }
        const given = a.height === undefined || a.height === null ? (await metrics())?.cssVisualViewport?.clientHeight ?? 800 : Number(a.height);
        const w = clamp(width, RESIZE_W);
        const h = clamp(Math.round(Number.isFinite(given) ? given : 800), RESIZE_H);
        sized = sid;
        // Wider than the panel: drawn smaller.
        drawn = { width: w, height: h, scale: Math.min(1, (host() ?? lastBox).w / w) };
        await cdp("Emulation.setDeviceMetricsOverride", { ...drawn, deviceScaleFactor: 0, mobile: false });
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

  /** Dialog text goes into the page part. */
  const dialogPage = (g: { type: string; message: string }) => ({ origin: origin(), text: `${g.type}: ${g.message.slice(0, 500)}` });
  const dialogHelp = (g: { type: string }) =>
    `The page shows a ${g.type} dialog, and nothing else works until it is answered: browser_press Enter accepts it, Escape dismisses it${g.type === "prompt" ? ", browser_type without a ref answers it with a text" : ""}. What it says is in the page part.`;
  async function answerDialog(accept: boolean, promptText?: string) {
    await d.api.cdp("Page.handleJavaScriptDialog", { accept, ...(promptText === undefined ? {} : { promptText }) }).catch(() => {});
    setDialog(null);
    await settle(3000);
  }

  /** An agent call while a dialog is open. Null: none is open. */
  async function atDialog(sid: string, op: BrowserOp, a: Record<string, unknown>): Promise<BrowserAnswer | null> {
    const g = dialog();
    if (!g || op === "dev_server_start") return null;
    if (g.type === "alert") {
      // An alert only has OK, so close it and go on.
      await answerDialog(true);
      const res = await run(sid, op, a);
      return { ...res, text: `${res.text} An alert was open and was closed first; what it said is in the page part.`, page: { origin: res.page?.origin ?? origin(), text: [dialogPage(g).text, ...(res.page ? [res.page.text] : [])].join("\n") } };
    }
    const key = op === "browser_press" ? String(a.key ?? "").toLowerCase() : "";
    const text = op === "browser_type" && !a.ref && g.type === "prompt" ? String(a.text ?? "") : undefined;
    if (key !== "enter" && key !== "escape" && text === undefined) return { ok: false, text: dialogHelp(g), page: dialogPage(g) };
    await answerDialog(key !== "escape", text);
    return { ok: true, text: `${key === "escape" ? "Dismissed" : "Accepted"} the ${g.type} dialog. The page is now ${url()}.` };
  }

  /** A dialog opened during an agent step. Alerts are closed, others go to the agent. */
  async function cutShort(done: boolean): Promise<BrowserAnswer> {
    const g = dialog() ?? { type: "alert", message: "" };
    if (g.type !== "alert") return { ok: done, text: `${done ? "Done. " : ""}${dialogHelp(g)}`, page: dialogPage(g) };
    await answerDialog(true);
    return { ok: done, text: `The page showed an alert${done ? "" : " before the step was done"}, and it was closed; what it said is in the page part. The page is now ${url()}.`, page: dialogPage(g) };
  }

  /** One browser call from the agent: answered whatever happens. */
  async function handle(e: Envelope<Extract<AgentEvent, { t: "browser_call" }>>) {
    const sid = e.sid;
    const attempt = async (): Promise<BrowserAnswer> => {
      try {
        const res = (await atDialog(sid, e.op, e.args)) ?? (await run(sid, e.op, e.args));
        // It opened a moment later, so tell the agent now.
        return dialog() && res.ok && ACTS.has(e.op) ? cutShort(true) : res;
      } catch (err) {
        // Clicks and keys are done when a dialog opens, typed text may not be.
        if (err instanceof DialogOpen) return cutShort(ACTS.has(e.op) && e.op !== "browser_type");
        return { ok: false, text: err instanceof Error ? err.message : String(err) };
      }
    };
    const off: BrowserAnswer = { ok: false, text: STOPPED };
    const run0 = ended.get(sid) ?? 0;
    const over = () => stopped.has(sid) || (ended.get(sid) ?? 0) !== run0;
    let res: BrowserAnswer;
    if (!d.settings().enabled) res = { ok: false, text: "The browser is turned off in Settings › Browser." };
    else if (e.op === "dev_server_start") {
      // Neither the check nor the start touches a page: another session's run must not hold them up.
      if (e.args.check) res = await attempt();
      else if (stopped.has(sid)) res = off;
      else {
        say(sid, "browse", stepLabel(e.op, e.args));
        res = await attempt();
      }
    } else if (stopped.has(sid)) res = off;
    else if (!(await claim(sid))) res = { ok: false, text: "The browser is in use by another session and did not become free within a minute. Carry on without it and try again later, or tell the user what you could not check." };
    else if ((await waitHandBack(sid, over), over())) res = off;
    else {
      say(sid, "browse", stepLabel(e.op, e.args));
      clearTimeout(agentTimer);
      setAgent({ sid, label: stepLabel(e.op, e.args) });
      acting = true;
      res = await attempt();
      acting = false;
      agentTimer = setTimeout(() => setAgent(null), 2500);
    }
    await d.answer(sid, e.id, res).catch(() => {});
  }

  /** Cleans up after an agent's run. */
  function runEnded(sid: string) {
    const drove = owner() === sid;
    ended.set(sid, (ended.get(sid) ?? 0) + 1);
    release(sid);
    stopped.delete(sid);
    onceAllowed.delete(sid);
    dropSites(sid);
    if (takenFrom === sid) handBack();
    else wake();
    if (agent()?.sid === sid) setAgent(null);
    if (drove && opened()) void evalJs(CURSOR_HIDE_JS).catch(() => {});
  }

  function takeOver() {
    takenFrom = agent()?.sid ?? owner();
    setTakeover(true);
    void evalJs(CURSOR_HIDE_JS).catch(() => {});
  }
  function handBack() {
    takenFrom = null;
    setTakeover(false);
    wake();
  }
  function stop() {
    const sid = agent()?.sid ?? owner();
    if (sid) {
      stopped.add(sid);
      dropSites(sid);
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

  const metrics = () => cdp("Page.getLayoutMetrics", {}).catch(() => null) as Promise<Metrics>;

  /** A screenshot for the user, without the agent's cursor. Null on failure. */
  async function userShot(clip: () => Promise<ReturnType<typeof shotClip>>) {
    const sid = d.currentSid();
    if (!sid || !opened()) return void d.toast(t("Open a page first"));
    try {
      await evalJs(CURSOR_HIDE_JS).catch(() => {});
      return await d.api.screenshot(sid, await clip());
    } catch (e) {
      return void d.toast(errText(e));
    }
  }

  async function screenshotToChat() {
    // The chip's picture goes to the model: scaled down like the agent's own screenshots.
    const shot = await userShot(async () => shotClip(await metrics()));
    if (!shot) return;
    d.addExtra({ id: shot.file, label: t("screenshot · {site}", { site: (originOf(url()) ?? url()).replace(/^https?:\/\//, "") }), text: `A screenshot of ${url()} (“${title()}”), saved by NovaCode as ${shot.file}.`, image: shot.file });
    d.toast(t("Screenshot attached to your message"));
  }

  async function saveScreenshot() {
    const shot = await userShot(async () => null);
    if (!shot) return;
    const path = shot.path ?? `shots/${shot.file}`;
    d.toast(t("Screenshot saved: {path}", { path }), shot.path && d.reveal ? { label: t("show in folder"), run: () => d.reveal!(path) } : undefined);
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
    let ended = false;
    try {
      await evalJs(PICK_START_JS);
      for (let i = 0; i < 600 && picking(); i++) {
        await sleep(200);
        const st = await evalJs<PickState>(PICK_POLL_JS).catch(() => null);
        const p = st?.pick;
        if (!p) {
          // A new page drops the picker, so start it again.
          if (st && !st.there) await evalJs(PICK_START_JS).catch(() => {});
          continue;
        }
        ended = true;
        if (p.cancelled) return;
        // Hide the cursor for the picture.
        await evalJs(CURSOR_HIDE_JS).catch(() => {});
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
      // Ended without a pick: give the page its clicks back.
      if (!ended) await evalJs(PICK_CANCEL_JS).catch(() => {});
      setPicking(false);
    }
  }

  async function clearData() {
    try {
      await d.api.clearData();
    } finally {
      // The core closes the page first, so it is gone even when the data could not be deleted.
      reset();
    }
  }

  return {
    opened,
    url,
    title,
    here,
    /** The project of the open page, when it is another one. */
    pageOf: () => (opened() && !here() ? folderName(pageProject()) : null),
    address,
    /** `editAddress` says whether the user types in the address bar. */
    setAddress: (text: string) => void setTyped(text),
    editAddress: setEditing,
    resetAddress: () => void setTyped(null),
    busy,
    history,
    dialog,
    frozen,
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
    setLightbox: (src: string | null) => {
      setLightbox(src);
      void sync();
    },
    testExternal,
    go,
    startDevFromUser,
    back,
    forward,
    reload,
    stopLoad,
    tabClosed,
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

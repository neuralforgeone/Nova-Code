// Test kit: the browser store with a fake core. See realpage-testkit.ts for a real page.

import { createRoot, createSignal } from "solid-js";
import type { AgentEvent, Approvals, BrowserOp, Envelope } from "../../sidecar/protocol.ts";
import { createBrowser, type BrowserAnswer, type BrowserApi, type Bounds, type Extra } from "./browser";
import { DEFAULT_BROWSER, type BrowserSettings } from "./browsercfg";
import { FOCUSED_FIELD_JS, NEW_OVERLAYS_JS, PICK_START_JS } from "./pagejs";

export const SNAP = { url: "http://127.0.0.1:4317/login", title: "Sign in", lines: ['textbox "Email" [ref=e1]', 'textbox "Password" [ref=e2] (password)', 'button "Sign in" [ref=e3]'] };

export const NOVA = "C:/w/nova";
export const OTHER = "C:/w/other";

type Focus = { type?: string; label?: string; id?: string; autocomplete?: string; labelText?: string } | { unreadable: true } | null;

export function harness(o: { sessions?: Record<string, string>; folders?: Record<string, { cwd: string; project: string }>; url?: string; testExternal?: string | null; dev?: boolean; devFails?: string; failPick?: boolean; field?: { label?: string; id?: string; autocomplete?: string; labelText?: string }; focused?: Focus; covered?: () => boolean; approvals?: Approvals; now?: () => number } = {}) {
  const places: boolean[] = [];
  const spots: Bounds[] = [];
  const opens: Bounds[] = [];
  let settings: BrowserSettings = { ...DEFAULT_BROWSER, sites: {} };
  const cdp: { method: string; params: Record<string, unknown> }[] = [];
  const answers: { sid: string; id: string; a: BrowserAnswer }[] = [];
  const injected: AgentEvent[] = [];
  const extras: Extra[] = [];
  let page = o.url ?? "http://127.0.0.1:4317/login";
  let passwordField = true;
  /** Dialog or menu that opens after a click. */
  let overlay: { kind: string; name: string } | null = null;
  let devCb: ((e: Record<string, unknown>) => void) | null = null;
  /** Events from the core. */
  let send: (e: Record<string, unknown>) => void = () => {};
  let onOpen: ((url: string) => void) | null = null;
  const toasts: string[] = [];
  const devStops: string[] = [];
  /** Folder of each dev server start. Each start gets its own port. */
  const starts: string[] = [];
  const [project, setProject] = createSignal<string | null>(NOVA);
  let tabs = 0;
  const api: BrowserApi = {
    open: async (url, b) => {
      opens.push(b);
      if (onOpen) return onOpen(url);
      page = url;
    },
    place: async (b, shown) => {
      places.push(shown);
      spots.push(b);
    },
    close: async () => {},
    cdp: async (method, params) => {
      cdp.push({ method, params });
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 900, clientHeight: 600 } };
      if (method !== "Runtime.evaluate") return {};
      const ex = String(params.expression);
      if (o.failPick && ex === PICK_START_JS) throw new Error("the page script failed");
      const v = (x: unknown) => ({ result: { value: JSON.stringify(x) } });
      if (ex === FOCUSED_FIELD_JS) return v(o.focused === undefined ? { type: "text", label: "Search" } : o.focused);
      if (ex === NEW_OVERLAYS_JS) return v(overlay ? [overlay] : []);
      if (ex.includes("data-nova-ref") && ex.includes("lines")) return v({ ...SNAP, url: page });
      if (ex.includes("location.href, title")) return v({ url: page, title: "Sign in", ready: "complete" });
      if (ex.includes("getBoundingClientRect") && ex.includes("scrollIntoView")) return v({ x: 100, y: 200, tag: "INPUT", type: ex.includes('"e2"') && passwordField ? "password" : "email", label: o.field?.label ?? "Email", id: o.field?.id ?? "", autocomplete: o.field?.autocomplete ?? "", labelText: o.field?.labelText ?? "" });
      if (ex.includes("innerText") && ex.includes("includes")) return v(ex.includes("Signed in"));
      return v(true);
    },
    screenshot: async (sid) => ({ file: `${sid}/1.png`, url: "data:image/png;base64,AA==" }),
    shotRead: async () => "data:image/png;base64,AA==",
    openExternal: async () => {},
    clearData: async () => {},
    testExternal: async () => o.testExternal ?? null,
    events: async (cb) => void (send = cb),
    devStart: async (_sid, cwd, _cmd, _vars, cb) => {
      if (o.devFails) throw new Error(o.devFails);
      devCb = cb;
      starts.push(cwd);
      const url = `http://127.0.0.1:${4316 + starts.length}`;
      if (o.dev !== false) queueMicrotask(() => cb({ sid: "s1", stream: "out", line: `nova-api web: listening on ${url}`, url }));
    },
    devStop: async (sid) => void devStops.push(sid),
    devRunning: async () => [{ sid: "s9", cwd: "C:/w/s9", url: "http://127.0.0.1:4330" }],
  };
  const b = createRoot(() =>
    createBrowser({
      api,
      settings: () => settings,
      setSettings: (s) => (settings = s),
      answer: async (sid, id, a) => void answers.push({ sid, id, a }),
      inject: (_sid, e) => void injected.push(e),
      addExtra: (x) => void extras.push(x),
      currentSid: () => "s1",
      project,
      projectOf: (sid) => o.sessions?.[sid] ?? NOVA,
      approvals: () => o.approvals ?? "ask",
      titleOf: (sid) => (sid === "s1" ? "the first session" : "another"),
      devFor: async (sid) => ({ cwd: o.folders?.[sid]?.cwd ?? "C:/w/wt", command: "npm run dev", vars: {}, project: o.folders?.[sid]?.project }),
      folderOf: (sid) => o.folders?.[sid]?.cwd ?? "C:/w/wt",
      showTab: () => void tabs++,
      showDevLogs: () => {},
      toast: (s) => void toasts.push(s),
      covered: o.covered ?? (() => false),
      sleep: () => new Promise((r) => setTimeout(r, 0)),
      now: o.now,
    }),
  );
  b.setHost({ x: 300, y: 80, w: 900, h: 600 });
  let n = 0;
  const call = async (op: BrowserOp, args: Record<string, unknown> = {}, sid = "s1") => {
    const id = `c${++n}`;
    await b.handle({ sid, t: "browser_call", id, op, args } as Envelope<Extract<AgentEvent, { t: "browser_call" }>>);
    return answers.find((x) => x.id === id)!.a;
  };
  return { b, places, spots, opens, call, tabs: () => tabs, setProject,  cdp, answers, injected, extras, settings: () => settings, setPassword: (v: boolean) => (passwordField = v), setOverlay: (v: { kind: string; name: string } | null) => (overlay = v), devCb: () => devCb, devStops, starts, setPage: (u: string) => (page = u), toasts, send: (e: Record<string, unknown>) => send(e), setOnOpen: (f: ((url: string) => void) | null) => (onOpen = f) };
}

export const tick = () => new Promise((r) => setTimeout(r, 0));

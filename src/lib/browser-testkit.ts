// Test kit: the browser store with a fake core. See realpage-testkit.ts for a real page.

import { createRoot, createSignal } from "solid-js";
import type { AgentEvent, Approvals, BrowserOp, Envelope } from "../../sidecar/protocol.ts";
import { createBrowser, type BrowserAnswer, type BrowserApi, type Bounds, type Extra } from "./browser";
import { DEFAULT_BROWSER, type BrowserSettings } from "./browsercfg";
import { FIELD_AFTER_JS, FOCUSED_FIELD_JS, NEW_OVERLAYS_JS, PICK_CANCEL_JS, PICK_POLL_JS, PICK_START_JS } from "./pagejs";

export const SNAP = { url: "http://127.0.0.1:4317/login", title: "Sign in", lines: ['textbox "Email" [ref=e1]', 'textbox "Password" [ref=e2] (password)', 'button "Sign in" [ref=e3]'] };

export const NOVA = "C:/w/nova";
export const OTHER = "C:/w/other";

type Focus = { type?: string; label?: string; id?: string; autocomplete?: string; labelText?: string } | { unreadable: true } | null;

export function harness(o: { sessions?: Record<string, string>; folders?: Record<string, { cwd: string; project: string }>; url?: string; testExternal?: string | null; dev?: boolean; devFails?: string; failPick?: boolean; pick?: Record<string, unknown>; field?: { label?: string; id?: string; autocomplete?: string; labelText?: string; name?: string; placeholder?: string; title?: string }; focused?: Focus; covered?: () => boolean; approvals?: Approvals; now?: () => number; keys?: string[]; answerCdp?: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>> | undefined } = {}) {
  const places: boolean[] = [];
  /** Mute state of each move, and calls to the core in order. */
  const quiet: boolean[] = [];
  const log: string[] = [];
  const pressed: unknown[] = [];
  const revealed: string[] = [];
  /** Who opened the tab: the agent (true) or the user. */
  const tabsFor: boolean[] = [];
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
  /** The picker in the page, and the next pick. */
  let pickLive = false;
  let pickResult: Record<string, unknown> | null = o.pick ?? null;
  let devCb: ((e: Record<string, unknown>) => void) | null = null;
  /** Events from the core. */
  let send: (e: Record<string, unknown>) => void = () => {};
  let onOpen: ((url: string) => void) | null = null;
  /** Results for the next screenshots. */
  let shot: (() => Promise<never>) | null = null;
  const toasts: string[] = [];
  const actions: ({ label: string; run: () => void } | undefined)[] = [];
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
    place: async (b, shown, hush) => {
      places.push(shown);
      spots.push(b);
      quiet.push(hush);
      log.push(shown ? "show" : "park");
    },
    close: async () => void log.push("close"),
    cdp: async (method, params) => {
      cdp.push({ method, params });
      log.push(method);
      const own = o.answerCdp?.(method, params);
      if (own) return own;
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 900, clientHeight: 600 } };
      if (method !== "Runtime.evaluate") return {};
      const ex = String(params.expression);
      if (o.failPick && ex === PICK_START_JS) throw new Error("the page script failed");
      if (ex === PICK_START_JS) pickLive = true;
      if (ex === PICK_CANCEL_JS) pickLive = false;
      if (ex === PICK_POLL_JS) {
        const pick = pickResult;
        pickResult = null;
        return { result: { value: JSON.stringify({ there: pickLive, pick }) } };
      }
      const v = (x: unknown) => ({ result: { value: JSON.stringify(x) } });
      if (ex === FOCUSED_FIELD_JS) return v(o.focused === undefined ? { type: "text", label: "Search" } : o.focused);
      if (ex === NEW_OVERLAYS_JS) return v(overlay ? [overlay] : []);
      // The last typed text.
      if (ex === FIELD_AFTER_JS) return v({ value: String([...cdp].reverse().find((c) => c.method === "Input.insertText")?.params.text ?? ""), moved: false });
      if (ex.includes("data-nova-ref") && ex.includes("lines")) return v({ ...SNAP, url: page });
      if (ex.includes("location.href, title")) return v({ url: page, title: "Sign in", ready: "complete" });
      if (ex.includes("getBoundingClientRect") && ex.includes("scrollIntoView")) return v({ x: 100, y: 200, tag: "INPUT", type: ex.includes('"e2"') && passwordField ? "password" : "email", label: o.field?.label ?? "Email", id: o.field?.id ?? "", autocomplete: o.field?.autocomplete ?? "", labelText: o.field?.labelText ?? "", name: o.field?.name ?? "", placeholder: o.field?.placeholder ?? "", title: o.field?.title ?? "" });
      if (ex.includes("readerText") && ex.includes("includes")) return v(ex.includes("Signed in"));
      return v(true);
    },
    screenshot: async (sid) => {
      cdp.push({ method: "screenshot", params: {} });
      log.push("screenshot");
      if (shot) return shot();
      return { file: `${sid}/1.png`, url: "data:image/png;base64,AA==", path: `C:/data/shots/${sid}/1.png` };
    },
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
      showTab: (agent) => {
        tabs++;
        tabsFor.push(agent);
      },
      keys: () => o.keys ?? [],
      onKey: (e) => void pressed.push(e),
      reveal: (p) => void revealed.push(p),
      showDevLogs: () => {},
      toast: (s, action) => {
        toasts.push(s);
        actions.push(action);
      },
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
  return { b, places, quiet, log, pressed, revealed, tabsFor, actions, spots, opens, call, tabs: () => tabs, setProject,  cdp, answers, injected, extras, settings: () => settings, setPassword: (v: boolean) => (passwordField = v), setOverlay: (v: { kind: string; name: string } | null) => (overlay = v), devCb: () => devCb, devStops, starts, setPage: (u: string) => (page = u), toasts, send: (e: Record<string, unknown>) => send(e), setOnOpen: (f: ((url: string) => void) | null) => (onOpen = f), navigatePick: () => (pickLive = false), setShot: (f: (() => Promise<never>) | null) => (shot = f) };
}

export const tick = () => new Promise((r) => setTimeout(r, 0));

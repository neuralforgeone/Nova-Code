// Test kit: the browser store on a real page in headless Edge or Chrome.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createRoot } from "solid-js";
import type { AgentEvent, BrowserOp, Envelope } from "../../sidecar/protocol.ts";
import { createBrowser, type BrowserAnswer, type BrowserApi, type Extra } from "./browser";
import { DEFAULT_BROWSER, type BrowserSettings } from "./browsercfg";

const found = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find(existsSync);
/** Browser on this computer, or null. CI skips these tests. */
export const CHROMIUM: string | null = process.env.CI ? null : (found ?? null);

/** DevTools events the core passes on. */
const PASSED_ON = ["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Runtime.bindingCalled", "Log.entryAdded", "Page.loadEventFired", "Page.frameNavigated", "Page.navigatedWithinDocument", "Page.javascriptDialogOpening", "Page.javascriptDialogClosed"];

type Json = Record<string, unknown>;

/** One headless browser with one page. */
async function chromium() {
  const profile = mkdtempSync(path.join(os.tmpdir(), "nova-realpage-"));
  const child = spawn(CHROMIUM!, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--force-device-scale-factor=1", "--window-size=1000,800", "about:blank"], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  const port = await new Promise<string>((res, rej) => {
    let s = "";
    child.stderr.on("data", (d) => {
      s += d;
      const m = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(s);
      if (m) res(m[1]);
    });
    setTimeout(() => rej(new Error("the browser did not start")), 20_000).unref();
  });
  const pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(pages.find((p) => p.type === "page")!.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map<number, (m: { result?: Json; error?: { message: string } }) => void>();
  const heard: ((method: string, params: Json) => void)[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: Json; result?: Json; error?: { message: string } };
    if (m.id === undefined) return heard.forEach((f) => f(m.method!, m.params ?? {}));
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const cdp = (method: string, params: Json = {}) =>
    new Promise<Json>((res, rej) => {
      waiting.set(++id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result ?? {})));
      ws.send(JSON.stringify({ id, method, params }));
    });
  for (const m of ["Runtime.enable", "Page.enable", "Log.enable"]) await cdp(m);
  const close = () => {
    ws.close();
    if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true });
    else child.kill("SIGKILL");
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // Windows may still lock a file. It is in the temp folder.
    }
  };
  return { cdp, hear: (f: (method: string, params: Json) => void) => void heard.push(f), close };
}

export type RealPage = Awaited<ReturnType<typeof realPage>>;

/** The store on a real page. `far`: treat it as another computer. */
export async function realPage(o: { far?: boolean; settings?: Partial<BrowserSettings>; keys?: string[] } = {}) {
  const chrome = await chromium();
  const pages: Record<string, string> = {};
  const server = createServer((req, res) => {
    const html = pages[(req.url ?? "/").split("?")[0]];
    res.writeHead(html === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
    res.end(html ?? "not here");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let settings: BrowserSettings = { ...DEFAULT_BROWSER, sites: o.far ? { [origin]: "allow" } : {}, ...o.settings };
  const answers = new Map<string, BrowserAnswer>();
  const injected: AgentEvent[] = [];
  const extras: Extra[] = [];
  const toasts: string[] = [];
  const pressed: string[] = [];
  let send: (e: Json) => void = () => {};
  const api: BrowserApi = {
    // The core does not wait for the page either.
    open: async (url) => {
      send({ kind: "load", state: "started", url });
      void chrome.cdp("Page.navigate", { url }).then((r) => r.errorText && send({ kind: "load", state: "failed", url, why: "nothing answers at this address", page: true }));
    },
    place: async () => {},
    close: async () => {},
    cdp: chrome.cdp,
    screenshot: async (sid, clip) => {
      const r = await chrome.cdp("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) });
      return { file: `${sid}/1.png`, url: `data:image/png;base64,${String(r.data)}` };
    },
    shotRead: async () => "",
    openExternal: async () => {},
    clearData: async () => {},
    testExternal: async () => (o.far ? origin : null),
    events: async (cb) => {
      send = cb;
      chrome.hear((method, params) => PASSED_ON.includes(method) && cb({ kind: "cdp", method, params }));
    },
    devStart: async () => {},
    devStop: async () => {},
  };
  const b = createRoot(() =>
    createBrowser({
      api,
      settings: () => settings,
      setSettings: (s) => (settings = s),
      answer: async (_sid, id, a) => void answers.set(id, a),
      inject: (_sid, e) => void injected.push(e),
      addExtra: (x) => void extras.push(x),
      currentSid: () => "s1",
      devFor: async () => null,
      showTab: () => {},
      showDevLogs: () => {},
      toast: (s) => void toasts.push(s),
      covered: () => false,
      keys: () => o.keys ?? [],
      onKey: (e) => void pressed.push(e.key),
    }),
  );
  b.setHost({ x: 0, y: 0, w: 1000, h: 800 });
  let n = 0;
  /** One browser tool call. */
  const call = async (op: BrowserOp, args: Json = {}): Promise<BrowserAnswer> => {
    const id = `c${++n}`;
    await b.handle({ sid: "s1", t: "browser_call", id, op, args } as Envelope<Extract<AgentEvent, { t: "browser_call" }>>);
    return answers.get(id)!;
  };
  /** Serves `body` and opens it. */
  const show = async (body: string, name = `/p${++n}`): Promise<BrowserAnswer> => {
    pages[name] = `<!doctype html><html><head><meta charset="utf-8"><title>test page</title></head><body>${body}</body></html>`;
    return call("browser_navigate", { url: origin + name });
  };
  /** Lines the agent reads, without the title. */
  const read = async (): Promise<string[]> => ((await call("browser_snapshot")).page?.text ?? "").split("\n").slice(1);
  /** Ref of the first line with `text`. */
  const refOf = async (text: string): Promise<string> => {
    const line = (await read()).find((l) => l.includes(text));
    const ref = /\[ref=(e\d+)\]/.exec(line ?? "")?.[1];
    if (!ref) throw new Error(`no ref for ${text} in: ${line ?? "nothing"}`);
    return ref;
  };
  /** Result of an expression in the page. */
  const page = async <T>(expression: string): Promise<T> => {
    const r = await chrome.cdp("Runtime.evaluate", { expression, returnByValue: true });
    return (r.result as { value: T }).value;
  };
  const close = () => {
    chrome.close();
    server.close();
  };
  /** A key press by the user. */
  const press = async (key: string, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await chrome.cdp("Input.dispatchKeyEvent", { type, key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers });
    await new Promise((r) => setTimeout(r, 60));
  };
  return { b, call, show, read, refOf, page, press, pressed, origin, pages, injected, extras, toasts, settings: () => settings, cdp: chrome.cdp, close };
}

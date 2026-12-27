import { createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentEvent, Approvals, BrowserOp, Envelope } from "../../sidecar/protocol.ts";
import { createBrowser, PARK_X, placement, type BrowserAnswer, type BrowserApi, type Bounds, type Extra } from "./browser";
import { addressOf, DEFAULT_BROWSER, isLocalOrigin, sanitizeBrowser, siteVerdict, type BrowserSettings } from "./browsercfg";
import { FOCUSED_FIELD_JS, NEW_OVERLAYS_JS, PICK_START_JS } from "./pagejs";

const SNAP = { url: "http://127.0.0.1:4317/login", title: "Sign in", lines: ['textbox "Email" [ref=e1]', 'textbox "Password" [ref=e2] (password)', 'button "Sign in" [ref=e3]'] };

const NOVA = "C:/w/nova";
const OTHER = "C:/w/other";

type Focus = { type?: string; label?: string; id?: string; autocomplete?: string; labelText?: string } | { unreadable: true } | null;

function harness(o: { sessions?: Record<string, string>; folders?: Record<string, { cwd: string; project: string }>; url?: string; testExternal?: string | null; dev?: boolean; devFails?: string; failPick?: boolean; field?: { label?: string; id?: string; autocomplete?: string; labelText?: string }; focused?: Focus; covered?: () => boolean; approvals?: Approvals; now?: () => number } = {}) {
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
  /** A dialog or menu the page shows after a click. */
  let overlay: { kind: string; name: string } | null = null;
  let devCb: ((e: Record<string, unknown>) => void) | null = null;
  /** What the core sends on its event channel, and what a navigation makes it send. */
  let send: (e: Record<string, unknown>) => void = () => {};
  let onOpen: ((url: string) => void) | null = null;
  const toasts: string[] = [];
  const devStops: string[] = [];
  /** The folder each dev server start was given; each start gets its own port, like Vite after a taken one. */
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

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("site rules", () => {
  it("allow this computer, ask or follow the user's rules elsewhere", () => {
    const s = { ...DEFAULT_BROWSER, sites: { "https://docs.example.com": "allow" as const, "https://bad.example": "block" as const } };
    expect(siteVerdict("http://localhost:4317/login", s)).toBe("allow");
    expect(siteVerdict("http://127.0.0.1:8080/", s)).toBe("allow");
    expect(siteVerdict("http://app.localhost/", s)).toBe("allow");
    expect(siteVerdict("https://docs.example.com/x", s)).toBe("allow");
    expect(siteVerdict("https://bad.example/", s)).toBe("block");
    expect(siteVerdict("https://new.example/", s)).toBe("ask");
    expect(siteVerdict("https://new.example/", { ...s, askNewSites: false })).toBe("allow");
    expect(siteVerdict("file:///C:/x.html", s)).toBe("block");
    // The test-only override treats one local origin as external.
    expect(isLocalOrigin("http://127.0.0.1:4318", "http://127.0.0.1:4318")).toBe(false);
    expect(siteVerdict("http://127.0.0.1:4318/", s, "http://127.0.0.1:4318")).toBe("ask");
  });

  it("sanitize settings and addresses", () => {
    expect(sanitizeBrowser(undefined)).toEqual(DEFAULT_BROWSER);
    expect(sanitizeBrowser({ sites: { "https://ok.example": "allow", "nope": "allow", "https://x.example/path": "block" }, cookies: "forever" })).toMatchObject({ sites: { "https://ok.example": "allow" }, cookies: "session" });
    expect(addressOf("localhost:4317/login")).toBe("http://localhost:4317/login");
    expect(addressOf("example.com")).toBe("https://example.com");
    expect(addressOf("javascript:alert(1)")).toBeNull();
  });
});

describe("placing the page over the tab", () => {
  it("moves the native webview only when the tab really moved", async () => {
    const h = harness();
    expect((await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" })).ok).toBe(true);
    await tick();
    const before = h.places.length;
    // The tab is measured every 500 ms; the same bounds must not reach the core.
    h.b.setHost({ x: 300, y: 80, w: 900, h: 600 });
    h.b.setHost({ x: 300, y: 80, w: 900, h: 600 });
    await tick();
    expect(h.places.length).toBe(before);
    h.b.setHost({ x: 320, y: 80, w: 880, h: 600 });
    await tick();
    expect(h.places.length).toBe(before + 1);
  });

  it("a burst of moves while one is placing ends in one more move, not one per frame", async () => {
    const h = harness();
    expect((await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" })).ok).toBe(true);
    await tick();
    const before = h.places.length;
    // A panel drag: a new size every frame.
    for (let i = 1; i <= 20; i++) h.b.setHost({ x: 300, y: 80, w: 900 - i, h: 600 });
    await tick();
    await tick();
    expect(h.places.length - before).toBeLessThanOrEqual(2);
  });

  it("parks the page off screen, at its size, while a panel is dragged or the window resized, and shows it after", async () => {
    let resizing = false;
    const h = harness({ covered: () => resizing });
    expect((await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" })).ok).toBe(true);
    resizing = true;
    await h.b.sync();
    expect(h.places.at(-1)).toBe(false);
    expect(h.spots.at(-1)).toMatchObject({ x: PARK_X, w: 900, h: 600 });
    resizing = false;
    await h.b.sync();
    expect(h.places.at(-1)).toBe(true);
    expect(h.spots.at(-1)).toMatchObject({ x: 300, w: 900 });
  });

  it("parks a page whose tab is closed at the size the tab last had, never hides it", async () => {
    const h = harness();
    expect((await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" })).ok).toBe(true);
    await tick();
    h.b.setHost(null);
    await h.b.sync();
    expect(h.places.at(-1)).toBe(false);
    expect(h.spots.at(-1)).toEqual({ x: PARK_X, y: 80, w: 900, h: 600 });
  });

  it("a page on screen is placed over the tab; a parked one keeps the tab's size", () => {
    const tab = { x: 300, y: 80, w: 900, h: 600 };
    expect(placement(tab, tab, true)).toEqual({ b: tab, shown: true });
    expect(placement(tab, tab, false)).toEqual({ b: { x: PARK_X, y: 80, w: 900, h: 600 }, shown: false });
    expect(placement(null, tab, true)).toEqual({ b: { x: PARK_X, y: 80, w: 900, h: 600 }, shown: false });
  });

  it("the page is not shown while an app layer covers it", async () => {
    const { layer, layerOpen } = await import("./layers");
    const h = harness({ covered: layerOpen });
    expect((await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" })).ok).toBe(true);
    expect(h.b.visible()).toBe(true);
    const dispose = createRoot((d) => (layer(), d));
    expect(h.b.visible()).toBe(false);
    dispose();
    expect(h.b.visible()).toBe(true);
  });
});

describe("the agent's browser calls", () => {
  it("a dev server started again stays running when the one it replaced reports its exit late", async () => {
    const h = harness({ dev: false });
    await h.b.startDevFromUser("s1");
    const first = h.devCb()!;
    await h.b.startDevFromUser("s1");
    const second = h.devCb()!;
    first({ sid: "s1", exit: true });
    expect(h.b.dev().s1).toMatchObject({ running: true });
    second({ sid: "s1", exit: true });
    expect(h.b.dev().s1).toMatchObject({ running: false });
  });

  it("a dev server that cannot be started is not shown as running, and says why", async () => {
    const h = harness({ devFails: "the folder C:/w/wt does not exist" });
    expect(await h.call("dev_server_start")).toEqual({ ok: false, text: "The dev server did not start: the folder C:/w/wt does not exist" });
    expect(h.b.dev().s1).toMatchObject({ running: false });
    // A server it was to replace may still run: it is stopped, not left running unseen.
    expect(h.devStops).toEqual(["s1"]);
  });

  it("dev server, open, snapshot, type, wait and screenshot", async () => {
    const h = harness();
    expect(await h.call("dev_server_start")).toMatchObject({ ok: true, text: "The dev server is running at http://127.0.0.1:4317" });
    expect((await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" })).ok).toBe(true);
    const snap = await h.call("browser_snapshot");
    expect(snap.page?.text).toContain('textbox "Email" [ref=e1]');
    expect(snap.page?.origin).toBe("http://127.0.0.1:4317");
    expect((await h.call("browser_type", { ref: "e1", text: "ada@example.com" })).ok).toBe(true);
    const pw = await h.call("browser_type", { ref: "e2", text: "correct horse", submit: true });
    expect(pw.ok).toBe(true);
    expect(pw.text).not.toContain("correct horse");
    expect(h.cdp.some((c) => c.method === "Input.insertText" && c.params.text === "correct horse")).toBe(true);
    expect(h.cdp.some((c) => c.method === "Input.dispatchKeyEvent" && c.params.key === "Enter")).toBe(true);
    // The visible cursor showed the typing, with the password masked.
    expect(h.cdp.some((c) => String(c.params.expression ?? "").includes("typing ••••"))).toBe(true);
    expect((await h.call("browser_wait_for", { text: "Signed in", timeout_ms: 300 })).ok).toBe(true);
    expect((await h.call("browser_screenshot", { caption: "Sign-in works" })).ok).toBe(true);
    expect(h.injected).toContainEqual(expect.objectContaining({ t: "shot", file: "s1/1.png", caption: "Sign-in works" }));
  });

  it("browser_press sends modifier combos with their modifiers on both key events", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    h.cdp.length = 0;
    expect((await h.call("browser_press", { key: "Shift+Tab" })).ok).toBe(true);
    const shiftTab = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 };
    expect(h.cdp.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params)).toEqual([
      { type: "keyDown", ...shiftTab },
      { type: "keyUp", ...shiftTab },
    ]);
    h.cdp.length = 0;
    expect((await h.call("browser_press", { key: "Control+a" })).ok).toBe(true);
    const selectAll = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 };
    expect(h.cdp.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params)).toEqual([
      { type: "keyDown", ...selectAll },
      { type: "keyUp", ...selectAll },
    ]);
    expect(h.cdp.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  it("Shift+ArrowDown and Shift+ArrowUp send the same command on keyDown only", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    for (const key of ["Shift+ArrowDown", "Shift+ArrowUp"]) {
      h.cdp.length = 0;
      expect((await h.call("browser_press", { key })).ok).toBe(true);
      const sent = h.cdp.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toMatchObject({ type: "keyDown", modifiers: 8, commands: [key === "Shift+ArrowDown" ? "moveDownAndModifySelection" : "moveUpAndModifySelection"] });
      expect(sent[1]).toEqual({ type: "keyUp", key: key.slice(6), code: key.slice(6), windowsVirtualKeyCode: key === "Shift+ArrowDown" ? 40 : 38, modifiers: 8 });
    }
  });

  it("browser_type without a ref types into the focused field, with no click", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    h.cdp.length = 0;
    const r = await h.call("browser_type", { text: "ada", submit: true });
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining("into the focused field and pressed Enter") });
    expect(h.cdp.find((c) => c.method === "Input.insertText")?.params).toEqual({ text: "ada" });
    expect(h.cdp.some((c) => c.method === "Input.dispatchMouseEvent")).toBe(false);
    expect(h.cdp.some((c) => c.method === "Input.dispatchKeyEvent" && c.params.key === "Enter")).toBe(true);
  });

  it("browser_type without a ref fails when no editable field has focus", async () => {
    const h = harness({ focused: null });
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    const r = await h.call("browser_type", { text: "ada" });
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining("No text field has focus") });
    expect(h.cdp.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  it("browser_type without a ref refuses a focused credential field off this computer", async () => {
    const h = harness({ approvals: "full auto", focused: { type: "password", label: "Password" } });
    await h.call("browser_navigate", { url: "https://docs.example.com/login" });
    h.cdp.length = 0;
    const r = await h.call("browser_type", { text: "hunter2" });
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining("does not type credentials") });
    expect(h.cdp.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  it("browser_press refuses a key it does not know and lists the ones it does", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    const r = await h.call("browser_press", { key: "Hyper+a" });
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining("Shift+Tab") });
    expect(r.text).toContain("Hyper+a");
  });

  it("a site off this computer asks first: once, always, block", async () => {
    const h = harness();
    const p = h.call("browser_navigate", { url: "https://docs.example.com/" });
    await tick();
    await tick();
    const card = h.injected.find((e) => e.t === "site") as { id: string; origin: string };
    expect(card.origin).toBe("https://docs.example.com");
    h.b.decideSite(card.id, "always");
    expect((await p).ok).toBe(true);
    expect(h.settings().sites["https://docs.example.com"]).toBe("allow");
    const q = h.call("browser_navigate", { url: "https://bad.example/" });
    await tick();
    await tick();
    const card2 = h.injected.filter((e) => e.t === "site").pop() as { id: string };
    h.b.decideSite(card2.id, "block");
    const r = await q;
    expect(r.ok).toBe(false);
    expect(h.settings().sites["https://bad.example"]).toBe("block");
    // Blocked now: no new card.
    const cards = () => h.injected.filter((e) => e.t === "site").length;
    const before = cards();
    expect((await h.call("browser_navigate", { url: "https://bad.example/again" })).ok).toBe(false);
    expect(cards()).toBe(before);
  });

  it("full auto opens any site without asking; a site the user blocked stays blocked", async () => {
    const h = harness({ approvals: "full auto" });
    expect((await h.call("browser_navigate", { url: "https://docs.example.com/" })).ok).toBe(true);
    expect(h.injected.some((e) => e.t === "site")).toBe(false);
    h.settings().sites["https://bad.example"] = "block";
    expect((await h.call("browser_navigate", { url: "https://bad.example/" })).ok).toBe(false);
    // Typing a password into a site off this computer is still refused.
    h.setPage("https://docs.example.com/login");
    expect((await h.call("browser_type", { ref: "e2", text: "hunter2" })).text).toMatch(/does not type credentials into fields/);
  });

  it("other modes still ask", async () => {
    for (const approvals of ["ask", "auto edits"] as const) {
      const h = harness({ approvals });
      void h.call("browser_navigate", { url: "https://docs.example.com/" });
      await tick();
      await tick();
      expect(h.injected.some((e) => e.t === "site"), approvals).toBe(true);
    }
  });

  it("a click that lands on another site asks before the next page call", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    // A link took the page elsewhere.
    h.setPage("https://elsewhere.example/landing");
    await h.call("browser_click", { ref: "e3" }).catch(() => {});
    const p = h.call("browser_snapshot");
    for (let i = 0; i < 5; i++) await tick();
    const card = h.injected.filter((e) => e.t === "site").pop() as { id: string; origin: string } | undefined;
    expect(card?.origin).toBe("https://elsewhere.example");
    h.b.decideSite(card!.id, "block");
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.text).toContain("blocked https://elsewhere.example");
  });

  it("page-authored text (title, element labels) stays inside the page part", async () => {
    const h = harness();
    const r = await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    expect(r.text).not.toContain("Sign in");
    expect(r.page?.text).toContain("title: Sign in");
    const c = await h.call("browser_click", { ref: "e3" });
    expect(c.text).not.toContain("Email");
    expect(c.page?.text).toContain("clicked element");
  });

  it("a click that opens a dialog says so, and the dialog's name stays in the page part", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    h.setOverlay({ kind: "dialog", name: "Delete post?" });
    const r = await h.call("browser_click", { ref: "e3" });
    expect(r.text).toContain("A dialog opened");
    expect(r.text).not.toContain("Delete post?");
    expect(r.page?.text).toContain('dialog opened: "Delete post?"');
    h.setOverlay(null);
    const quiet = await h.call("browser_click", { ref: "e3" });
    expect(quiet.text).not.toContain("opened");
    expect(quiet.page?.text).not.toContain("opened");
  });

  it("never types a password into a site that is not on this computer", async () => {
    const h = harness({ url: "http://127.0.0.1:4318/login", testExternal: "http://127.0.0.1:4318" });
    const p = h.call("browser_navigate", { url: "http://127.0.0.1:4318/login" });
    await tick();
    await tick();
    h.b.decideSite((h.injected.find((e) => e.t === "site") as { id: string }).id, "once");
    await p;
    const r = await h.call("browser_type", { ref: "e2", text: "correct horse" });
    expect(r.ok).toBe(false);
    expect(h.cdp.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  it("never types into a credential-looking field on a site that is not on this computer", async () => {
    const cases = [
      [{ label: "API key" }, false],
      [{ label: "Search" }, true],
      [{ id: "otp-input" }, false],
      [{ autocomplete: "one-time-code" }, false],
      [{ labelText: "Access token" }, false],
      [{ label: "Search", id: "q", autocomplete: "off" }, true],
      [{ labelText: "Search tokens" }, true],
      [{ label: "Search", id: "search", autocomplete: "search" }, true],
      [{ id: "user_token" }, false],
      [{ autocomplete: "current-password" }, false],
      [{ autocomplete: "new-password" }, false],
      [{ autocomplete: "section-login one-time-code" }, false],
      [{ labelText: "Password manager search" }, false],
    ] as const;
    for (const [field, typed] of cases) {
      const h = harness({ url: "http://127.0.0.1:4318/login", testExternal: "http://127.0.0.1:4318", field });
      h.setPassword(false);
      const p = h.call("browser_navigate", { url: "http://127.0.0.1:4318/login" });
      await tick();
      await tick();
      h.b.decideSite((h.injected.find((e) => e.t === "site") as { id: string }).id, "once");
      await p;
      const r = await h.call("browser_type", { ref: "e2", text: "sk-123" });
      expect(r.ok).toBe(typed);
      expect(h.cdp.some((c) => c.method === "Input.insertText")).toBe(typed);
    }
  });

  it("take over waits at the next step; stop ends the browser for the run", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    h.b.takeOver();
    let done = false;
    const p = h.call("browser_snapshot").then((a) => ((done = true), a));
    await tick();
    expect(done).toBe(false);
    h.b.handBack();
    expect((await p).ok).toBe(true);
    // Stop: this and later calls in the run fail, with a clear message.
    h.b.takeOver();
    const q = h.call("browser_click", { ref: "e3" });
    await tick();
    h.b.stop();
    const r = await q;
    expect(r.ok).toBe(false);
    expect(r.text).toContain("stopped the browser");
    expect((await h.call("browser_snapshot")).ok).toBe(false);
    // The next run may use it again.
    h.b.runEnded("s1");
    expect((await h.call("browser_snapshot")).ok).toBe(true);
  });

  it("stop during a takeover hold ends the run after the agent's banner has cleared", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    h.b.takeOver();
    const q = h.call("browser_snapshot");
    await new Promise((r) => setTimeout(r, 2600));
    expect(h.b.agent()).toBeNull();
    h.b.stop();
    const r = await q;
    expect(r.ok).toBe(false);
    expect(r.text).toContain("stopped the browser");
  });

  it("waits on the user show as waiting states, not as work", async () => {
    const h = harness();
    const p = h.call("browser_navigate", { url: "https://docs.example.com/" });
    for (let i = 0; i < 4; i++) await tick();
    expect(h.injected.filter((e) => e.t === "status").pop()).toMatchObject({ kind: "approve", target: "https://docs.example.com" });
    h.b.decideSite((h.injected.find((e) => e.t === "site") as { id: string }).id, "once");
    await p;
    h.b.takeOver();
    const q = h.call("browser_snapshot");
    await tick();
    expect(h.injected.filter((e) => e.t === "status").pop()).toMatchObject({ kind: "hold", target: "Waiting for you to hand back the browser" });
    h.b.handBack();
    await q;
  });

  it("the browser belongs to one session; another waits with Browser busy", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    expect(h.b.owner()).toBe("s1");
    let done = false;
    const other = h.b.handle({ sid: "s2", t: "browser_call", id: "x1", op: "browser_snapshot", args: {} } as never).then(() => (done = true));
    for (let i = 0; i < 4; i++) await tick();
    expect(done).toBe(false);
    expect(h.injected.filter((e) => e.t === "status").pop()).toMatchObject({ kind: "hold", target: "Browser busy with the first session" });
    h.b.runEnded("s1");
    await other;
    expect(h.b.owner()).toBe("s2");
  });

  it("a dev server starts while another session holds the browser", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" }, "s2");
    expect(await h.call("dev_server_start")).toMatchObject({ ok: true });
    expect(h.b.owner()).toBe("s2");
  });

  it("a call for a busy browser gives up after a minute instead of waiting forever", async () => {
    let at = 0;
    const h = harness({ now: () => at });
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" }, "s2");
    const p = h.call("browser_snapshot");
    await tick();
    at = 61_000;
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.text).toContain("another session");
    expect(h.b.owner()).toBe("s2");
  });

  it("a run that ends while it waits for the browser does not take it later", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" }, "s2");
    const p = h.call("browser_snapshot");
    await tick();
    h.b.runEnded("s1");
    h.b.runEnded("s2");
    expect((await p).ok).toBe(false);
    expect(h.b.owner()).toBeNull();
  });

  it("the switch off answers every call with why", async () => {
    const h = harness();
    h.b.setViewport("mobile");
    expect(h.settings().viewport).toBe("mobile");
    const s = h.settings();
    s.enabled = false;
    expect((await h.call("browser_snapshot")).text).toContain("turned off");
  });

  it("a server another folder of the project runs is not reused: the session starts its own", async () => {
    const h = harness({ folders: { s1: { cwd: "C:/w/wt", project: NOVA }, s2: { cwd: "C:/w/other", project: NOVA } } });
    expect((await h.call("dev_server_start", {}, "s2")).text).toBe("The dev server is running at http://127.0.0.1:4317");
    h.b.runEnded("s2");
    // The check mode says none is running, so the approval card runs.
    expect(await h.call("dev_server_start", { check: true })).toEqual({ ok: false, text: "No dev server is running." });
    expect(await h.call("dev_server_start")).toMatchObject({ ok: true, text: "The dev server is running at http://127.0.0.1:4318" });
    expect(h.starts).toEqual(["C:/w/other", "C:/w/wt"]);
  });

  it("a server another session started in the same folder is reused", async () => {
    const h = harness({ folders: { s1: { cwd: "C:/w/wt", project: NOVA }, s2: { cwd: "C:/w/wt", project: NOVA } } });
    await h.call("dev_server_start", {}, "s2");
    h.b.runEnded("s2");
    expect(await h.call("dev_server_start", { check: true })).toMatchObject({ ok: true, text: "The dev server is already running at http://127.0.0.1:4317 (use it; do not start another one)" });
    expect(await h.call("dev_server_start")).toMatchObject({ ok: true, text: "The dev server is running at http://127.0.0.1:4317" });
    expect(h.starts).toEqual(["C:/w/wt"]);
  });

  it("a session's own start that fails names the other folder's server for the project", async () => {
    const h = harness({ dev: false, folders: { s1: { cwd: "C:/w/wt", project: NOVA }, s2: { cwd: "C:/w/other", project: NOVA } } });
    const first = h.call("dev_server_start", {}, "s2");
    await tick();
    h.devCb()!({ sid: "s2", stream: "out", line: "listening on http://127.0.0.1:4317", url: "http://127.0.0.1:4317" });
    expect((await first).ok).toBe(true);
    h.b.runEnded("s2");
    const p = h.call("dev_server_start");
    await tick();
    h.devCb()!({ sid: "s1", exit: true });
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.text).toContain("The project's dev server from other is running at http://127.0.0.1:4317, but it serves that folder's files, not this session's.");
  });

  it("a dev server that never prints an address reports its output", async () => {
    const h = harness({ dev: false });
    const p = h.call("dev_server_start");
    await tick();
    h.devCb()!({ sid: "s1", stream: "err", line: "Error: Cannot find module web/server.mjs" });
    h.devCb()!({ sid: "s1", exit: true });
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.page?.text).toContain("Cannot find module");
  });

  it("dev servers the core still runs after a reload show as running", async () => {
    const h = harness();
    await tick();
    expect(h.b.dev().s9).toMatchObject({ running: true, url: "http://127.0.0.1:4330", cwd: "C:/w/s9" });
  });

  it("a picker that cannot start is not left pressed", async () => {
    const h = harness({ failPick: true });
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    await h.b.pick().catch(() => {});
    expect(h.b.picking()).toBe(false);
  });

  it("screenshot to chat and the picker add composer chips", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: "http://127.0.0.1:4317/login" });
    await h.b.screenshotToChat();
    expect(h.extras[0]).toMatchObject({ image: "s1/1.png" });
    expect(h.extras[0].label).toContain("127.0.0.1:4317");
  });
});

describe("a page that does not load (macOS reports these)", () => {
  const DEAD = "http://127.0.0.1:9/";
  const why = "Could not connect to the server";

  it("tells the agent why, and which page is still there", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: SNAP.url });
    h.setOnOpen(() => {
      h.send({ kind: "load", state: "started" });
      setTimeout(() => h.send({ kind: "load", state: "failed", url: DEAD, why: `${why}.` }), 5);
    });
    const r = await h.call("browser_navigate", { url: DEAD });
    expect(r).toMatchObject({ ok: false, text: `${DEAD} did not load: ${why}. The browser still shows ${SNAP.url}.` });
    expect(h.b.errors()).toBe(1);
    expect(h.toasts).toEqual([]);
    // The next page that does load is not blamed for it.
    h.setOnOpen(null);
    expect((await h.call("browser_navigate", { url: SNAP.url })).ok).toBe(true);
  });

  it("tells the user in a toast; a load stopped by another one is not a failure", async () => {
    const h = harness();
    await h.b.go(SNAP.url);
    h.send({ kind: "load", state: "started" });
    h.send({ kind: "load", state: "failed", url: DEAD, why: null });
    expect(h.toasts).toEqual([]);
    h.send({ kind: "load", state: "failed", url: DEAD, why });
    expect(h.toasts).toEqual([`${DEAD} did not load: ${why}`]);
  });

  it("waits for a slow page instead of reading the one before it", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: SNAP.url });
    const slow = "http://127.0.0.1:4317/slow";
    h.setOnOpen(() => {
      h.send({ kind: "load", state: "started" });
      setTimeout(() => {
        h.setPage(slow);
        h.send({ kind: "cdp", method: "Page.frameNavigated", params: { frame: { url: slow } } });
      }, 60);
    });
    expect(await h.call("browser_navigate", { url: slow })).toMatchObject({ ok: true, text: `Opened ${slow}.` });
  });
});

describe("browser_resize", () => {
  const NAV = { url: "http://127.0.0.1:4317/login" };
  const emulation = (h: ReturnType<typeof harness>) => h.cdp.filter((c) => c.method.startsWith("Emulation.")).map((c) => [c.method, c.params]);

  it("sets the viewport in CSS px; the height defaults to the current one", async () => {
    const h = harness();
    await h.call("browser_navigate", NAV);
    expect(await h.call("browser_resize", { width: 360 })).toEqual({ ok: true, text: "The page is now 360×600 CSS px. browser_resize with width 0 goes back to the panel size." });
    expect(emulation(h)).toEqual([["Emulation.setDeviceMetricsOverride", { width: 360, height: 600, deviceScaleFactor: 0, mobile: false }]]);
    h.cdp.length = 0;
    expect((await h.call("browser_resize", { width: 1280, height: 800 })).text).toBe("The page is now 1280×800 CSS px. browser_resize with width 0 goes back to the panel size.");
    expect(emulation(h)).toEqual([["Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 0, mobile: false }]]);
  });

  it("clamps the width to 240-3840 and the height to 240-2160", async () => {
    const h = harness();
    await h.call("browser_navigate", NAV);
    await h.call("browser_resize", { width: 100, height: 100 });
    await h.call("browser_resize", { width: 5000, height: 9999 });
    expect(emulation(h).map(([, p]) => [(p as { width: number }).width, (p as { height: number }).height])).toEqual([[240, 240], [3840, 2160]]);
  });

  it("width 0 clears the override; the run's end clears it too", async () => {
    const h = harness();
    await h.call("browser_navigate", NAV);
    await h.call("browser_resize", { width: 360 });
    h.cdp.length = 0;
    expect((await h.call("browser_resize", { width: 0 })).ok).toBe(true);
    expect(emulation(h)).toEqual([["Emulation.clearDeviceMetricsOverride", {}]]);
    await h.call("browser_resize", { width: 360 });
    h.cdp.length = 0;
    h.b.runEnded("s1");
    expect(emulation(h)).toEqual([["Emulation.clearDeviceMetricsOverride", {}]]);
  });

  it("refuses a width that is not a number, and needs an open page", async () => {
    const h = harness();
    expect((await h.call("browser_resize", { width: 360 })).ok).toBe(false);
    await h.call("browser_navigate", NAV);
    expect(await h.call("browser_resize", { width: "wide" })).toMatchObject({ ok: false, text: expect.stringContaining("CSS px") });
    expect(emulation(h)).toEqual([]);
  });
});

describe("the browser and the project on screen", () => {
  const NAV = { url: "http://127.0.0.1:4317/login" };

  it("an agent navigation from another project does not open the tab and parks the page off screen", async () => {
    const h = harness({ sessions: { s2: OTHER } });
    expect((await h.call("browser_navigate", NAV, "s2")).ok).toBe(true);
    await tick();
    expect(h.tabs()).toBe(0);
    expect(h.opens[0].x).toBeLessThan(0);
    expect(h.places[h.places.length - 1]).toBe(false);
    expect(h.spots[h.spots.length - 1].x).toBeLessThan(0);
  });

  it("an agent navigation from the project on screen opens the tab and shows the page", async () => {
    const h = harness({ sessions: { s1: NOVA } });
    expect((await h.call("browser_navigate", NAV)).ok).toBe(true);
    await tick();
    expect(h.tabs()).toBe(1);
    expect(h.places[h.places.length - 1]).toBe(true);
  });

  it("switching to the project whose session loaded the page shows it", async () => {
    const h = harness({ sessions: { s2: OTHER } });
    await h.call("browser_navigate", NAV, "s2");
    h.setProject(OTHER);
    await h.b.sync();
    expect(h.places[h.places.length - 1]).toBe(true);
  });

  it("names the session and project that use the browser while the session owns it", async () => {
    const h = harness({ sessions: { s2: OTHER } });
    expect(h.b.ownerLabel()).toBeNull();
    await h.call("browser_navigate", NAV, "s2");
    expect(h.b.ownerLabel()).toBe("in use by another · other");
    h.b.runEnded("s2");
    expect(h.b.ownerLabel()).toBeNull();
  });
});

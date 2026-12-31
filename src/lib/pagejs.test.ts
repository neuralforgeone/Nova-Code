import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentEvent, BrowserOp, Envelope } from "../../sidecar/protocol.ts";
import { createBrowser, type BrowserAnswer, type BrowserApi } from "./browser";
import { DEFAULT_BROWSER, type BrowserSettings } from "./browsercfg";
import { centerJs, FOCUSED_FIELD_JS, focusJs, keyEvents, NEW_OVERLAYS_JS, OVERLAY_MARK_JS, SNAPSHOT_JS } from "./pagejs";

// A small DOM stand-in (the test environment has no DOM): enough for the page scripts,
// with open shadow roots, same-origin frames, focus and element rectangles.
interface Rect { left: number; top: number; width: number; height: number }
interface Scope { activeElement: Node_ | null; host: Node_ | null; children: Node_[]; childNodes: Node_[]; body?: Node_; documentElement?: Node_; title?: string; readyState: string; elementFromPoint(x: number, y: number): Node_ | null; createRange(): unknown; getSelection(): unknown }

/** All elements, to find a parent. */
const ALL: Node_[] = [];

/** Topmost element at a point. */
function hitAt(nodes: Node_[], x: number, y: number, shadow: boolean): Node_ | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const r = n.rect;
    if (!r || n.css.display === "none" || !(x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height)) continue;
    return hitAt(n.kids, x, y, shadow) ?? (shadow && n.shadowRoot ? hitAt(n.shadowRoot.children, x, y, true) : null) ?? n;
  }
  return null;
}

/** Like the DOM's HTMLCollection: indexed and iterable, with no array methods. */
function collection<T>(a: T[]) {
  const c = { length: a.length, item: (i: number) => a[i] ?? null, [Symbol.iterator]: () => a[Symbol.iterator]() } as unknown as Record<number, T> & { length: number };
  a.forEach((x, i) => (c[i] = x));
  return c;
}

class Node_ {
  kids: Node_[] = [];
  get children() { return collection(this.kids); }
  attrs: Record<string, string> = {};
  css: Record<string, string> = {};
  shadowRoot: Scope | null = null;
  contentDocument: Scope | null = null;
  labels: Node_[] = [];
  value = "";
  textContent = "";
  rect: Rect | null = { left: 0, top: 0, width: 100, height: 20 };
  clientLeft = 0;
  clientTop = 0;
  scope: Scope;
  tagName: string;
  constructor(tagName: string, scope: Scope) {
    this.tagName = tagName.toUpperCase();
    this.scope = scope;
    ALL.push(this);
  }
  /** Its parent or shadow root. */
  get parentNode(): Node_ | Scope | null {
    for (const p of ALL) {
      if (p.kids.includes(this)) return p;
      if (p.shadowRoot?.children.includes(this)) return p.shadowRoot;
    }
    return null;
  }
  getClientRects(): Rect[] { return this.rect ? [this.rect] : []; }
  getRootNode(): Scope { return this.scope; }
  matches(sel: string): boolean { return sel === ":disabled" && "disabled" in this.attrs; }
  nodeType = 1;
  /** Its own text first, then its element children, as the DOM lists them. */
  get childNodes(): { nodeType: number; textContent: string }[] {
    return [...(this.textContent ? [{ nodeType: 3, textContent: this.textContent }] : []), ...this.kids];
  }
  get id() { return this.attrs.id ?? ""; }
  get type() { return (this.attrs.type ?? (this.tagName === "INPUT" ? "text" : "")).toLowerCase(); }
  getAttribute(n: string) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n: string, v: string) { this.attrs[n] = String(v); }
  removeAttribute(n: string) { delete this.attrs[n]; }
  hasAttribute(n: string) { return n in this.attrs; }
  matches(selector: string) { return selector === ":disabled" && this.hasAttribute("disabled"); }
  get isContentEditable() { const v = this.attrs.contenteditable; return v !== undefined && v !== "false"; }
  getBoundingClientRect(): Rect { return this.rect ?? { left: 0, top: 0, width: 0, height: 0 }; }
  scrollIntoView() {}
  select() {}
  focus() {
    let s: Scope = this.scope;
    let el: Node_ = this;
    for (;;) {
      s.activeElement = el;
      if (!s.host) break;
      el = s.host;
      s = el.scope;
    }
  }
  append(...nodes: Node_[]) { for (const n of nodes) this.kids.push(n); return this; }
}

function makeScope(host: Node_ | null = null): Scope {
  const children: Node_[] = [];
  return {
    activeElement: null,
    host,
    children,
    childNodes: children,
    readyState: "complete",
    // Real selection is tested in page-act.real.test.ts.
    createRange: () => ({ selectNodeContents() {} }),
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    elementFromPoint(x: number, y: number) {
      // Always look inside the body.
      return hitAt(this.body ? this.body.kids : this.children, x, y, this.host !== null);
    },
  };
}

function element(tag: string, scope: Scope, attrs: Record<string, string> = {}, text = "") {
  const n = new Node_(tag, scope);
  Object.assign(n.attrs, attrs);
  n.textContent = text;
  return n;
}

/** A page: body > faceplate-textarea-input (open shadow root: textarea, contenteditable, Post button), then a light-DOM Cancel button. */
function samplePage() {
  const doc: Scope = makeScope();
  const html = element("html", doc);
  const body = element("body", doc);
  doc.documentElement = html;
  doc.body = body;
  doc.title = "Submit a post";
  html.append(body);
  const host = element("faceplate-textarea-input", doc);
  const shadow = makeScope(host);
  host.shadowRoot = shadow;
  const textarea = element("textarea", shadow, { "aria-label": "Post body" });
  const rich = element("div", shadow, { contenteditable: "true", "aria-label": "Rich text" });
  const post = element("button", shadow, {}, "Post");
  shadow.children.push(textarea, rich, post);
  const cancel = element("button", doc, {}, "Cancel");
  cancel.rect = { left: 0, top: 40, width: 100, height: 20 };
  body.append(host, cancel);
  return { doc, body, host, textarea, post, cancel };
}

/** Window per document, where page scripts keep state. */
const WINDOWS = new WeakMap<Scope, Record<string, unknown>>();

function runRaw(script: string, doc: Scope, href = "http://127.0.0.1:4317/post"): string {
  const gcs = (el: Node_) => ({ visibility: el.css.visibility ?? "visible", display: el.css.display ?? "block", cursor: el.css.cursor ?? "auto" });
  if (!WINDOWS.has(doc)) WINDOWS.set(doc, {});
  return new Function("document", "location", "getComputedStyle", "window", `return ${script};`)(doc, { href }, gcs, WINDOWS.get(doc)) as string;
}

function runPageScript(script: string, doc: Scope) {
  return JSON.parse(runRaw(script, doc));
}

/** A login form: the password field sits in an open shadow root, a light-DOM button follows. */
function shadowLoginPage() {
  const doc: Scope = makeScope();
  const html = element("html", doc);
  const body = element("body", doc);
  doc.documentElement = html;
  doc.body = body;
  doc.title = "Sign in";
  html.append(body);
  const host = element("login-form", doc);
  const shadow = makeScope(host);
  host.shadowRoot = shadow;
  const password = element("input", shadow, { type: "password", "aria-label": "Password" });
  shadow.children.push(password);
  const signIn = element("button", doc, {}, "Sign in");
  signIn.rect = { left: 0, top: 40, width: 100, height: 20 };
  body.append(host, signIn);
  return { doc };
}

/** A comment box like Reddit's: a contenteditable editor inside the shadow root of a custom element. */
function composerPage() {
  const doc = makeScope();
  const html = element("html", doc);
  const body = element("body", doc);
  doc.documentElement = html;
  doc.body = body;
  html.append(body);
  const host = element("shreddit-composer", doc);
  const shadow = makeScope(host);
  host.shadowRoot = shadow;
  const editor = element("div", shadow, { contenteditable: "true", "aria-placeholder": "Join the conversation" });
  shadow.children.push(editor);
  body.append(host);
  return { doc, host, editor };
}

/** A browser whose page is the stand-in DOM: every page script runs for real. */
function pageBrowser(doc: Scope, url: string) {
  const cdp: { method: string; params: Record<string, unknown> }[] = [];
  const api: BrowserApi = {
    open: async () => {},
    place: async () => {},
    close: async () => {},
    cdp: async (method, params) => {
      cdp.push({ method, params });
      if (method !== "Runtime.evaluate") return {};
      return { result: { value: runRaw(String(params.expression), doc, url) } };
    },
    screenshot: async () => ({ file: "", url: "" }),
    shotRead: async () => "",
    openExternal: async () => {},
    clearData: async () => {},
    testExternal: async () => null,
    events: async () => {},
    devStart: async () => {},
    devStop: async () => {},
  };
  let settings: BrowserSettings = { ...DEFAULT_BROWSER, sites: {} };
  const answers = new Map<string, BrowserAnswer>();
  const b = createRoot(() =>
    createBrowser({
      api,
      settings: () => settings,
      setSettings: (s) => (settings = s),
      answer: async (_sid, id, a) => void answers.set(id, a),
      inject: () => {},
      addExtra: () => {},
      currentSid: () => "s1",
      approvals: () => "full auto",
      titleOf: () => "s1",
      devFor: async () => ({ cwd: "C:/w/wt", command: "npm run dev", vars: {} }),
      showTab: () => {},
      showDevLogs: () => {},
      toast: () => {},
      covered: () => false,
      sleep: () => new Promise((r) => setTimeout(r, 0)),
    }),
  );
  b.setHost({ x: 300, y: 80, w: 900, h: 600 });
  let n = 0;
  const call = async (op: BrowserOp, args: Record<string, unknown> = {}): Promise<BrowserAnswer> => {
    const id = `c${++n}`;
    await b.handle({ sid: "s1", t: "browser_call", id, op, args } as Envelope<Extract<AgentEvent, { t: "browser_call" }>>);
    return answers.get(id)!;
  };
  return { call, cdp, focus: (ref: string) => runRaw(focusJs(ref), doc, url) };
}

const LOCAL = "http://127.0.0.1:4317/login";
const SITE = "https://docs.example.com/login";

describe("page scripts reach into shadow roots and frames", () => {
  it("the snapshot lists the shadow textarea, the contenteditable and the Post button with refs", () => {
    const p = samplePage();
    const snap = runPageScript(SNAPSHOT_JS, p.doc);
    expect(snap.lines).toEqual([
      'textbox "Post body" [ref=e1]',
      'textbox "Rich text" [ref=e2]',
      'button "Post" [ref=e3]',
      'button "Cancel" [ref=e4]',
    ]);
  });

  it("a shadow ref is clickable: its center is in the viewport", () => {
    const p = samplePage();
    runPageScript(SNAPSHOT_JS, p.doc);
    const c = runPageScript(centerJs("e3"), p.doc);
    expect(c).toMatchObject({ x: 50, y: 10, tag: "BUTTON", label: "Post" });
  });

  it("a ref inside a same-origin iframe is offset by the frame's position", () => {
    const p = samplePage();
    const frameDoc = makeScope();
    const fhtml = element("html", frameDoc);
    const fbody = element("body", frameDoc);
    frameDoc.documentElement = fhtml;
    frameDoc.body = fbody;
    const inner = element("button", frameDoc, {}, "Inside");
    inner.rect = { left: 10, top: 10, width: 100, height: 20 };
    fbody.append(inner);
    fhtml.append(fbody);
    const frame = element("iframe", p.doc);
    frame.rect = { left: 50, top: 300, width: 400, height: 200 };
    frame.contentDocument = frameDoc;
    p.body.append(frame);
    const snap = runPageScript(SNAPSHOT_JS, p.doc);
    expect(snap.lines.at(-1)).toBe('button "Inside" [ref=e5]');
    expect(runPageScript(centerJs("e5"), p.doc)).toMatchObject({ x: 110, y: 320, label: "Inside" });
  });

  it("focusing a shadow field marks it as focused in the snapshot", () => {
    const p = samplePage();
    runPageScript(SNAPSHOT_JS, p.doc);
    expect(runPageScript(focusJs("e1"), p.doc)).toBe(true);
    const snap = runPageScript(SNAPSHOT_JS, p.doc);
    expect(snap.lines[0]).toBe('textbox "Post body" [ref=e1] [focused]');
    expect(snap.lines.filter((l: string) => l.includes("[focused]"))).toHaveLength(1);
    expect(p.host.shadowRoot!.activeElement).toBe(p.textarea);
  });

  it("a named container is a line with its role and name, and the controls inside it keep their refs", () => {
    const doc = makeScope();
    const html = element("html", doc);
    const body = element("body", doc);
    doc.documentElement = html;
    doc.body = body;
    html.append(body);
    const article = element("article", doc, { "aria-label": "Comment by ada" });
    article.append(element("button", doc, {}, "Reply"), element("textarea", doc, { "aria-label": "Reply box" }));
    const region = element("div", doc, { role: "region", "aria-label": "Comments" });
    region.append(element("button", doc, {}, "Edit"));
    body.append(article, region);
    expect(runPageScript(SNAPSHOT_JS, doc).lines).toEqual([
      'article "Comment by ada"',
      'button "Reply" [ref=e1]',
      'textbox "Reply box" [ref=e2]',
      'region "Comments"',
      'button "Edit" [ref=e3]',
    ]);
  });

  it("style and script text is not part of a name or a text line", () => {
    const doc = makeScope();
    const html = element("html", doc);
    const body = element("body", doc);
    doc.documentElement = html;
    doc.body = body;
    html.append(body);
    const section = element("section", doc, { role: "region" });
    section.append(element("style", doc, {}, ".x{color:red}"), element("script", doc, {}, "track()"));
    section.append(element("button", doc, {}, "Save"));
    const label = element("div", doc, { role: "button" });
    label.append(element("style", doc, {}, ".y{}"), element("span", doc, {}, "Open"));
    const para = element("p", doc);
    para.append(element("style", doc, {}, ".z{}"), element("span", doc, {}, "Hello"));
    body.append(section, label, para);
    expect(runPageScript(SNAPSHOT_JS, doc).lines).toEqual([
      'button "Save" [ref=e1]',
      'button "Open" [ref=e2]',
      "text: Hello",
    ]);
  });

  it("the dialog scripts after a click are valid page script", () => {
    for (const src of [OVERLAY_MARK_JS, NEW_OVERLAYS_JS]) expect(() => new Function(`return ${src};`)).not.toThrow();
  });

  it("the focused field counts only when it takes text: a text input or a textarea, not a checkbox", () => {
    const p = samplePage();
    const box = element("input", p.doc, { type: "checkbox", "aria-label": "Remember me" });
    p.body.append(box);
    box.focus();
    expect(runPageScript(FOCUSED_FIELD_JS, p.doc)).toBeNull();
    p.textarea.focus();
    expect(runPageScript(FOCUSED_FIELD_JS, p.doc)).toMatchObject({ label: "Post body" });
  });

  it("a ref that is not on the page is reported as missing", () => {
    const p = samplePage();
    runPageScript(SNAPSHOT_JS, p.doc);
    expect(runPageScript(centerJs("e99"), p.doc)).toBeNull();
  });

  it("an editor inside a shadow root is listed as a textbox with a ref, named by its placeholder", () => {
    const c = composerPage();
    expect(runPageScript(SNAPSHOT_JS, c.doc).lines).toEqual(['textbox "Join the conversation" [ref=e1]']);
    expect(runPageScript(centerJs("e1"), c.doc)).toMatchObject({ tag: "DIV" });
  });

  it("focus inside two nested shadow roots is the focused field", async () => {
    const doc = makeScope();
    const html = element("html", doc);
    const body = element("body", doc);
    doc.documentElement = html;
    doc.body = body;
    html.append(body);
    const outer = element("login-page", doc);
    const outerRoot = makeScope(outer);
    outer.shadowRoot = outerRoot;
    const inner = element("login-form", outerRoot);
    const innerRoot = makeScope(inner);
    inner.shadowRoot = innerRoot;
    const input = element("input", innerRoot, { "aria-label": "Search" });
    innerRoot.children.push(input);
    outerRoot.children.push(inner);
    body.append(outer);
    input.focus();
    expect(runPageScript(FOCUSED_FIELD_JS, doc)).toMatchObject({ label: "Search" });
    const br = pageBrowser(doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    const r = await br.call("browser_type", { text: "rust" });
    expect(r.ok).toBe(true);
    expect(br.cdp.find((x) => x.method === "Input.insertText")?.params).toEqual({ text: "rust" });
  });

  it("browser_type with a ref focuses a shadow editor and inserts the text", async () => {
    const c = composerPage();
    const br = pageBrowser(c.doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    await br.call("browser_snapshot");
    const r = await br.call("browser_type", { ref: "e1", text: "Nice post" });
    expect(r.ok).toBe(true);
    expect(c.host.shadowRoot!.activeElement).toBe(c.editor);
    expect(br.cdp.find((x) => x.method === "Input.insertText")?.params).toEqual({ text: "Nice post" });
  });

  it("hidden form fields get no ref: zero size, display none, the hidden attribute, or under aria-hidden", () => {
    const doc = makeScope();
    const html = element("html", doc);
    const body = element("body", doc);
    doc.documentElement = html;
    doc.body = body;
    html.append(body);
    const zero = element("textarea", doc, { "aria-label": "Zero size" });
    zero.rect = { left: 0, top: 0, width: 0, height: 0 };
    const none = element("textarea", doc, { "aria-label": "Display none" });
    none.css.display = "none";
    const hiddenAttr = element("textarea", doc, { "aria-label": "Hidden attribute", hidden: "" });
    const masked = element("div", doc, { "aria-hidden": "true" });
    masked.append(element("textarea", doc, { "aria-label": "Under aria-hidden" }));
    body.append(zero, none, hiddenAttr, masked, element("textarea", doc, { "aria-label": "Visible" }));
    expect(runPageScript(SNAPSHOT_JS, doc).lines).toEqual(['textbox "Visible" [ref=e1]']);
  });
});

describe("keys for browser_press", () => {
  it("modifier combos set the CDP modifiers bitmask (Alt 1, Control 2, Meta 4, Shift 8)", () => {
    expect(keyEvents("Shift+Tab")).toEqual({ key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
    expect(keyEvents("Control+a")).toEqual({ key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    expect(keyEvents("Control+Enter")).toEqual({ key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
    expect(keyEvents("Alt+F4")).toEqual({ key: "F4", code: "F4", windowsVirtualKeyCode: 115, modifiers: 1 });
    expect(keyEvents("Meta+ArrowLeft")).toEqual({ key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37, modifiers: 4 });
    expect(keyEvents("Control+Shift+a")).toMatchObject({ key: "A", code: "KeyA", modifiers: 10 });
  });

  it("the four arrows, with and without Shift, carry their editing command", () => {
    expect(keyEvents("ArrowUp")).toEqual({ key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38, modifiers: 0, commands: ["moveUp"] });
    expect(keyEvents("Shift+ArrowUp")).toMatchObject({ windowsVirtualKeyCode: 38, modifiers: 8, commands: ["moveUpAndModifySelection"] });
    expect(keyEvents("Shift+ArrowDown")).toEqual({ key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 8, commands: ["moveDownAndModifySelection"] });
    expect(keyEvents("ArrowDown")).toMatchObject({ commands: ["moveDown"] });
    expect(keyEvents("Shift+ArrowLeft")).toMatchObject({ windowsVirtualKeyCode: 37, commands: ["moveLeftAndModifySelection"] });
    expect(keyEvents("Shift+ArrowRight")).toMatchObject({ windowsVirtualKeyCode: 39, commands: ["moveRightAndModifySelection"] });
    expect(keyEvents("Control+ArrowDown")).not.toHaveProperty("commands");
    expect(keyEvents("Shift+Tab")).not.toHaveProperty("commands");
  });

  it("text is typed only for plain letters, digits, Enter and Space", () => {
    expect(keyEvents("a")).toMatchObject({ key: "a", text: "a" });
    expect(keyEvents("Shift+a")).toMatchObject({ key: "A", text: "A", modifiers: 8 });
    expect(keyEvents("7")).toMatchObject({ key: "7", code: "Digit7", windowsVirtualKeyCode: 55, text: "7" });
    expect(keyEvents("Enter")).toMatchObject({ text: "\r" });
    expect(keyEvents("Space")).toMatchObject({ key: " ", text: " " });
    expect(keyEvents("Control+a")).not.toHaveProperty("text");
  });

  it("the named keys, F1 to F12, Home, End, PageUp, PageDown and Delete are supported", () => {
    expect(keyEvents("Home")).toMatchObject({ key: "Home", windowsVirtualKeyCode: 36 });
    expect(keyEvents("End")).toMatchObject({ key: "End", windowsVirtualKeyCode: 35 });
    expect(keyEvents("PageUp")).toMatchObject({ key: "PageUp", windowsVirtualKeyCode: 33 });
    expect(keyEvents("PageDown")).toMatchObject({ key: "PageDown", windowsVirtualKeyCode: 34 });
    expect(keyEvents("Delete")).toMatchObject({ key: "Delete", windowsVirtualKeyCode: 46 });
    expect(keyEvents("F1")).toMatchObject({ key: "F1", windowsVirtualKeyCode: 112 });
    expect(keyEvents("F12")).toMatchObject({ key: "F12", windowsVirtualKeyCode: 123 });
    expect(keyEvents("F13")).toBeNull();
  });

  it("a capital letter types that letter; Shift and a digit types the symbol above it; another single character types itself", () => {
    expect(keyEvents("A")).toEqual({ key: "A", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 0, text: "A" });
    expect(keyEvents("Control+A")).toEqual({ key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    expect(keyEvents("Shift+1")).toEqual({ key: "!", code: "Digit1", windowsVirtualKeyCode: 49, modifiers: 8, text: "!" });
    expect(keyEvents("Shift+0")).toMatchObject({ key: ")", text: ")" });
    expect(keyEvents("/")).toEqual({ key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 0, text: "/" });
    expect(keyEvents(".")).toMatchObject({ key: ".", code: "Period", windowsVirtualKeyCode: 190, text: "." });
    expect(keyEvents("-")).toMatchObject({ key: "-", code: "Minus", windowsVirtualKeyCode: 189, text: "-" });
    expect(keyEvents("?")).toMatchObject({ key: "?", text: "?" });
    expect(keyEvents("é")).toMatchObject({ key: "é", text: "é" });
  });

  it("unknown keys and unknown modifiers are refused", () => {
    expect(keyEvents("Hyper+a")).toBeNull();
    expect(keyEvents("Shift+")).toBeNull();
    expect(keyEvents("Banana")).toBeNull();
  });
});

describe("browser_type and browser_press on a page with a credential field", () => {
  it("browser_type refuses a credential field inside a shadow root off this computer", async () => {
    const br = pageBrowser(shadowLoginPage().doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    await br.call("browser_snapshot");
    const r = await br.call("browser_type", { ref: "e1", text: "hunter2" });
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining("does not type credentials") });
    expect(br.cdp.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  it("browser_press refuses printable keys while that credential field has focus off this computer", async () => {
    const br = pageBrowser(shadowLoginPage().doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    await br.call("browser_snapshot");
    br.focus("e1");
    for (const key of ["a", "Shift+a", "7", "Space"]) {
      const r = await br.call("browser_press", { key });
      expect(r, key).toMatchObject({ ok: false, text: expect.stringContaining("does not type credentials") });
    }
    expect(br.cdp.some((c) => c.method === "Input.dispatchKeyEvent")).toBe(false);
  });

  it("printable keys are allowed in that field on localhost, and in a field that is not a credential", async () => {
    const local = pageBrowser(shadowLoginPage().doc, LOCAL);
    await local.call("browser_navigate", { url: LOCAL });
    await local.call("browser_snapshot");
    local.focus("e1");
    expect((await local.call("browser_press", { key: "a" })).ok).toBe(true);

    const post = pageBrowser(samplePage().doc, SITE);
    await post.call("browser_navigate", { url: SITE });
    await post.call("browser_snapshot");
    post.focus("e1");
    expect((await post.call("browser_press", { key: "a" })).ok).toBe(true);
  });

  it("printable keys are refused while focus is in a cross-origin frame off this computer", async () => {
    const p = samplePage();
    const frame = element("iframe", p.doc);
    Object.defineProperty(frame, "contentDocument", { get() { throw new Error("cross-origin"); } });
    p.body.append(frame);
    const br = pageBrowser(p.doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    frame.focus();
    const r = await br.call("browser_press", { key: "a" });
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining("does not type credentials") });
  });

  it("a field whose name, placeholder or title says password is a credential off this computer", async () => {
    const cases: [Record<string, string>, boolean][] = [
      [{ name: "pwd" }, false],
      [{ name: "login", placeholder: "Password" }, false],
      [{ name: "x", title: "Parola" }, false],
      [{ name: "q", placeholder: "Search tokens" }, true],
    ];
    for (const [attrs, typed] of cases) {
      const doc = makeScope();
      const html = element("html", doc);
      const body = element("body", doc);
      doc.documentElement = html;
      doc.body = body;
      html.append(body);
      body.append(element("input", doc, { type: "text", ...attrs }));
      const br = pageBrowser(doc, SITE);
      await br.call("browser_navigate", { url: SITE });
      await br.call("browser_snapshot");
      const byRef = await br.call("browser_type", { ref: "e1", text: "hunter2" });
      expect(byRef.ok, `${JSON.stringify(attrs)} by ref`).toBe(typed);
      br.focus("e1");
      const byFocus = await br.call("browser_type", { text: "hunter2" });
      expect(byFocus.ok, `${JSON.stringify(attrs)} focused`).toBe(typed);
      expect(br.cdp.some((c) => c.method === "Input.insertText")).toBe(typed);
      expect((await br.call("browser_press", { key: "a" })).ok, `${JSON.stringify(attrs)} press`).toBe(typed);
    }
  });

  it("paste combos are refused on every site", async () => {
    for (const url of [LOCAL, SITE]) {
      const br = pageBrowser(shadowLoginPage().doc, url);
      await br.call("browser_navigate", { url });
      for (const key of ["Control+v", "Control+V", "Meta+v", "Control+Shift+v", "Shift+Insert"]) {
        const r = await br.call("browser_press", { key });
        expect(r, `${url} ${key}`).toMatchObject({ ok: false, text: expect.stringContaining("does not paste") });
      }
      expect(br.cdp.some((c) => c.method === "Input.dispatchKeyEvent")).toBe(false);
    }
  });
});

describe("snapshot budget", () => {
  it("a page with more nodes than the budget is cut short, and the snapshot says so", async () => {
    const p = samplePage();
    for (let i = 0; i < 30000; i++) p.body.append(element("div", p.doc));
    p.body.append(element("button", p.doc, {}, "Late"));
    const br = pageBrowser(p.doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    const r = await br.call("browser_snapshot");
    expect(r.text).toContain("stops early");
    expect(r.page?.text).not.toContain("Late");
  });

  it("a page nested deeper than the depth limit is cut short, and the snapshot says so", async () => {
    const p = samplePage();
    let parent = p.body;
    for (let i = 0; i < 300; i++) {
      const d = element("div", p.doc);
      parent.append(d);
      parent = d;
    }
    parent.append(element("button", p.doc, {}, "Deep"));
    const br = pageBrowser(p.doc, SITE);
    await br.call("browser_navigate", { url: SITE });
    const r = await br.call("browser_snapshot");
    expect(r.text).toContain("stops early");
    expect(r.page?.text).not.toContain("Deep");
  });

  it("a cross-origin iframe is a frame line and the rest of the page is still listed", () => {
    const p = samplePage();
    const frame = element("iframe", p.doc);
    Object.defineProperty(frame, "contentDocument", { get() { throw new Error("cross-origin"); } });
    p.body.append(frame);
    const snap = runPageScript(SNAPSHOT_JS, p.doc);
    expect(snap.lines).toEqual([
      'textbox "Post body" [ref=e1]',
      'textbox "Rich text" [ref=e2]',
      'button "Post" [ref=e3]',
      'button "Cancel" [ref=e4]',
      'frame "" (its content cannot be read)',
    ]);
    expect(snap.cut).toBe(false);
  });
});

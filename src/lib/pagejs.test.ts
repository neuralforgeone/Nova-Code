import { describe, expect, it } from "vitest";
import { centerJs, focusJs, SNAPSHOT_JS } from "./pagejs";

// A small DOM stand-in (the test environment has no DOM): enough for the page scripts,
// with open shadow roots, same-origin frames, focus and element rectangles.
interface Rect { left: number; top: number; width: number; height: number }
interface Scope { activeElement: Node_ | null; host: Node_ | null; children: Node_[]; body?: Node_; documentElement?: Node_; title?: string }

class Node_ {
  children: Node_[] = [];
  attrs: Record<string, string> = {};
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
  }
  get id() { return this.attrs.id ?? ""; }
  get type() { return (this.attrs.type ?? (this.tagName === "INPUT" ? "text" : "")).toLowerCase(); }
  getAttribute(n: string) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n: string, v: string) { this.attrs[n] = String(v); }
  removeAttribute(n: string) { delete this.attrs[n]; }
  hasAttribute(n: string) { return n in this.attrs; }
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
  append(...nodes: Node_[]) { for (const n of nodes) this.children.push(n); return this; }
}

function makeScope(host: Node_ | null = null): Scope {
  return { activeElement: null, host, children: [] };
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
  body.append(host, cancel);
  return { doc, body, host, textarea, post, cancel };
}

function runPageScript(script: string, doc: Scope) {
  const location = { href: "http://127.0.0.1:4317/post" };
  const gcs = () => ({ visibility: "visible", display: "block" });
  const out = new Function("document", "location", "getComputedStyle", `return ${script};`)(doc, location, gcs);
  return JSON.parse(out as string);
}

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

  it("a ref that is not on the page is reported as missing", () => {
    const p = samplePage();
    runPageScript(SNAPSHOT_JS, p.doc);
    expect(runPageScript(centerJs("e99"), p.doc)).toBeNull();
  });
});

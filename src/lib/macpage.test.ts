import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The scripts src-tauri/src/browser/mac.rs runs in the page on macOS, against small stand-ins
// for the DOM: what they decide is checked here, what WebKit does with it is not.
const source = (name: string) => readFileSync(new URL(`../../src-tauri/src/browser/${name}`, import.meta.url), "utf8");

describe("console.js", () => {
  class FakeErrorEvent {
    constructor(readonly message: string, readonly error?: unknown) {}
  }
  function page(withHandler = true) {
    const posted: { type: string; args: string[] }[] = [];
    const listeners: Record<string, (e: unknown) => void> = {};
    const timers: (() => void)[] = [];
    const calls: unknown[][] = [];
    const window: Record<string, unknown> = {};
    const attach = () => (window.webkit = { messageHandlers: { novaConsole: { postMessage: (s: string) => posted.push(JSON.parse(s)) } } });
    if (withHandler) attach();
    const console = Object.fromEntries(["log", "info", "debug", "warn", "error", "trace", "dir", "table", "assert"].map((k) => [k, (...a: unknown[]) => void calls.push([k, ...a])])) as unknown as Console;
    new Function("window", "console", "addEventListener", "setTimeout", "Node", "ErrorEvent", source("console.js"))(window, console, (t: string, f: (e: unknown) => void) => (listeners[t] = f), (f: () => void) => timers.push(f), class {}, FakeErrorEvent);
    return { posted, listeners, timers, calls, console, attach };
  }

  it("sends console lines as text and still logs them", () => {
    const p = page();
    p.console.log("a", 1, null, undefined, { a: 1, b: [1, "x"] });
    p.console.warn("careful");
    p.console.assert(true, "never");
    p.console.assert(false, "not equal");
    expect(p.posted).toEqual([
      { type: "log", args: ["a", "1", "null", "undefined", '{a: 1, b: [1, "x"]}'] },
      { type: "warning", args: ["careful"] },
      { type: "assert", args: ["not equal"] },
    ]);
    expect(p.calls.map((c) => c[0])).toEqual(["log", "warn", "assert", "assert"]);
  });

  it("sends uncaught errors, and nothing for a picture that did not load", () => {
    const p = page();
    p.listeners.error(new FakeErrorEvent("Script error."));
    p.listeners.error({ type: "error", target: {} });
    p.listeners.unhandledrejection({ reason: "no reason" });
    expect(p.posted).toEqual([
      { type: "exception", args: ["Script error."] },
      { type: "exception", args: ["Uncaught (in promise) no reason"] },
    ]);
  });

  it("keeps the first lines until the core listens, and drops a flood", () => {
    const p = page(false);
    p.console.log("early");
    expect(p.posted).toEqual([]);
    p.attach();
    p.timers.splice(0).forEach((f) => f());
    expect(p.posted).toEqual([{ type: "log", args: ["early"] }]);
    for (let i = 0; i < 1000; i++) p.console.log(i);
    expect(p.posted.length).toBeLessThanOrEqual(200);
  });

  it("a value that cannot be read does not break the page's own call", () => {
    const p = page();
    p.console.log({ get bad() { throw new Error("no"); } });
    expect(p.posted).toEqual([{ type: "log", args: ["(unreadable value)"] }]);
    expect(p.calls).toHaveLength(1);
  });
});

describe("input.js", () => {
  /** A page with one focused element, which records the events and edits it gets. */
  function page(el: Record<string, unknown> & { tagName: string }, cancel: string[] = []) {
    const events: string[] = [];
    const edits: unknown[][] = [];
    class Ev {
      constructor(readonly type: string, readonly init: Record<string, unknown> = {}) {}
    }
    const view = { addEventListener: () => {}, Event: Ev, KeyboardEvent: Ev, FocusEvent: Ev, MouseEvent: Ev, PointerEvent: Ev, innerHeight: 600 };
    const doc: Record<string, unknown> = { defaultView: view, body: null, documentElement: null, execCommand: (c: string, _ui: boolean, v?: string) => edits.push([c, v]) };
    const target: Record<string, unknown> = {
      ownerDocument: doc,
      isConnected: true,
      spellcheck: false,
      matches: () => false,
      focus: () => {},
      dispatchEvent: (e: Ev) => {
        events.push(e.type + (e.init.key === undefined ? "" : ` ${String(e.init.key)}/${String(e.init.keyCode)}/${String(e.init.charCode)}`));
        return !cancel.includes(e.type);
      },
      ...el,
    };
    doc.activeElement = target;
    doc.elementFromPoint = () => target;
    const window = {};
    const run = new Function("window", "document", `return (${source("input.js").trimEnd()})`)(window, doc) as (op: string, p: object) => string;
    return { events, edits, target, call: (op: string, p: object = {}) => JSON.parse(run(op, p)) as { handled?: boolean; error?: string } };
  }
  const key = (k: string, vk: number, text?: string, modifiers = 0) => ({ type: "keyDown", key: k, code: k, windowsVirtualKeyCode: vk, modifiers, ...(text === undefined ? {} : { text }) });

  it("a letter goes to the field with its events; a key the page cancels does nothing", () => {
    const p = page({ tagName: "INPUT", type: "text" });
    p.call("key", key("a", 65, "a"));
    expect(p.events).toEqual(["keydown a/65/0", "keypress a/97/97"]);
    expect(p.edits).toEqual([["insertText", "a"]]);
    const c = page({ tagName: "INPUT", type: "text" }, ["keydown"]);
    c.call("key", key("a", 65, "a"));
    expect(c.events).toEqual(["keydown a/65/0"]);
    expect(c.edits).toEqual([]);
  });

  it("Enter submits a form once, through its button; WebKit gets no charCode to submit it by itself", () => {
    const clicks: string[] = [];
    const form = { elements: [{ tagName: "INPUT", type: "text" }, { tagName: "BUTTON", type: "submit", click: () => clicks.push("go") }], requestSubmit: () => clicks.push("form"), querySelector: () => null };
    const p = page({ tagName: "INPUT", type: "text", form });
    p.call("key", key("Enter", 13, "\r"));
    expect(p.events).toEqual(["keydown Enter/13/0", "keypress Enter/13/0"]);
    expect(clicks).toEqual(["go"]);
    form.elements = [{ tagName: "INPUT", type: "text" }] as typeof form.elements;
    p.call("key", key("Enter", 13, "\r"));
    expect(clicks).toEqual(["go", "form"]);
  });

  it("undo is left alone: it would take back the user's last edit in the chat", () => {
    const p = page({ tagName: "TEXTAREA", type: "textarea" });
    p.call("key", key("z", 90, undefined, 4));
    p.call("key", key("z", 90, undefined, 2));
    expect(p.edits).toEqual([]);
    p.call("key", key("a", 65, undefined, 2));
    expect(p.edits).toEqual([["selectAll", undefined]]);
  });

  it("a select never gets the native click that opens its system menu; keys and text choose", () => {
    const option = (label: string, index: number, disabled = false) => ({ label, value: label.toLowerCase(), index, disabled, hidden: false });
    const options = [option("Apple", 0), option("Banana", 1, true), option("Cherry", 2), option("Damson", 3)];
    const p = page({ tagName: "SELECT", multiple: false, size: 0, disabled: false, options, selectedIndex: 0 });
    expect(p.call("before", { type: "mousePressed", x: 1, y: 1 })).toEqual({ handled: true });
    expect(p.call("before", { type: "mouseReleased", x: 1, y: 1 })).toEqual({ handled: true });
    expect(p.call("before", { type: "mouseReleased", x: 1, y: 1 })).toEqual({ handled: false });
    p.call("key", key("ArrowDown", 40));
    expect(p.target.selectedIndex).toBe(2);
    p.call("key", key("d", 68, "d"));
    expect(p.target.selectedIndex).toBe(3);
    // Neither the disabled option nor an unknown one.
    p.call("text", { text: "banana" });
    p.call("text", { text: "zucchini" });
    expect(p.target.selectedIndex).toBe(3);
    expect(p.call("text", { text: "apple" })).toEqual({ handled: true });
    expect(p.target.selectedIndex).toBe(0);
  });

  it("says that keys cannot reach a frame from another site", () => {
    const p = page({ tagName: "IFRAME", contentDocument: null });
    expect(p.call("key", key("a", 65, "a")).error).toContain("another site");
    expect(p.events).toEqual([]);
    expect(p.call("text", { text: "4242" })).toEqual({ handled: false });
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_BINDINGS, KeybindingRegistry, RESERVED, captureStep, comboFromEvent, displayCombo, normalizeCombo, terminalKey, usable } from "./keybindings";

const ev = (key: string, m: Partial<{ ctrl: boolean; meta: boolean; alt: boolean; shift: boolean; code: string }> = {}) => ({
  key,
  code: m.code,
  ctrlKey: !!m.ctrl,
  metaKey: !!m.meta,
  altKey: !!m.alt,
  shiftKey: !!m.shift,
});

describe("combos", () => {
  it("normalize spelling and modifier order", () => {
    expect(normalizeCombo("Ctrl+K")).toBe("ctrl+k");
    expect(normalizeCombo("shift ctrl p")).toBe("ctrl+shift+p");
    expect(normalizeCombo("cmd+,")).toBe("ctrl+,");
    expect(displayCombo("ctrl+k", false)).toBe("ctrl k");
  });

  it("show as symbols on macOS", () => {
    expect(displayCombo("ctrl+k", true)).toBe("⌘K");
    expect(displayCombo("ctrl+shift+f", true)).toBe("⇧⌘F");
    expect(displayCombo("ctrl+shift+tab", true)).toBe("⌃⇧⇥");
    expect(displayCombo("alt+]", true)).toBe("⌥]");
    expect(displayCombo("", true)).toBe("");
  });

  it("read option combos from the physical key on macOS", () => {
    expect(comboFromEvent(ev("ç", { alt: true, code: "KeyC" }), true)).toBe("alt+c");
    expect(comboFromEvent(ev("‘", { alt: true, code: "BracketRight" }), true)).toBe("alt+]");
    expect(comboFromEvent(ev("ç", { alt: true, code: "KeyC" }), false)).toBe("alt+ç");
  });

  it("read events, with cmd as ctrl on macOS only", () => {
    expect(comboFromEvent(ev("K", { ctrl: true }), false)).toBe("ctrl+k");
    expect(comboFromEvent(ev("k", { meta: true }), true)).toBe("ctrl+k");
    expect(comboFromEvent(ev("k", { meta: true }), false)).toBe("k");
    expect(comboFromEvent(ev("Control", { ctrl: true }), false)).toBeNull();
  });
});

describe("the default shortcuts", () => {
  it("use each combo and each command once, and none that belongs to the text box", () => {
    const [combos, ids] = [DEFAULT_BINDINGS.map(([c]) => normalizeCombo(c)), DEFAULT_BINDINGS.map(([, id]) => id)];
    expect(new Set(combos).size).toBe(combos.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(combos.filter((c) => RESERVED.has(c) || !usable(c))).toEqual([]);
  });

  it("open the map and the browser on both systems", () => {
    const reg = new KeybindingRegistry();
    DEFAULT_BINDINGS.forEach(([c, id]) => reg.bind(c, id));
    expect(reg.match(ev("m", { alt: true, code: "KeyM" }), false)).toBe("map.open");
    expect(reg.match(ev("µ", { alt: true, code: "KeyM" }), true)).toBe("map.open");
    expect(reg.match(ev("B", { ctrl: true, shift: true }), false)).toBe("browser.open");
    expect(reg.match(ev("b", { meta: true, shift: true }), true)).toBe("browser.open");
  });
});

describe("the ctrl key on macOS", () => {
  const reg = new KeybindingRegistry();
  DEFAULT_BINDINGS.forEach(([c, id]) => reg.bind(c, id));

  it("runs nothing but the tab shortcuts, so the shell and text fields get the rest", () => {
    for (const k of ["k", "b", "n", "o", "j", "w", "s", "g", "a", "e"]) expect(reg.match(ev(k, { ctrl: true }), true)).toBeUndefined();
    expect(reg.match(ev("]", { ctrl: true, alt: true, code: "BracketRight" }), true)).toBeUndefined();
    expect(reg.match(ev("k", { ctrl: true, meta: true }), true)).toBeUndefined();
    expect(reg.match(ev("Tab", { ctrl: true }), true)).toBe("editor.nextTab");
    expect(reg.match(ev("Tab", { ctrl: true, shift: true }), true)).toBe("editor.prevTab");
    expect(reg.match(ev("w", { meta: true }), true)).toBe("editor.closeTab");
  });

  it("cannot be set as a shortcut", () => {
    expect(captureStep(ev("k", { ctrl: true }), true)).toMatchObject({ kind: "bad", why: "plain" });
    expect(captureStep(ev("k", { ctrl: true, alt: true }), true)).toMatchObject({ kind: "bad", why: "plain" });
  });

  it("goes to the shell in a terminal, where cmd copies and pastes", () => {
    expect(terminalKey(ev("c", { ctrl: true }), true, true)).toBeNull();
    expect(terminalKey(ev("v", { ctrl: true }), true, false)).toBeNull();
    expect(terminalKey(ev("c", { meta: true }), true, true)).toBe("copy");
    expect(terminalKey(ev("v", { meta: true }), true, false)).toBe("paste");
    // Windows and Linux: ctrl c is ^C only without a selection.
    expect(terminalKey(ev("c", { ctrl: true }), false, true)).toBe("copy");
    expect(terminalKey(ev("c", { ctrl: true }), false, false)).toBeNull();
    expect(terminalKey(ev("C", { ctrl: true, shift: true }), false, false)).toBe("copy");
    expect(terminalKey(ev("v", { ctrl: true }), false, false)).toBe("paste");
    expect(terminalKey(ev("c"), false, true)).toBeNull();
  });
});

describe("registry", () => {
  const reg = new KeybindingRegistry();
  DEFAULT_BINDINGS.forEach(([c, id]) => reg.bind(c, id));

  it("has the default bindings", () => {
    expect(reg.match(ev("k", { ctrl: true }), false)).toBe("palette.open");
    expect(reg.match(ev("b", { ctrl: true }), false)).toBe("view.toggleSidebar");
    expect(reg.match(ev("j", { ctrl: true }), false)).toBe("view.toggleBottom");
    expect(reg.match(ev(",", { ctrl: true }), false)).toBe("settings.open");
    expect(reg.comboFor("view.toggleBottom")).toBe("ctrl+j");
  });

  it("ignores plain typing", () => {
    expect(reg.match(ev("k"), false)).toBeUndefined();
    expect(reg.match(ev("K", { shift: true }), false)).toBeUndefined();
  });

  it("rebinds and unbinds", () => {
    const r = new KeybindingRegistry();
    r.bind("ctrl+b", "a");
    r.bind("Ctrl+B", "b");
    expect(r.lookup("ctrl+b")).toBe("b");
    r.unbind("ctrl b");
    expect(r.lookup("ctrl+b")).toBeUndefined();
  });
});

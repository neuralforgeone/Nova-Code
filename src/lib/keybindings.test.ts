import { describe, expect, it } from "vitest";
import { DEFAULT_BINDINGS, KeybindingRegistry, comboFromEvent, displayCombo, normalizeCombo } from "./keybindings";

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

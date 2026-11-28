// Settings › Keyboard shortcuts: capturing keys, clashes, reset, saving.

import { describe, expect, it } from "vitest";
import {
  DEFAULT_BINDINGS,
  KeybindingRegistry,
  assignCombo,
  captureStep,
  effectiveBindings,
  keyRows,
  resetCombo,
  sanitizeKeyOverrides,
} from "./keybindings";
import { sanitizePrefs } from "./prefs";
import { sanitizeSettings } from "./settings";

const ev = (key: string, m: Partial<{ ctrl: boolean; meta: boolean; alt: boolean; shift: boolean }> = {}) => ({ key, ctrlKey: !!m.ctrl, metaKey: !!m.meta, altKey: !!m.alt, shiftKey: !!m.shift });
const comboOf = (over: Record<string, string>, id: string) => keyRows(over).find((r) => r.id === id)?.combo;

describe("capturing keys", () => {
  it("waits through modifiers, esc cancels, plain and reserved keys are refused", () => {
    expect(captureStep(ev("Control", { ctrl: true }), false)).toEqual({ kind: "wait" });
    expect(captureStep(ev("Shift", { shift: true, ctrl: true }), false)).toEqual({ kind: "wait" });
    expect(captureStep(ev("Escape"), false)).toEqual({ kind: "cancel" });
    expect(captureStep(ev("k"), false)).toMatchObject({ kind: "bad", why: "plain" });
    expect(captureStep(ev("K", { shift: true }), false)).toMatchObject({ kind: "bad", why: "plain" });
    expect(captureStep(ev("c", { ctrl: true }), false)).toMatchObject({ kind: "bad", why: "reserved", combo: "ctrl+c" });
    expect(captureStep(ev("f", { ctrl: true }), false)).toMatchObject({ kind: "bad", why: "reserved" });
    expect(captureStep(ev("P", { ctrl: true, shift: true }), false)).toEqual({ kind: "done", combo: "ctrl+shift+p" });
    expect(captureStep(ev("p", { meta: true }), true)).toEqual({ kind: "done", combo: "ctrl+p" });
    expect(captureStep(ev("+", { ctrl: true }), false)).toEqual({ kind: "done", combo: "ctrl+plus" });
  });
});

describe("changing a shortcut", () => {
  it("free keys: the command moves, its old keys run nothing", () => {
    const r = assignCombo({}, "palette.open", "ctrl+p");
    expect(r.took).toBeUndefined();
    expect(r.over).toEqual({ "palette.open": "ctrl+p" });
    const eff = new Map(effectiveBindings(r.over));
    expect(eff.get("ctrl+p")).toBe("palette.open");
    expect(eff.has("ctrl+k")).toBe(false);
  });
  it("a clash unassigns the other command and says which", () => {
    const r = assignCombo({}, "palette.open", "ctrl+b");
    expect(r.took).toBe("view.toggleSidebar");
    expect(comboOf(r.over, "palette.open")).toBe("ctrl+b");
    expect(comboOf(r.over, "view.toggleSidebar")).toBe("");
    expect(keyRows(r.over).find((x) => x.id === "view.toggleSidebar")).toMatchObject({ combo: "", changed: true });
    // Its row stays, so it can get new keys.
    const again = assignCombo(r.over, "view.toggleSidebar", "alt+b");
    expect(comboOf(again.over, "view.toggleSidebar")).toBe("alt+b");
  });
  it("reset per row takes the default back from whoever has it; reset all is the defaults", () => {
    let o = assignCombo({}, "palette.open", "ctrl+p").over;
    o = assignCombo(o, "session.new", "ctrl+k").over; // session.new now has palette's old keys
    expect(comboOf(o, "session.new")).toBe("ctrl+k");
    const r = resetCombo(o, "palette.open");
    expect(r.took).toBe("session.new");
    expect(comboOf(r.over, "palette.open")).toBe("ctrl+k");
    expect(comboOf(r.over, "session.new")).toBe("");
    expect(keyRows(r.over).find((x) => x.id === "palette.open")?.changed).toBe(false);
    // Back to the default keeps no override at all.
    expect(resetCombo(r.over, "session.new").over).toEqual({});
    expect(effectiveBindings({})).toEqual(DEFAULT_BINDINGS);
  });
  it("setting a command to its own default leaves no override", () => {
    expect(assignCombo({ "palette.open": "ctrl+p" }, "palette.open", "ctrl+k").over).toEqual({});
  });
});

describe("saved shortcuts", () => {
  it("survive a save and load, cleaned", () => {
    const o = assignCombo({}, "palette.open", "ctrl+b").over;
    const s = sanitizeSettings(JSON.parse(JSON.stringify({ prefs: { keys: o } })));
    expect(s.prefs.keys).toEqual(o);
    expect(sanitizePrefs({}).keys).toEqual({});
    expect(sanitizeKeyOverrides({ "palette.open": "Ctrl+Shift+P", "x y": "ctrl+q", "a.b": "k", "c.d": "ctrl+v", "e.f": "", g: 5 })).toEqual({ "palette.open": "ctrl+shift+p", "e.f": "" });
    expect(sanitizeKeyOverrides(["ctrl+k"])).toEqual({});
  });
  it("the registry applies a new table at once, tells the UI, and runs nothing while keys are captured", () => {
    let changed = 0;
    let tracked = 0;
    const reg = new KeybindingRegistry({ track: () => void tracked++, changed: () => void changed++ });
    reg.load(effectiveBindings({}));
    expect(reg.match(ev("k", { ctrl: true }), false)).toBe("palette.open");
    reg.load(effectiveBindings(assignCombo({}, "palette.open", "ctrl+p").over));
    expect(changed).toBe(2);
    expect(reg.match(ev("k", { ctrl: true }), false)).toBeUndefined();
    expect(reg.match(ev("p", { ctrl: true }), false)).toBe("palette.open");
    expect(reg.comboFor("palette.open")).toBe("ctrl+p");
    expect(tracked).toBeGreaterThan(0);
    reg.suspended = true;
    expect(reg.match(ev("p", { ctrl: true }), false)).toBeUndefined();
  });
});

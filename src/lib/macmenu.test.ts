// The macOS menu bar is built in Rust; its labels are translated here.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TR } from "../i18n/tr";
import { DEFAULT_BINDINGS, normalizeCombo } from "./keybindings";
import { MACOS_MENU } from "./tray";

const rust = readFileSync(path.resolve(__dirname, "../../src-tauri/src/macmenu.rs"), "utf8");

describe("macOS menu bar", () => {
  it("gets every label it shows, in Turkish too", () => {
    const labels = [...rust.matchAll(/\bt\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(labels.sort()).toEqual([...MACOS_MENU].sort());
    expect(MACOS_MENU.filter((s) => !(s in TR))).toEqual([]);
  });

  it("has no shortcut the app uses itself, such as ⌘W", () => {
    const own = [...rust.matchAll(/Some\("(Cmd\+[^"]+)"\)/g)].map((m) => normalizeCombo(m[1]));
    expect(own).toContain("ctrl+q");
    // Undo, redo, cut, copy, paste, select all, hide, hide others, minimize.
    const standard = ["ctrl+z", "ctrl+shift+z", "ctrl+x", "ctrl+c", "ctrl+v", "ctrl+a", "ctrl+h", "ctrl+alt+h", "ctrl+m"];
    expect(DEFAULT_BINDINGS.filter(([c]) => own.includes(c) || standard.includes(c))).toEqual([]);
    expect(rust).not.toContain("close_window(");
  });
});

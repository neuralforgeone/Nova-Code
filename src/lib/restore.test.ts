import { describe, expect, it } from "vitest";
import { sameSession, sanitizeSessions, snapshot, withSession, type ProjectSession } from "./restore";
import { EMPTY_TABS, openTab } from "./tabs";
import { terminalFontFamily } from "./termfont";

describe("saved tab sessions", () => {
  it("snapshots tabs in order with the active one and cursor lines", () => {
    let t = openTab(EMPTY_TABS, "file", "src/a.rs");
    t = openTab(t, "diff", "src/a.rs");
    t = openTab(t, "file", "README.md");
    t = { ...t, active: "diff:src/a.rs" };
    const s = snapshot(t, (p) => (p === "src/a.rs" ? 42 : 1))!;
    expect(s.tabs).toEqual([
      { kind: "file", path: "src/a.rs" },
      { kind: "diff", path: "src/a.rs" },
      { kind: "file", path: "README.md" },
    ]);
    expect(s.active).toBe(1);
    // Line 1 is the default and is not stored.
    expect(s.lines).toEqual({ "src/a.rs": 42 });
    expect(snapshot(EMPTY_TABS, () => 1)).toBeNull();
  });

  it("cleans what is read back and drops projects that are not recent", () => {
    const raw = {
      "/a": {
        tabs: [{ kind: "file", path: "x.ts" }, { kind: "file", path: "x.ts" }, { kind: "bogus", path: "y" }, { kind: "file", path: "../etc/passwd" }, 5],
        active: 9,
        lines: { "x.ts": 3, "gone.ts": 7, "y": -1 },
      },
      "/b": { tabs: [{ kind: "diff", path: "b.rs" }], active: 0, lines: {} },
      "/old": { tabs: [{ kind: "file", path: "o.rs" }], active: 0, lines: {} },
      "/empty": { tabs: [], active: 0, lines: {} },
    };
    const s = sanitizeSessions(raw, ["/a", "/b", "/empty"]);
    expect(Object.keys(s)).toEqual(["/a", "/b"]);
    expect(s["/a"]).toEqual({ tabs: [{ kind: "file", path: "x.ts" }], active: -1, lines: { "x.ts": 3 } });
    expect(sanitizeSessions("nope", ["/a"])).toEqual({});
  });

  it("replaces one project's session and prunes forgotten projects", () => {
    const one: ProjectSession = { tabs: [{ kind: "file", path: "a" }], active: 0, lines: {} };
    const all = { "/a": one, "/gone": one };
    expect(Object.keys(withSession(all, "/b", one, ["/a", "/b"]))).toEqual(["/a", "/b"]);
    expect(withSession(all, "/a", null, ["/a"])).toEqual({});
    expect(sameSession(one, { ...one })).toBe(true);
    expect(sameSession(one, null)).toBe(false);
  });
});

describe("terminal font stack", () => {
  it("puts the user's font first, then Geist Mono and installed Nerd fonts", () => {
    const f = terminalFontFamily("MesloLGS NF");
    expect(f.startsWith('"MesloLGS NF", "Geist Mono", "CaskaydiaCove Nerd Font"')).toBe(true);
    // No duplicate when the user's font is also a fallback.
    expect(f.match(/MesloLGS NF/g)).toHaveLength(1);
    expect(f.endsWith("ui-monospace, monospace")).toBe(true);
  });

  it("accepts a comma list and quotes names safely", () => {
    const f = terminalFontFamily(`'Fira Code', "Hack Nerd Font", monospace`);
    expect(f.startsWith('"Fira Code", "Hack Nerd Font", monospace, "Geist Mono"')).toBe(true);
    expect(f.match(/(^|, )monospace(,|$)/g)).toHaveLength(1);
    expect(terminalFontFamily("")).toMatch(/^"Geist Mono", /);
    expect(terminalFontFamily('Evil"; x')).toMatch(/^"Evil; x", /);
  });
});

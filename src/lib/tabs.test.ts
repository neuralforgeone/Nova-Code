import { describe, expect, it } from "vitest";
import { EMPTY_TABS, activeTab, closePath, closeTab, cycle, openTab, renamePath, setDirty, tabId } from "./tabs";

const ids = (s: { tabs: { id: string }[] }) => s.tabs.map((t) => t.id);

describe("editor tabs", () => {
  it("opens tabs after the active one and focuses an already open tab", () => {
    let s = openTab(EMPTY_TABS, "file", "a.rs");
    s = openTab(s, "file", "b.rs");
    expect(ids(s)).toEqual(["file:a.rs", "file:b.rs"]);
    s = openTab({ ...s, active: "file:a.rs" }, "file", "c.rs");
    expect(ids(s)).toEqual(["file:a.rs", "file:c.rs", "file:b.rs"]);
    expect(s.active).toBe("file:c.rs");
    const again = openTab(s, "file", "b.rs");
    expect(ids(again)).toEqual(ids(s));
    expect(again.active).toBe("file:b.rs");
  });

  it("keeps one review tab: opening it again focuses it", () => {
    let s = openTab(EMPTY_TABS, "file", "a.rs");
    s = openTab(s, "review", "review");
    s = openTab({ ...s, active: "file:a.rs" }, "review", "review");
    expect(ids(s)).toEqual(["file:a.rs", "review:review"]);
    expect(s.active).toBe("review:review");
  });

  it("keeps one map tab: opening it again focuses it", () => {
    let s = openTab(EMPTY_TABS, "file", "a.rs");
    s = openTab(s, "map", "map");
    s = openTab({ ...s, active: "file:a.rs" }, "map", "map");
    expect(ids(s)).toEqual(["file:a.rs", "map:map"]);
    expect(s.active).toBe("map:map");
  });

  it("keeps a file and its diff as separate tabs", () => {
    let s = openTab(EMPTY_TABS, "file", "src/main.rs");
    s = openTab(s, "diff", "src/main.rs");
    expect(ids(s)).toEqual(["file:src/main.rs", "diff:src/main.rs"]);
    expect(activeTab(s)?.kind).toBe("diff");
  });

  it("closing the active tab focuses the right neighbour, then the left", () => {
    let s = ["a", "b", "c"].reduce((acc, p) => openTab(acc, "file", p), EMPTY_TABS);
    s = { ...s, active: tabId("file", "b") };
    s = closeTab(s, "file:b");
    expect(s.active).toBe("file:c");
    s = closeTab(s, "file:c");
    expect(s.active).toBe("file:a");
    s = closeTab(s, "file:a");
    expect(s).toEqual(EMPTY_TABS);
    // Closing an inactive tab leaves focus alone.
    let t = ["a", "b"].reduce((acc, p) => openTab(acc, "file", p), EMPTY_TABS);
    t = closeTab(t, "file:a");
    expect(t.active).toBe("file:b");
  });

  it("tracks the dirty flag per file", () => {
    let s = openTab(EMPTY_TABS, "file", "a.rs");
    s = setDirty(s, "a.rs", true);
    expect(s.tabs[0].dirty).toBe(true);
    expect(setDirty(s, "a.rs", true)).toBe(s);
    expect(setDirty(s, "a.rs", false).tabs[0].dirty).toBe(false);
  });

  it("follows renames of files and folders, and closes deleted paths", () => {
    let s = openTab(EMPTY_TABS, "file", "src/auth/login.rs");
    s = openTab(s, "diff", "src/auth/login.rs");
    s = openTab(s, "file", "src/authz.rs");
    s = renamePath({ ...s, active: "file:src/auth/login.rs" }, "src/auth", "src/session");
    expect(ids(s)).toEqual(["file:src/session/login.rs", "diff:src/session/login.rs", "file:src/authz.rs"]);
    expect(s.active).toBe("file:src/session/login.rs");
    s = closePath(s, "src/session");
    expect(ids(s)).toEqual(["file:src/authz.rs"]);
  });

  it("cycles through tabs", () => {
    const s = ["a", "b", "c"].reduce((acc, p) => openTab(acc, "file", p), EMPTY_TABS);
    expect(cycle(s, 1).active).toBe("file:a");
    expect(cycle(s, -1).active).toBe("file:b");
  });
});

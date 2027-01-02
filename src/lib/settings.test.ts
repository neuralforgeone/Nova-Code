import { describe, expect, it, vi } from "vitest";
import { resizeColumn, toggle } from "./layout";
import { DEFAULT_SETTINGS, MAX_RECENTS, memoryBackend, openSettings, pushRecent, sanitizeSettings, type Settings } from "./settings";

describe("settings persistence", () => {
  it("round-trips look, accent, sizes and visibility through a backend", async () => {
    const backend = memoryBackend();
    const a = await openSettings(backend, 0);
    expect(a.current).toEqual(DEFAULT_SETTINGS);

    let layout = resizeColumn(a.current.layout, "chat", 700, 1600);
    layout = toggle(layout, "bottom");
    const next: Settings = {
      ...a.current,
      look: "paper",
      accent: "ice",
      layout,
      sidebarView: "changes",
      bottomTab: "status",
      recentProjects: ["C:\\code\\nova-api","/home/me/web"],
      terminal: { scrollback: 20000, shell: "bash", fontFamily: "JetBrainsMono Nerd Font" },
      diffLayout: "split",
      sessions: {
        "/home/me/web": { tabs: [{ kind: "file", path: "src/a.ts" }, { kind: "diff", path: "src/a.ts" }], active: 1, lines: { "src/a.ts": 12 } },
      },
    };
    a.set(next);
    await a.flush();

    // A fresh start reads the same values back.
    const b = await openSettings(backend, 0);
    expect(b.current).toEqual(next);
    expect(b.current.layout.chatW).toBe(700);
    expect(b.current.layout.bottomOpen).toBe(false);
  });

  it("debounces saves and flush writes the last value", async () => {
    vi.useFakeTimers();
    const backend = memoryBackend();
    const save = vi.spyOn(backend, "save");
    const s = await openSettings(backend, 250);
    s.set({ ...s.current, look: "hard" });
    s.set({ ...s.current, look: "paper" });
    expect(save).not.toHaveBeenCalled();
    await s.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect((backend.data as Settings).look).toBe("paper");
    await s.flush();
    expect(save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("starts on defaults when the stored data is garbage or the backend fails", async () => {
    expect((await openSettings(memoryBackend([1, 2]), 0)).current).toEqual(DEFAULT_SETTINGS);
    expect((await openSettings(memoryBackend("x"), 0)).current).toEqual(DEFAULT_SETTINGS);
    const broken = { load: () => Promise.reject(new Error("io")), save: async () => {} };
    expect((await openSettings(broken, 0)).current).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps valid fields and drops bad ones", () => {
    const s = sanitizeSettings({ look: "system", accent: "neon", sidebarView: "explorer", bottomTab: "nope", extra: 1 });
    expect(s).toEqual({ ...DEFAULT_SETTINGS, look: "system", sidebarView: "explorer" });
  });

  it("cleans recent projects and terminal settings", () => {
    const many = Array.from({ length: 15 }, (_, i) => `/p/${i}`);
    const s = sanitizeSettings({
      recentProjects: ["/a", 3, "", "/a", ...many],
      terminal: { scrollback: 99, shell: 7 },
      diffLayout: "sideways",
    });
    expect(s.recentProjects[0]).toBe("/a");
    expect(s.recentProjects).toHaveLength(MAX_RECENTS);
    expect(s.terminal).toEqual({ scrollback: 500, shell: null, fontFamily: "" });
    expect(s.diffLayout).toBe("unified");
    expect(sanitizeSettings({ terminal: { scrollback: 1e9 } }).terminal.scrollback).toBe(100_000);
  });

  it("pushRecent moves a project to the front without duplicates", () => {
    expect(pushRecent(["/a", "/b", "/c"], "/b")).toEqual(["/b", "/a", "/c"]);
    expect(pushRecent(["C:\\X\\proj"], "c:\\x\\proj\\")).toEqual(["c:\\x\\proj\\"]);
    expect(pushRecent(Array.from({ length: 10 }, (_, i) => `/${i}`), "/new")).toHaveLength(MAX_RECENTS);
  });

  it("tries again when another program holds the file, and keeps trying", async () => {
    vi.useFakeTimers();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    let locked = 2;
    const saved: string[] = [];
    const s = await openSettings({ load: async () => ({}), save: async (x) => {
      if (locked-- > 0) throw new Error("in use");
      saved.push(x.look);
    } });
    const states: string[] = [];
    s.onState((x) => states.push(x));
    s.set({ ...s.current, look: "soft" });
    const done = s.flush();
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(saved).toEqual(["soft"]);
    expect(states).toEqual(["saving", "saved"]);
    // Held for longer: the change is not forgotten.
    locked = 7;
    s.set({ ...s.current, look: "hard" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(states.at(-1)).toBe("error");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(saved).toEqual(["soft", "hard"]);
    expect(states.at(-1)).toBe("saved");
    err.mockRestore();
    vi.useRealTimers();
  });

  it("reports save errors instead of throwing", async () => {
    const states: string[] = [];
    const s = await openSettings({ load: async () => ({}), save: () => Promise.reject(new Error("disk full")) }, 0);
    s.onState((x) => states.push(x));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    s.set({ ...s.current, look: "hard" });
    await s.flush();
    expect(states).toEqual(["saving", "error"]);
    err.mockRestore();
  });
});

describe("settings that fail to load", () => {
  it("are never overwritten with defaults: saves stay off and say so", async () => {
    let saved = 0;
    const backend = {
      load: async () => {
        throw new Error("could not read settings.json: The process cannot access the file because it is being used by another process.");
      },
      save: async () => void saved++,
    };
    const store = await openSettings(backend, 0);
    expect(store.notice).toMatchObject({ kind: "unreadable", why: expect.stringContaining("being used by another process") });
    const states: string[] = [];
    store.onState((s) => states.push(s));
    store.set({ ...store.current, look: "hard" });
    await store.flush();
    expect(saved).toBe(0);
    expect(states.at(-1)).toBe("error");
  });

  it("pass on what the core repaired", async () => {
    const backend = Object.assign(memoryBackend({ look: "paper" }), { notice: { kind: "restored" as const, kept: "C:/d/settings.corrupt-1.json" } });
    const store = await openSettings(backend, 0);
    expect(store.notice).toEqual({ kind: "restored", kept: "C:/d/settings.corrupt-1.json" });
    store.set({ ...store.current, recentProjects: ["C:/w/nova"] });
    await store.flush();
    expect((backend.data as Settings).recentProjects).toEqual(["C:/w/nova"]);
  });
});

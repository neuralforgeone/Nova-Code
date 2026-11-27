import { describe, expect, it, vi } from "vitest";
import { resizeColumn, toggle } from "./layout";
import { DEFAULT_SETTINGS, memoryBackend, openSettings, sanitizeSettings, type Settings } from "./settings";

describe("settings persistence", () => {
  it("round-trips look, accent, sizes and visibility through a backend", async () => {
    const backend = memoryBackend();
    const a = await openSettings(backend, 0);
    expect(a.current).toEqual(DEFAULT_SETTINGS);

    let layout = resizeColumn(a.current.layout, "chat", 700, 1600);
    layout = toggle(layout, "bottom");
    const next: Settings = { ...a.current, look: "paper", accent: "ice", layout, sidebarView: "changes", bottomTab: "status" };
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

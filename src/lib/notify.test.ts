import { describe, expect, it } from "vitest";
import { createNotify, snapState, type NotifyPrefs, type Snap } from "./notify";
import { needsYou } from "./multirun";
import { sanitizePrefs } from "./prefs";
import type { SessionMeta, SessionState } from "./sessions";

const ALL: NotifyPrefs = { needsYou: true, finished: true, failed: true, attention: false, sound: false };

function rig(prefs: Partial<NotifyPrefs> = {}, bg = true) {
  const shown: string[] = [];
  let flashes = 0;
  let background = bg;
  const n = createNotify({
    prefs: () => ({ ...ALL, ...prefs }),
    show: async (kind, id) => (shown.push(`${kind} ${id}`), true),
    background: () => background,
    attention: () => void flashes++,
  });
  return { n, shown, flashes: () => flashes, focus: (v: boolean) => (background = !v) };
}

const s = (id: string, state: Snap["state"], run = false): Snap => ({ id, state, run });

describe("notifications", () => {
  it("needs you, finished and failed notify once each, in the background", async () => {
    const r = rig();
    r.n.update([s("a", "working"), s("b", "working"), s("c", "working")]);
    expect(r.n.update([s("a", "needs"), s("b", "done"), s("c", "failed")])).toEqual([
      { kind: "needs", id: "a" },
      { kind: "finished", id: "b" },
      { kind: "failed", id: "c" },
    ]);
    // Same states again: nothing new.
    expect(r.n.update([s("a", "needs"), s("b", "done"), s("c", "failed")])).toEqual([]);
    await Promise.resolve();
    expect(r.shown).toEqual(["needs a", "finished b", "failed c"]);
  });

  it("each toggle turns its own event off", () => {
    for (const [off, left] of [
      ["needsYou", ["finished", "failed"]],
      ["finished", ["needs", "failed"]],
      ["failed", ["needs", "finished"]],
    ] as const) {
      const r = rig({ [off]: false });
      r.n.update([s("a", "working"), s("b", "working"), s("c", "working")]);
      expect(r.n.update([s("a", "needs"), s("b", "done"), s("c", "failed")]).map((e) => e.kind)).toEqual(left);
    }
  });

  it("nothing while NovaCode is focused, and no replay after it loses focus", () => {
    const r = rig({}, false);
    r.n.update([s("a", "working")]);
    expect(r.n.update([s("a", "needs")])).toEqual([]);
    r.focus(false);
    expect(r.n.update([s("a", "needs")])).toEqual([]);
    expect(r.shown).toEqual([]);
  });

  it("the taskbar flashes only when that is on", () => {
    const off = rig();
    off.n.update([s("a", "working")]);
    off.n.update([s("a", "needs")]);
    expect(off.flashes()).toBe(0);
    const on = rig({ attention: true });
    on.n.update([s("a", "working")]);
    on.n.update([s("a", "needs")]);
    expect(on.flashes()).toBe(1);
  });

  it("sessions seen for the first time never notify (start, reload)", () => {
    const r = rig();
    expect(r.n.update([s("a", "needs"), s("b", "done")])).toEqual([]);
    expect(r.n.update([s("a", "needs"), s("b", "done"), s("c", "failed")])).toEqual([]);
  });

  it("a finish counts even with an idle moment between working and done", () => {
    const r = rig();
    r.n.update([s("a", "working")]);
    r.n.update([s("a", "other")]);
    expect(r.n.update([s("a", "done")])).toEqual([{ kind: "finished", id: "a" }]);
    // A done session that never ran in this app run stays quiet.
    r.n.update([s("b", "other")]);
    expect(r.n.update([s("a", "done"), s("b", "done")])).toEqual([]);
  });

  it("runs notify when they need you, not when they end", () => {
    const r = rig();
    r.n.update([s("r1", "working", true), s("r2", "working", true)]);
    expect(r.n.update([s("r1", "needs", true), s("r2", "done", true)])).toEqual([{ kind: "needs", id: "r1" }]);
  });

  it("maps list states", () => {
    expect(snapState("waiting", true)).toBe("needs");
    expect(snapState("waiting", false)).toBe("working");
    expect(snapState("working", false)).toBe("working");
    expect(snapState("done", false)).toBe("done");
    expect(snapState("failed", false)).toBe("failed");
    expect(snapState("idle", false)).toBe("other");
  });

  it("old settings get every event on; the tray is on unless turned off, and the old notify.tray is ignored", () => {
    const p = sanitizePrefs({ notify: { attention: false, sound: true, tray: false } });
    expect(p.notify).toEqual({ needsYou: true, finished: true, failed: true, attention: false, sound: true });
    expect([p.closeToTray, p.trayHintShown]).toEqual([true, false]);
    expect(sanitizePrefs({ notify: { needsYou: false, finished: "x" } }).notify).toMatchObject({ needsYou: false, finished: true });
    expect(sanitizePrefs({ closeToTray: false, trayHintShown: true })).toMatchObject({ closeToTray: false, trayHintShown: true });
    expect(sanitizePrefs({ closeToTray: "no" }).closeToTray).toBe(true);
  });
});

describe("waiting on you", () => {
  const meta = (id: string, o: Partial<SessionMeta> = {}) => ({ id, ...o }) as SessionMeta;

  it("counts the waiting runs, not their multi-run parent", () => {
    const list = [meta("p", { multi: { text: "x", slug: "x", runs: ["r1", "r2", "r3"], startedAt: 0 } }), meta("r1", { runOf: "p" }), meta("r2", { runOf: "p" }), meta("r3", { runOf: "p" }), meta("solo")];
    const st: Record<string, SessionState> = { p: "waiting", r1: "waiting", r2: "waiting", r3: "working", solo: "done" };
    const running = (id: string) => ["r1", "r2", "r3"].includes(id);
    expect(needsYou(list, (m) => st[m.id], running).map((m) => m.id)).toEqual(["r1", "r2"]);
  });

  it("counts the parent once its runs are done and one must be picked", () => {
    const list = [meta("p", { multi: { text: "x", slug: "x", runs: ["r1", "r2"], startedAt: 0 } }), meta("r1", { runOf: "p" }), meta("r2", { runOf: "p" }), meta("q")];
    const st: Record<string, SessionState> = { p: "waiting", r1: "done", r2: "done", q: "waiting" };
    expect(needsYou(list, (m) => st[m.id], () => false).map((m) => m.id)).toEqual(["p", "q"]);
  });
});

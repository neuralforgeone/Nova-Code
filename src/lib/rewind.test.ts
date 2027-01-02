// /fork, /rewind, the session row menu (pin, tags, duplicate, export) and the
// app-level slash commands, over fake APIs. The git side of snapshots is
// tested in src-tauri/src/snapshot.rs against real temp repos.

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { chatKey, createChat } from "./chat";
import { sanitizeEnvs } from "./envcfg";
import { sessionMarkdown } from "./exportmd";
import { createProviders } from "./providers";
import { cleanTag, createSessions, forkCut, restoreList, rewindNote, untouchedMeta, type SessionApi } from "./sessions";
import { SLASH, parseSlash } from "./slash";
import { appSlash, type SlashAppDeps } from "./slashapp";
import { mdName, type SnapApi } from "./snapapi";
import { placeMenu } from "./menupos";
import type { Item } from "./thread";

/** A fake folder per path; snapshots copy it, a restore puts the copy back. */
function fakeSnap(o: { restoreFails?: boolean } = {}) {
  const disk: Record<string, Record<string, string>> = {};
  const snaps: Record<string, Record<string, string>> = {};
  const calls: string[] = [];
  const api: SnapApi = {
    take: async (folder, s, turn) => {
      calls.push(`take ${s}/${turn}`);
      snaps[`${s}/${turn}`] = { ...(disk[folder] ?? {}) };
    },
    restore: async (folder, s, turn) => {
      calls.push(`restore ${s}/${turn}`);
      if (o.restoreFails) throw new Error("could not delete x: Access is denied");
      const snap = snaps[`${s}/${turn}`];
      if (!snap) throw new Error("the snapshot for that turn is gone");
      disk[folder] = { ...snap };
      delete snaps[`${s}/${turn}`];
      return { written: 1, removed: 0, commits: "none" };
    },
    drop: async (folder, s) => void calls.push(`drop ${folder} ${s}`),
    fork: async (repo, from, branch, s, turn) => {
      calls.push(`fork ${branch} ${s} ${turn ?? "now"}`);
      const path = `${repo}-fork`;
      disk[path] = { ...(turn ? (snaps[`${s}/${turn}`] ?? disk[from]) : disk[from]) };
      return { path, branch, head: "abc", exact: true };
    },
    copyImages: async (from, to) => (calls.push(`images ${from} ${to}`), 1),
    dropImages: async (sid) => void calls.push(`drop images ${sid}`),
  };
  return { api, disk, snaps, calls };
}

function harness(o: { snap?: SnapApi | null; env?: string } = {}) {
  const sent: Envelope<AgentCommand>[] = [];
  const files: Record<string, string> = {};
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => void sent.push(c),
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad: async (k) => files[k] ?? null,
    chatSave: async (k, d) => void (files[k] = d),
    chatSetAside: async () => {},
    listFiles: async () => [],
  };
  let n = 0;
  const sapi: SessionApi = {
    stateLoad: async (name) => files[`state:${name}`] ?? null,
    stateSave: async (name, data) => void (files[`state:${name}`] = data),
    branchName: async (t) => `nova/${t.toLowerCase().split(" ").slice(0, 2).join("-")}`,
    branches: async () => ({ branches: ["main"], current: "main", default: "main" }),
    worktreeCreate: async (repo, branch, base) => ({ path: `${repo}-wt-${++n}`, branch, base }),
    worktreeDirty: async () => false,
    worktreeRemove: async () => {},
    folderChanges: async () => ({ added: 0, removed: 0, files: 0 }),
    isRepo: async () => true,
  };
  let agent: AgentSettings = {
    ...DEFAULT_AGENT,
    providers: [{ id: "scripted", preset: "scripted", kind: "scripted", name: "Scripted demo", hasKey: false, models: [{ id: "scripted-demo", name: "Scripted demo", on: true }] }],
  };
  const answers: string[] = [];
  const asked: string[] = [];
  const toasts: string[] = [];
  const saved: { name: string; text: string }[] = [];
  const s = createRoot(() =>
    createSessions({
      api,
      sapi,
      snap: o.snap === undefined ? null : o.snap,
      saveMarkdown: async (name, text) => (saved.push({ name, text }), `C:/out/${name}`),
      providers: createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) }),
      agent: () => agent,
      setAgent: (a) => (agent = a),
      environments: () => sanitizeEnvs([]),
      defaultEnv: () => o.env ?? "worktree",
      project: () => "C:/w/nova",
      showFolder: async () => {},
      fileText: async () => null,
      toast: (t) => toasts.push(t),
      ask: async (title) => (asked.push(title), answers.shift() ?? "cancel"),
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      now: () => 0,
    }),
  );
  return { s, sent, files, answers, asked, toasts, saved, emit: (sid: string, e: AgentEvent) => cb({ sid, ...e } as Envelope<AgentEvent>), api };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const starts = (sent: Envelope<AgentCommand>[]) => sent.filter((c) => c.c === "start") as Extract<Envelope<AgentCommand>, { c: "start" }>[];

/** A session with two finished turns; the agent "edits" the folder in each. */
async function twoTurns(h: ReturnType<typeof harness>, disk?: Record<string, Record<string, string>>) {
  await h.api.attach(h.s.dispatch);
  await h.s.load();
  const m = (await h.s.newSession())!;
  const c = h.s.chatFor(m.id);
  await c.send("Add rate limiting");
  const folder = h.s.meta(m.id)!.folder;
  if (disk) disk[folder] = { "a.txt": "turn one" };
  h.emit(m.id, { t: "text", id: "r1", delta: "Added the limiter." });
  h.emit(m.id, { t: "checkpoint", state: { native: ["engine state"] } });
  h.emit(m.id, { t: "done", reason: "end" });
  await c.send("Now add tests");
  if (disk) disk[folder] = { "a.txt": "turn two", "new.txt": "made by turn two" };
  h.emit(m.id, { t: "text", id: "r2", delta: "Tests added." });
  h.emit(m.id, { t: "done", reason: "end" });
  return { id: m.id, c, folder };
}

describe("rewind", () => {
  it("restores the files from the snapshot, cuts the thread and starts the engine fresh", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c, folder } = await twoTurns(h, f.disk);
    const users = c.thread().items.filter((i) => i.k === "user");
    expect(f.calls).toEqual([`take ${id}/${users[0].id}`, `take ${id}/${users[1].id}`]);
    expect(h.s.meta(id)!.snaps).toEqual(users.map((u) => u.id));

    h.answers.push("go");
    expect(await h.s.rewind(id)).toBe(true);
    expect(h.asked).toEqual(["Rewind the last turn?"]);
    expect(f.disk[folder]).toEqual({ "a.txt": "turn one" });
    expect(c.thread().items.filter((i) => i.k === "user").map((i) => (i as { text: string }).text)).toEqual(["Add rate limiting"]);
    expect(c.thread().items.some((i) => i.k === "text" && i.text === "Tests added.")).toBe(false);
    expect(c.thread().resume).toBeUndefined();
    expect(h.toasts).toContain("Rewound the last turn. Files were restored from the snapshot");
    expect(h.s.meta(id)!.snaps).toEqual([users[0].id]);
    // The chat file has no engine state left from the undone turn.
    expect(JSON.parse(h.files[chatKey(id)]).resume).toBeUndefined();

    // The next message starts the engine again from the shorter thread.
    const before = starts(h.sent).length;
    await c.send("Add tests, but with vitest");
    const st = starts(h.sent);
    expect(st.length).toBe(before + 1);
    expect(st.at(-1)!.resume).toBeUndefined();
    expect(st.at(-1)!.carry).toContain("User: Add rate limiting");
    expect(st.at(-1)!.carry).not.toContain("Now add tests");
    expect(st.at(-1)!.carry).not.toContain("Tests added.");
    expect(h.sent.some((x) => x.c === "clear")).toBe(true);
  });

  it("asks first, and a cancel changes nothing", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c, folder } = await twoTurns(h, f.disk);
    const n = c.thread().items.length;
    expect(await h.s.rewind(id)).toBe(false);
    expect(c.thread().items.length).toBe(n);
    expect(f.disk[folder]["new.txt"]).toBe("made by turn two");
    expect(f.calls.some((x) => x.startsWith("restore"))).toBe(false);
  });

  it("says to stop a run first", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c } = await twoTurns(h, f.disk);
    await c.send("a third one");
    expect(c.thread().running).toBe(true);
    expect(await h.s.rewind(id)).toBe(false);
    expect(h.toasts).toContain("Stop the run first");
    expect(h.asked).toEqual([]);
  });

  it("without a snapshot it rewinds the thread only and says the files stay", async () => {
    const h = harness({ snap: null });
    const { id, c } = await twoTurns(h);
    h.answers.push("go");
    expect(await h.s.rewind(id)).toBe(true);
    expect(c.thread().items.filter((i) => i.k === "user").length).toBe(1);
    expect(h.toasts).toContain("Rewound the last turn. There was no snapshot of the files for it, so they stay as they are");
  });

  it("a failed restore leaves the thread as it was", async () => {
    const f = fakeSnap({ restoreFails: true });
    const h = harness({ snap: f.api });
    const { id, c } = await twoTurns(h, f.disk);
    const n = c.thread().items.length;
    h.answers.push("go");
    expect(await h.s.rewind(id)).toBe(false);
    expect(c.thread().items.length).toBe(n);
    expect(h.toasts.some((x) => x.startsWith("Could not restore the files"))).toBe(true);
  });

  it("edit puts the message back in the box; resend sends it again", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c } = await twoTurns(h, f.disk);
    h.answers.push("go");
    await h.s.rewind(id, "edit");
    expect(h.asked.at(-1)).toBe("Edit your last message?");
    expect(c.draft()).toBe("Now add tests");
    expect(c.thread().items.filter((i) => i.k === "user").length).toBe(1);

    h.answers.push("go");
    await h.s.rewind(id, "resend");
    await tick();
    const texts = h.sent.filter((x) => x.c === "send").map((x) => (x as { text: string }).text);
    expect(texts.at(-1)).toBe("Add rate limiting");
    expect(c.thread().items.filter((i) => i.k === "user").map((i) => (i as { text: string }).text)).toEqual(["Add rate limiting"]);
  });

  it("a message sent while the agent worked belongs to its turn", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c, folder } = await twoTurns(h, f.disk);
    h.emit(id, { t: "woke" });
    h.emit(id, { t: "steered", id: "steer-1", text: "and lint them" });
    h.emit(id, { t: "done", reason: "end" });
    c.setDraft("half a thought");
    h.answers.push("go");
    expect(await h.s.rewind(id, "edit")).toBe(true);
    // The whole turn goes, with its files, and nothing the user typed is lost.
    expect(c.thread().items.filter((i) => i.k === "user").map((i) => (i as { text: string }).text)).toEqual(["Add rate limiting"]);
    expect(f.disk[folder]["new.txt"]).toBeUndefined();
    expect(c.draft()).toBe("Now add tests\n\nand lint them\n\nhalf a thought");
  });

  it("the chat routes /rewind and /fork to the session", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c } = await twoTurns(h, f.disk);
    h.answers.push("cancel");
    await c.send("/rewind");
    await tick();
    expect(h.asked).toEqual(["Rewind the last turn?"]);
    await c.send("/fork");
    await tick(10);
    expect(h.s.list().some((m) => m.title === "Fork: Add rate limiting")).toBe(true);
    expect(h.s.currentId()).not.toBe(id);
  });
});

describe("fork", () => {
  it("a worktree session gets a new worktree on <branch>-fork with the thread and no engine state", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, folder } = await twoTurns(h, f.disk);
    const src = h.s.meta(id)!;
    const fk = (await h.s.fork(id))!;
    expect(f.calls.at(-1)).toBe(`fork ${src.branch}-fork ${id} now`);
    expect(fk).toMatchObject({ title: "Fork: Add rate limiting", folder: "C:/w/nova-fork", branch: `${src.branch}-fork`, worktree: true, setupDone: false, base: src.base, note: "forked", last: "done" });
    expect(f.disk[fk.folder]).toEqual(f.disk[folder]);
    const file = JSON.parse(h.files[chatKey(fk.id)]);
    expect(file.resume).toBeUndefined();
    expect(file.items.filter((i: Item) => i.k === "user").length).toBe(2);
    expect(h.toasts).toContain("Forked into a new session with its own worktree");
    // The source is untouched and keeps going on its own.
    expect(h.s.meta(id)!.folder).toBe(folder);
    expect(h.s.currentId()).toBe(fk.id);
  });

  it("from a message: the thread up to the end of its turn, the files from the next turn's snapshot", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    const { id, c } = await twoTurns(h, f.disk);
    const items = c.thread().items;
    const firstUser = items.find((i) => i.k === "user")!;
    const secondUser = items.filter((i) => i.k === "user")[1];
    const fk = (await h.s.fork(id, firstUser.id))!;
    expect(f.calls.at(-1)).toBe(`fork ${h.s.meta(id)!.branch}-fork ${id} ${secondUser.id}`);
    const kept = JSON.parse(h.files[chatKey(fk.id)]).items as Item[];
    expect(kept.filter((i) => i.k === "user").length).toBe(1);
    expect(kept.some((i) => i.k === "text" && i.text === "Added the limiter.")).toBe(true);
    expect(f.disk[fk.folder]).toEqual({ "a.txt": "turn one" });
  });

  it("a session without a worktree forks the thread only and shares the folder", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api, env: "local" });
    const { id, folder } = await twoTurns(h, f.disk);
    const fk = (await h.s.fork(id))!;
    expect(fk.folder).toBe(folder);
    expect(fk.worktree).toBe(false);
    expect(f.calls.some((x) => x.startsWith("fork"))).toBe(false);
    expect(h.toasts).toContain("Forked into a new session. It works in the same folder");
  });

  it("copies the images the thread shows and points the fork at its copies; delete drops them", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api, env: "local" });
    await h.s.load();
    const m = h.s.create("C:/w/nova", "local", { title: "With a picture", last: "done" });
    h.files[chatKey(m.id)] = JSON.stringify({ v: 2, sid: m.id, items: [{ k: "user", id: "u1", text: "look", atts: [], imgs: [{ file: `${m.id}/1700000000000001.png`, name: "shot.png" }] }, { k: "step", id: "s1", kind: "read", target: "a.png", state: "ok", meta: "picture", detail: { kind: "read", path: "a.png", start: 1, lines: [], total: 0, pics: [`${m.id}/17000000000000002.png`] } }, { k: "shot", id: "h1", file: `${m.id}/1700000000003.png`, caption: "the page" }] });
    const fk = (await h.s.fork(m.id))!;
    expect(f.calls).toContain(`images ${m.id} ${fk.id}`);
    const items = JSON.parse(h.files[chatKey(fk.id)]).items;
    expect(items[0].imgs[0].file).toBe(`${fk.id}/1700000000000001.png`);
    expect(items[1].detail.pics).toEqual([`${fk.id}/17000000000000002.png`]);
    expect(items[2].file).toBe(`${fk.id}/1700000000003.png`);
    h.answers.push("delete");
    expect(await h.s.remove(m.id)).toBe(true);
    expect(f.calls).toContain(`drop images ${m.id}`);
    expect(f.calls).toContain(`drop C:/w/nova ${m.id}`);
  });

  it("a run of a multi-run is neither forked nor rewound on its own", async () => {
    const f = fakeSnap();
    const h = harness({ snap: f.api });
    await h.s.load();
    const r = h.s.create("C:/w/nova", "worktree", { runOf: "parent", runNo: 1, tag: "run" });
    h.s.chatFor(r.id);
    expect(await h.s.fork(r.id)).toBeNull();
    expect(await h.s.rewind(r.id)).toBe(false);
    expect(h.toasts).toContain("Keep a run first, then fork the session");
    expect(h.toasts).toContain("Keep a run first, then rewind the session");
  });

  it("forkCut keeps the clicked item's whole turn", () => {
    const items: Item[] = [
      { k: "user", id: "u1", text: "a", atts: [] },
      { k: "text", id: "t1", text: "x", narration: false, open: false },
      { k: "user", id: "u2", text: "b", atts: [] },
      { k: "text", id: "t2", text: "y", narration: false, open: false },
    ];
    expect(forkCut(items, "u1")).toBe(2);
    expect(forkCut(items, "t1")).toBe(2);
    expect(forkCut(items, "t2")).toBe(4);
    expect(forkCut(items)).toBe(4);
    expect(forkCut(items, "gone")).toBe(4);
  });
});

describe("row menu: pin, tags, duplicate, export", () => {
  it("pinned and tags survive a restart; old sessions without them load as before", () => {
    const base = { id: "s1", project: "C:/w", folder: "C:/w" };
    const [a] = restoreList({ sessions: [{ ...base, pinned: true, tags: ["#auth", "auth", " big fix ", 3, "x".repeat(40)], snaps: ["u-1", "bad/../id"], tag: "scheduled" }] });
    expect(a.pinned).toBe(true);
    expect(a.tags).toEqual(["auth", "big-fix", "x".repeat(24)]);
    expect(a.snaps).toEqual(["u-1"]);
    expect(a.tag).toBe("scheduled");
    const [b] = restoreList({ sessions: [base] });
    expect(b.pinned).toBeUndefined();
    expect(b.tags).toBeUndefined();
    expect(cleanTag("  ##ui polish ")).toBe("ui-polish");
    const [m] = restoreList({ sessions: [{ ...base, mcpOn: ["desk", 4, "echo"] }] });
    expect(m.mcpOn).toEqual(["desk", "echo"]);
    expect(restoreList({ sessions: [{ ...base, mcpOn: Array.from({ length: 40 }, (_, i) => `s${i}`) }] })[0].mcpOn).toHaveLength(32);
    expect(b.mcpOn).toBeUndefined();
    // A pinned or tagged draft is kept on restart.
    expect(untouchedMeta({ ...b, envId: "local" }, "local")).toBe(true);
    expect(untouchedMeta({ ...b, envId: "local", pinned: true }, "local")).toBe(false);
    expect(untouchedMeta({ ...b, envId: "local", tags: ["x"] }, "local")).toBe(false);
  });

  it("pins, tags (no duplicates, at most 8) and removes tags", async () => {
    const h = harness();
    await h.s.load();
    const m = (await h.s.newSession())!;
    h.s.setPinned(m.id, true);
    expect(h.s.meta(m.id)!.pinned).toBe(true);
    expect(h.s.addTag(m.id, "#auth")).toBe(true);
    expect(h.s.addTag(m.id, "Auth")).toBe(true);
    expect(h.s.meta(m.id)!.tags).toEqual(["auth"]);
    for (let i = 0; i < 10; i++) h.s.addTag(m.id, `t${i}`);
    expect(h.s.meta(m.id)!.tags!.length).toBe(8);
    h.s.removeTag(m.id, "auth");
    expect(h.s.meta(m.id)!.tags).not.toContain("auth");
    h.s.setPinned(m.id, false);
    expect(h.s.meta(m.id)!.pinned).toBeUndefined();
    await h.s.save();
    expect(JSON.parse(h.files["state:sessions"]).sessions[0].tags.length).toBe(7);
  });

  it("duplicate makes a draft with the same first message and settings", async () => {
    const h = harness();
    const { id } = await twoTurns(h);
    h.s.patch(id, { effort: "max", role: "plan" });
    const d = (await h.s.duplicate(id))!;
    expect(d).toMatchObject({ title: "Add rate limiting (copy)", effort: "max", role: "plan", last: "none", worktree: false });
    expect(JSON.parse(h.files[chatKey(d.id)])).toMatchObject({ items: [], draft: "Add rate limiting" });
    expect(h.s.currentId()).toBe(d.id);
  });

  it("export writes the thread as Markdown under a name from the title", async () => {
    const h = harness();
    const { id } = await twoTurns(h);
    expect(await h.s.exportMarkdown(id)).toBe("C:/out/add-rate-limiting.md");
    const md = h.saved[0].text;
    expect(md).toMatch(/^# Add rate limiting\n/);
    expect(md).toContain("## You\n\nNow add tests");
    expect(md).toContain("## NovaCode\n\nTests added.");
    expect(h.toasts).toContain("Saved as add-rate-limiting.md");
    expect(mdName("Fix the ÜBER bug!")).toBe("fix-the-ber-bug.md");
    expect(mdName("???")).toBe("session.md");
  });

  it("session Markdown has steps, questions and notes", () => {
    const md = sessionMarkdown({ title: "T", branch: "nova/t", envName: "Worktree", createdAt: 0, tags: ["auth"] }, [
      { k: "user", id: "u", text: "do it", atts: ["src/a.ts"] },
      { k: "step", id: "s", kind: "edit", target: "src/a.ts", state: "ok", meta: "+3 −1" },
      { k: "question", id: "q", question: "Which one?", options: [], answer: "the first", done: true },
      { k: "note", id: "n", text: "Stopped. Finished steps are kept; nothing after the last finished step was changed." },
    ]);
    expect(md).toContain("`nova/t`");
    expect(md).toContain("#auth");
    expect(md).toContain("- edit `src/a.ts` · +3 −1");
    expect(md).toContain("> **Question:** Which one?");
    expect(md).toContain("> Stopped.");
  });
});

describe("slash commands", () => {
  const CHAT_OWN = ["/compact", "/clear", "/model", "/effort", "/approvals", "/remember", "/stop", "/help", "/goal", "/review", "/fork", "/rewind"];

  function deps() {
    const log: string[] = [];
    const d: SlashAppDeps = {
      openSettings: (x) => void log.push(`settings ${x}`),
      showBottom: (x) => void log.push(`bottom ${x}`),
      showSessions: () => void log.push("sessions"),
      rename: (sid, name) => void log.push(`rename ${sid} ${name}`),
      askRename: (sid) => void log.push(`ask rename ${sid}`),
      exportMarkdown: async (sid) => void log.push(`export ${sid}`),
      browse: async (u) => void log.push(`browse ${u}`),
      bugFacts: () => ({ version: "1.0.0", os: "Windows NT 10.0", provider: "scripted · demo", env: "worktree", last: "failed", messages: 2, errors: ["provider: sk-ant-abcdefghijklmnop failed in C:\\Users\\me\\x\\a.ts"], home: ["C:\\Users\\me"], roots: [] }),
      saveMarkdown: async (name, text) => (log.push(`save ${name} ${text.length > 0}`), log.push(text), "C:/w/nova/novacode-bug-report.md"),
      openFile: async (p) => (log.push(`open ${p}`), true),
      init: async () => void log.push("init"),
      toast: (x) => void log.push(`toast ${x}`),
    };
    return { d, log };
  }

  it("every command in the menu runs; none is marked for later", async () => {
    for (const c of SLASH) {
      expect(c).not.toHaveProperty("later");
      if (CHAT_OWN.includes(c.name)) continue;
      const { d } = deps();
      expect(await appSlash(d, c.name, "", "s1"), c.name).toBe(true);
    }
    expect(await appSlash(deps().d, "/nope", "", "s1")).toBe(false);
    expect(parseSlash("/browse localhost:3000")).toEqual({ name: "/browse", arg: "localhost:3000" });
    expect(SLASH.filter((c) => c.arg).map((c) => c.name)).toEqual(["/effort", "/browse"]);
  });

  it("each opens the right place", async () => {
    const { d, log } = deps();
    for (const [n, a] of [["/usage", ""], ["/status", ""], ["/memory", ""], ["/skills", ""], ["/mcp", ""], ["/permissions", ""], ["/init", ""], ["/export", ""], ["/rename", "Better name"], ["/rename", ""], ["/browse", "localhost:3000/login"], ["/browse", ""], ["/browse", "not an address"]])
      await appSlash(d, n, a, "s1");
    expect(log).toEqual([
      "settings usage",
      "bottom status",
      "settings memory",
      "settings skills",
      "settings mcp",
      "settings agent",
      "init",
      "export s1",
      "rename s1 Better name",
      "toast Renamed",
      "sessions",
      "ask rename s1",
      "browse http://localhost:3000/login",
      "browse null",
      "toast Type an address, like localhost:4317/login",
    ]);
  });

  it("/bug writes a local report without keys or home paths and opens it", async () => {
    const { d, log } = deps();
    await appSlash(d, "/bug", "", "s1");
    expect(log[0]).toBe("save novacode-bug-report.md true");
    const text = log[1];
    expect(text).toContain("# NovaCode bug report");
    expect(text).toContain("Nothing was sent");
    expect(text).toContain("NovaCode 1.0.0");
    expect(text).not.toContain("sk-ant-abcdefghijklmnop");
    expect(text).not.toContain("C:\\Users\\me");
    expect(log).toContain("open C:/w/nova/novacode-bug-report.md");
  });

  it("the chat hands app commands to the app and lists them in /help", async () => {
    const got: string[] = [];
    const toasts: string[] = [];
    const sent: Envelope<AgentCommand>[] = [];
    const chat = createRoot(() =>
      createChat({
        api: { attach: async () => {}, send: async (c) => void sent.push(c), secretSet: async () => {}, secretDelete: async () => {}, secretHas: async () => false, chatLoad: async () => null, chatSave: async () => {}, chatSetAside: async () => {}, listFiles: async () => [] },
        sid: "s1",
        agent: () => DEFAULT_AGENT,
        setAgent: () => {},
        root: () => "C:/w",
        fileText: async () => null,
        toast: (t) => toasts.push(t),
        ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {}, slash: (n, a, sid) => (got.push(`${n}|${a}|${sid}`), true) },
      }),
    );
    await chat.send("/usage");
    await chat.send("/browse localhost:5173");
    expect(got).toEqual(["/usage||s1", "/browse|localhost:5173|s1"]);
    expect(toasts.some((x) => /later|arrives/i.test(x))).toBe(false);
    expect(sent.some((c) => c.c === "send")).toBe(false);
  });
});

describe("row menu placement", () => {
  const view = { w: 1000, h: 700 };
  it("stays inside the window on every side", () => {
    // Near the right edge: moved left so all of it shows.
    expect(placeMenu({ w: 260, h: 300 }, { x: 990, right: false, below: 100, above: 96 }, view).left).toBe(1000 - 260 - 8);
    // Right-aligned to the ⋯ button.
    expect(placeMenu({ w: 260, h: 300 }, { x: 300, right: true, below: 100, above: 80 }, view).left).toBe(40);
    // Left edge.
    expect(placeMenu({ w: 260, h: 300 }, { x: 100, right: true, below: 100, above: 80 }, view).left).toBe(8);
  });
  it("flips up near the bottom and keeps clear of the top", () => {
    expect(placeMenu({ w: 200, h: 300 }, { x: 10, right: false, below: 650, above: 630 }, view).top).toBe(330);
    // No room above either: pinned inside the window.
    expect(placeMenu({ w: 200, h: 690 }, { x: 10, right: false, below: 200, above: 180 }, view).top).toBe(8);
  });
  it("divides by the page zoom", () => {
    expect(placeMenu({ w: 100, h: 100 }, { x: 92, right: false, below: 46, above: 40 }, view, 0.92)).toEqual({ left: 100, top: 50 });
  });
});

describe("rewind note", () => {
  it("says what happened to a commit the turn made", () => {
    expect(rewindNote({ written: 1, removed: 0, commits: "undone" })).toContain("taken off the branch");
    expect(rewindNote({ written: 1, removed: 0, commits: "pushed" })).toContain("because it was pushed");
    expect(rewindNote({ written: 1, removed: 0, commits: "moved" })).toContain("moved on since");
    expect(rewindNote(null)).toContain("no snapshot");
  });
});

import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, memoryFor, sanitizeAgent, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { chatKey } from "./chat";
import { BUILTIN_ENVS, describeVars, sanitizeEnvs, type EnvConfig } from "./envcfg";
import { createProviders } from "./providers";
import { changesText, createSessions, isRetired, metaLine, restoreList, stateOf, type SessionApi, type SessionMeta, unmergedSibling } from "./sessions";

type Branches = Awaited<ReturnType<SessionApi["branches"]>>;

function harness(o: { dirty?: boolean; ignored?: string[]; repo?: boolean | string; envs?: EnvConfig[]; files?: Record<string, string>; removeFails?: boolean | "unforced"; fetch?: "ok" | "fail" | "noremote" | "nologin"; branches?: Branches; reconnect?: string[]; name?: (id: string, thread: string) => Promise<string>; onRemove?: (id: string) => Promise<void>; snap?: boolean } = {}) {
  const sent: Envelope<AgentCommand>[] = [];
  const files: Record<string, string> = { ...(o.files ?? {}) };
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
  const calls: string[] = [];
  let n = 0;
  const sapi: SessionApi = {
    stateLoad: async (name) => files[`state:${name}`] ?? null,
    stateSave: async (name, data) => void (files[`state:${name}`] = data),
    branchName: async (t) => `nova/${t.toLowerCase().split(" ").slice(0, 3).join("-")}`,
    branches: async () => o.branches ?? { branches: ["main", "develop"], current: "develop", default: "main" },
    worktreeCreate: async (repo, branch, base) => {
      calls.push(`create ${branch} from ${base}`);
      return { path: `${repo}-wt-${++n}`, branch: n > 1 ? `${branch}-${n}` : branch, base };
    },
    worktreeDirty: async () => o.dirty ?? false,
    ignoredWork: async () => o.ignored ?? [],
    worktreeRemove: async (_r, p, force) => {
      if (o.removeFails === true || (o.removeFails === "unforced" && !force)) {
        calls.push(`remove failed force=${force}`);
        throw new Error("fatal: validation failed, cannot remove working tree");
      }
      calls.push(`remove ${p} force=${force}`);
    },
    deleteMergedBranch: async (_r, b, head) => void calls.push(`delete branch ${b} at ${head}`),
    fetchBase: async (_r, remote, base) => {
      calls.push(`fetch ${remote} ${base}`);
      if (o.fetch === "fail") throw new Error("fatal: unable to access 'http://127.0.0.1:5999/': Could not connect");
      if (o.fetch === "nologin") throw new Error("fatal: could not read Username for 'https://github.com': terminal prompts disabled");
      if (o.fetch === "noremote") throw new Error("This repository has no remote named origin.");
      return `${remote}/${base}`;
    },
    worktreeReconnect: async (repo, s) => {
      calls.push(`reconnect ${repo} ${s.map((x) => x.folder).join(",")}`);
      return (o.reconnect ?? []).filter((f) => s.some((x) => x.folder === f));
    },
    folderChanges: async () => ({ added: 7, removed: 2, files: 3 }),
    isRepo: async () => {
      if (typeof o.repo === "string") throw new Error(o.repo);
      return o.repo ?? true;
    },
  };
  let agent: AgentSettings = {
    ...DEFAULT_AGENT,
    providers: [{ id: "scripted", preset: "scripted", kind: "scripted", name: "Scripted demo", hasKey: false, models: [{ id: "scripted-demo", name: "Scripted demo", on: true }] }],
  };
  const answers: string[] = [];
  const asked: string[] = [];
  const shown: string[] = [];
  const s = createRoot(() =>
    createSessions({
      api,
      sapi,
      providers: createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) }),
      agent: () => agent,
      setAgent: (a) => (agent = a),
      environments: () => o.envs ?? sanitizeEnvs([]),
      defaultEnv: () => "worktree",
      project: () => "C:/w/nova",
      showFolder: async (f) => void shown.push(f),
      fileText: async () => null,
      toast: () => {},
      ask: async (_title, text) => (asked.push(text), answers.shift() ?? "cancel"),
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      now: () => 0,
      ...(o.fetch ? { fetchBase: () => ({ enabled: true, remote: "origin", api: null }) } : {}),
      ...(o.name ? { nameSession: o.name } : {}),
      ...(o.onRemove ? { onRemove: o.onRemove } : {}),
      // Turn snapshots: every call answers; dropping them is logged.
      ...(o.snap ? { snap: new Proxy({}, { get: (_t, k) => async (_f: string, sid: string) => void (k === "drop" && calls.push(`drop snapshots ${sid}`)) }) as never } : {}),
    }),
  );
  return { s, sent, files, calls, answers, asked, shown, emit: (sid: string, e: AgentEvent) => cb({ sid, ...e } as Envelope<AgentEvent>), api, agent: () => agent, setAgent: (a: AgentSettings) => (agent = a) };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function merged(h: ReturnType<typeof harness>) {
  await h.api.attach(h.s.dispatch);
  await h.s.load();
  const m = (await h.s.newSession())!;
  await h.s.chatFor(m.id).send("Add rate limiting to login");
  h.emit(m.id, { t: "done", reason: "end" });
  h.s.patch(m.id, { last: "done", note: "merged #12", pr: { number: 12, url: "", owner: "nova", repo: "nova-api", state: "merged", draft: false, headSha: "abc1234", total: 3, failing: 0, pending: 0 } });
  return h.s.meta(m.id)!;
}

describe("the files a chat knows", () => {
  /** Files of the folder on screen. */
  const listing = (h: ReturnType<typeof harness>) => (h.api.listFiles = async () => [`${h.shown.at(-1)?.split("/").at(-1)}.ts`]);

  it("are there as soon as its session is shown, before the agent did anything", async () => {
    const h = harness();
    listing(h);
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await tick();
    expect(h.s.chat(m.id)!.files()).toEqual(["nova.ts"]);
  });

  it("are those of the worktree once the first message made one", async () => {
    const h = harness();
    listing(h);
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    await tick();
    expect(h.s.chat(m.id)!.files()).toEqual(["nova-wt-1.ts"]);
  });

  it("are the newest list, also when an older question is answered later", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await tick();
    const answers: ((f: string[]) => void)[] = [];
    h.api.listFiles = () => new Promise((r) => void answers.push(r));
    const both = [h.s.chat(m.id)!.refreshFiles(), h.s.chat(m.id)!.refreshFiles()];
    answers[1](["new.ts"]);
    answers[0](["old.ts"]);
    await Promise.all(both);
    expect(h.s.chat(m.id)!.files()).toEqual(["new.ts"]);
  });
});

describe("copies of a session", () => {
  it("a duplicate keeps a model that was kept, not picked", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    const model = { provider: "scripted", id: "scripted-demo" };
    h.s.patch(m.id, { model, modelKept: true });
    const copy = (await h.s.duplicate(m.id))!;
    expect(h.s.meta(copy.id)).toMatchObject({ model, modelKept: true });
  });
});

describe("a model picked in a draft", () => {
  it("stays with the draft until its first message, then the project remembers it", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const app = h.agent().model;
    const m = (await h.s.newSession())!;
    h.s.chatFor(m.id).pickModel("scripted", "scripted-demo");
    expect(h.s.meta(m.id)).toMatchObject({ model: { provider: "scripted", id: "scripted-demo" }, modelPick: true });
    expect(h.agent().projectModels).toEqual({});
    expect(h.agent().model).toEqual(app);
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    expect(h.s.meta(m.id)).toMatchObject({ modelPick: undefined });
    expect(h.agent().projectModels["C:/w/nova"]).toEqual({ provider: "scripted", id: "scripted-demo" });
  });
});

describe("fetch base before a new session", () => {
  it("cuts the worktree from the fetched remote base and compares with it", async () => {
    const h = harness({ fetch: "ok" });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    expect(h.calls.slice(0, 2)).toEqual(["fetch origin main", "create nova/add-rate-limiting from origin/main"]);
    expect(h.s.chat(m.id)!.thread().items.some((i) => i.k === "step" && i.target === "worktree nova/add-rate-limiting from origin/main")).toBe(true);
    expect(h.s.meta(m.id)).toMatchObject({ base: "main", baseRef: "origin/main" });
    const steps = h.s.chat(m.id)!.thread().items.filter((i) => i.k === "step");
    expect(steps[0]).toMatchObject({ target: "fetch origin/main", state: "ok", meta: "up to date" });
  });

  it("offline: uses the local base and says so in one line", async () => {
    const h = harness({ fetch: "fail" });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    expect(h.calls).toContain("create nova/add-rate-limiting from main");
    expect(h.s.meta(m.id)).toMatchObject({ base: "main", baseRef: null, worktree: true });
    const step = h.s.chat(m.id)!.thread().items.find((i) => i.k === "step" && i.target === "fetch origin/main");
    expect(step).toMatchObject({ state: "fail", meta: "offline: local main" });
  });

  it("a fetch without a login says so and still starts from the local base", async () => {
    const h = harness({ fetch: "nologin" });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    expect(h.calls).toContain("create nova/add-rate-limiting from main");
    expect(h.s.meta(m.id)).toMatchObject({ base: "main", baseRef: null, worktree: true });
    const step = h.s.chat(m.id)!.thread().items.find((i) => i.k === "step" && i.target === "fetch origin/main");
    expect(step).toMatchObject({ state: "fail", meta: "not signed in: local main" });
  });

  it("no remote: nothing to fetch, no warning", async () => {
    const h = harness({ fetch: "noremote" });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    const step = h.s.chat(m.id)!.thread().items.find((i) => i.k === "step" && i.target === "fetch skipped");
    expect(step).toMatchObject({ state: "ok", meta: "no remote" });
  });
});

describe("change counts", () => {
  it("keep the branch total and the uncommitted part", () => {
    expect(changesText({ added: 69, removed: 1, uncommitted: { added: 10, removed: 2 } })).toEqual({ added: 69, removed: 1, uncommitted: 12 });
    expect(changesText({ added: 3, removed: 0 })).toEqual({ added: 3, removed: 0, uncommitted: 0 });
    const r = restoreList({ sessions: [{ id: "a", project: "p", folder: "f", changes: { added: 5, removed: 1, uncommitted: { added: 2, removed: 0 } } }] });
    expect(r[0].changes).toEqual({ added: 5, removed: 1, uncommitted: { added: 2, removed: 0 } });
  });
});

describe("after merge (retire)", () => {
  it("waits for the session's terminals and dev server to end before removing the worktree", async () => {
    let stopped = () => {};
    const h = harness({ onRemove: () => new Promise<void>((r) => (stopped = r)) });
    const m = await merged(h);
    const retiring = h.s.retire(m.id, "abc1234");
    await new Promise((r) => setTimeout(r, 600));
    expect(h.calls.some((c) => c.startsWith("remove"))).toBe(false);
    stopped();
    expect(await retiring).toBe(true);
    expect(h.calls.some((c) => c === `remove ${m.folder} force=false`)).toBe(true);
  });

  it("moves the session to the project, removes the worktree, then the branch at the merged head", async () => {
    const h = harness();
    const m = await merged(h);
    expect(await h.s.retire(m.id, "abc1234")).toBe(true);
    expect(h.calls.slice(-2)).toEqual([`remove ${m.folder} force=false`, "delete branch nova/add-rate-limiting at abc1234"]);
    expect(h.s.meta(m.id)).toMatchObject({ folder: "C:/w/nova", worktree: false, note: "merged #12", last: "done" });
    expect(h.shown[h.shown.length - 1]).toBe("C:/w/nova");
    // A late done from closing the engine does not overwrite merged #12.
    h.emit(m.id, { t: "done", reason: "interrupted" });
    expect(h.s.meta(m.id)).toMatchObject({ note: "merged #12", last: "done" });
  });

  it("asks about uncommitted changes and keeps the worktree on keep", async () => {
    const h = harness({ dirty: true });
    const m = await merged(h);
    h.answers.push("keep");
    expect(await h.s.retire(m.id, "abc1234")).toBe(false);
    expect(h.calls.some((c) => c.startsWith("remove"))).toBe(false);
    expect(h.s.meta(m.id)).toMatchObject({ folder: m.folder, worktree: true });
    h.answers.push("remove");
    expect(await h.s.retire(m.id, "abc1234")).toBe(true);
    expect(h.calls).toContain(`remove ${m.folder} force=true`);
  });

  it("asks when only ignored files would go", async () => {
    const h = harness({ ignored: [".env", "a.db"] });
    const m = await merged(h);
    h.answers.push("keep");
    expect(await h.s.retire(m.id, "abc1234")).toBe(false);
    expect(h.asked.at(-1)).toBe("It has files that git ignores: .env, a.db. The pull request is merged; removing the folder deletes them.");
    h.answers.push("remove");
    expect(await h.s.retire(m.id, "abc1234")).toBe(true);
    expect(h.calls).toContain(`remove ${m.folder} force=false`);
  });

  it("a retired session refuses to send: its folder is gone", async () => {
    const h = harness();
    const m = await merged(h);
    await h.s.retire(m.id, "abc1234");
    expect(isRetired(h.s.meta(m.id))).toBe(true);
    const starts = h.sent.filter((c) => c.c === "send").length;
    await h.s.chatFor(m.id).send("one more thing");
    expect(h.sent.filter((c) => c.c === "send").length).toBe(starts);
  });

  it("a delete the user cancels after a failed removal keeps the session's snapshots", async () => {
    const h = harness({ removeFails: true, snap: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("make a change");
    h.emit(m.id, { t: "done", reason: "end" });
    h.answers.push("delete", "cancel");
    expect(await h.s.remove(m.id)).toBe(false);
    expect(h.s.meta(m.id)).toBeDefined();
    expect(h.calls.some((c) => c.startsWith("drop snapshots"))).toBe(false);
  });

  it("puts the folder back when the worktree cannot be removed", async () => {
    const h = harness({ removeFails: true });
    const m = await merged(h);
    expect(await h.s.retire(m.id, "abc1234")).toBe(false);
    expect(h.s.meta(m.id)).toMatchObject({ folder: m.folder, worktree: true });
    expect(h.calls.some((c) => c.startsWith("delete branch"))).toBe(false);
  });
});

describe("sessions", () => {
  it("first message names the branch, creates the worktree from the chosen base, and the agent starts there", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    expect(m.envId).toBe("worktree");
    h.s.setBase(m.id, "develop");
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    expect(h.calls).toEqual(["create nova/add-rate-limiting from develop"]);
    const after = h.s.meta(m.id)!;
    expect(after).toMatchObject({ folder: "C:/w/nova-wt-1", branch: "nova/add-rate-limiting", worktree: true, title: "Add rate limiting to login", last: "running" });
    const start = h.sent.find((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>;
    expect(start.root).toBe("C:/w/nova-wt-1");
    expect(start.env).toMatchObject({ id: "worktree", type: "worktree", firstRun: true });
    expect(start.memory).toEqual({ project: "C:/w/nova", read: true, write: true });
    // The setup step shows in the thread before the agent's own events.
    const items = h.s.chat(m.id)!.thread().items;
    expect(items.map((i) => i.k)).toEqual(["user", "step"]);
    expect(items[1]).toMatchObject({ kind: "setup", state: "ok", target: "worktree nova/add-rate-limiting from develop" });
    expect(h.shown).toContain("C:/w/nova-wt-1");
  });

  it("parallel sessions each get their own folder, branch and sidecar session", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const ids: string[] = [];
    // Typing in a draft keeps it, so the next ctrl n makes a new session.
    for (let i = 0; i < 3; i++) {
      const id = (await h.s.newSession())!.id;
      h.s.chatFor(id).setDraft("Add rate limiting to login");
      ids.push(id);
    }
    await Promise.all(ids.map((id) => h.s.chatFor(id).send("Add rate limiting to login")));
    const metas = ids.map((id) => h.s.meta(id)!);
    expect(new Set(metas.map((m) => m.folder)).size).toBe(3);
    expect(new Set(metas.map((m) => m.branch)).size).toBe(3);
    const starts = h.sent.filter((c) => c.c === "start") as Envelope<Extract<AgentCommand, { c: "start" }>>[];
    expect(new Set(starts.map((c) => c.sid))).toEqual(new Set(ids));
    expect(new Set(starts.map((c) => c.root)).size).toBe(3);
    // Events go only to their own session.
    h.emit(ids[1], { t: "text", id: "x", delta: "only for the second" });
    expect(h.s.chat(ids[0])!.thread().items.some((i) => i.k === "text")).toBe(false);
    expect(h.s.chat(ids[1])!.thread().items.some((i) => i.k === "text")).toBe(true);
    expect(h.s.running().length).toBe(3);
  });

  it("ctrl n goes back to an empty draft, and a restart drops empty drafts", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const a = (await h.s.newSession())!;
    const b = (await h.s.newSession())!;
    expect(b.id).toBe(a.id);
    expect(h.s.list().length).toBe(1);
    // A draft with text is kept, and the next ctrl n makes a new one.
    h.s.chatFor(a.id).setDraft("half a thought");
    await new Promise((r) => setTimeout(r, 450));
    const c = (await h.s.newSession())!;
    expect(c.id).not.toBe(a.id);
    // Restart: the empty one goes, the one with text stays.
    await h.s.save?.();
    await new Promise((r) => setTimeout(r, 300));
    const h2 = harness({ files: h.files });
    await h2.api.attach(h2.s.dispatch);
    await h2.s.load();
    expect(h2.s.list().map((m) => m.id)).toEqual([a.id]);
  });

  it("this folder and SSH sessions make no worktree; a plain folder says so", async () => {
    const h = harness({ repo: false });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("hello");
    expect(h.calls).toEqual([]);
    expect(h.s.chat(m.id)!.thread().items[1]).toMatchObject({ kind: "setup", target: expect.stringContaining("not a git repository") });
    const l = (await h.s.newSession())!;
    h.s.setEnv(l.id, "local");
    await h.s.chatFor(l.id).send("hello");
    expect(h.s.meta(l.id)!.folder).toBe("C:/w/nova");
    expect(h.s.chat(l.id)!.thread().items.map((i) => i.k)).toEqual(["user"]);
  });

  it("a worktree session does not start when git cannot say whether the folder is a repository", async () => {
    const h = harness({ repo: "git not found: install Git, or add it to PATH, then restart NovaCode" });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    expect(await h.s.chatFor(m.id).send("hello")).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.sent.some((c) => c.c === "send")).toBe(false);
    expect(h.s.meta(m.id)).toMatchObject({ folder: "C:/w/nova", worktree: false });
    const items = h.s.chat(m.id)!.thread().items;
    expect(items.find((i) => i.k === "step")).toMatchObject({ target: "worktree", state: "fail", meta: "git error" });
    expect(JSON.stringify(items)).toContain("git not found");
  });

  it("a repository with no commit yet: asks, and runs in the project folder or stops with a plain reason", async () => {
    const h = harness({ branches: { branches: [], current: null, default: null, unborn: true } });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    h.answers.push("cancel");
    expect(await h.s.chatFor(m.id).send("hello")).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.sent.some((c) => c.c === "send")).toBe(false);
    const items = h.s.chat(m.id)!.thread().items;
    expect(items.find((i) => i.k === "step")).toMatchObject({ target: "worktree", state: "fail", meta: "no commit yet" });
    expect(JSON.stringify(items)).toContain("no commit yet, so a worktree cannot start");
    expect(JSON.stringify(items)).not.toContain("invalid reference");

    const n = (await h.s.newSession())!;
    h.answers.push("here");
    await h.s.chatFor(n.id).send("hello");
    expect(h.calls).toEqual([]);
    expect(h.s.meta(n.id)).toMatchObject({ envId: "local", envType: "local", folder: "C:/w/nova", worktree: false });
    const start = h.sent.filter((c) => c.c === "start").at(-1) as Extract<AgentCommand, { c: "start" }>;
    expect(start.root).toBe("C:/w/nova");
    expect(start.env).toMatchObject({ id: "local", type: "local" });
  });

  it("a detached HEAD: the worktree is cut from its commit id, with no fetch of it", async () => {
    const sha = "3f2a9c41d0b6e8f7a5c4b3a2918070605040302a";
    const h = harness({ fetch: "ok", branches: { branches: ["trunk-old"], current: null, default: sha } });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    expect(h.calls).toEqual([`create nova/add-rate-limiting from ${sha}`]);
    expect(h.s.meta(m.id)).toMatchObject({ base: sha, baseRef: null, worktree: true });
  });

  it("delete waits for the session's terminals and dev server to end before removing its worktree", async () => {
    let stopped = () => {};
    const h = harness({ onRemove: () => new Promise<void>((r) => (stopped = r)) });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("make a change");
    h.emit(m.id, { t: "done", reason: "end" });
    h.answers.push("delete");
    const removing = h.s.remove(m.id);
    await new Promise((r) => setTimeout(r, 600));
    expect(h.calls.some((c) => c.startsWith("remove"))).toBe(false);
    stopped();
    expect(await removing).toBe(true);
    expect(h.calls.at(-1)).toBe("remove C:/w/nova-wt-1 force=false");
  });

  it("delete names the files git ignores", async () => {
    const h = harness({ ignored: ["a.db", "b.db", "c.db", "d.db", "e.db", "f.db", "g.db"] });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("make a change");
    h.emit(m.id, { t: "done", reason: "end" });
    expect(await h.s.remove(m.id)).toBe(false);
    expect(h.asked.at(-1)).toMatch(/The thread is deleted\. Files that git ignores go too: a\.db, b\.db, c\.db, d\.db, e\.db and 2 more\.$/);
  });

  it("delete asks first, and asks louder for a dirty worktree; cancel keeps everything", async () => {
    const h = harness({ dirty: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("make a change");
    h.emit(m.id, { t: "done", reason: "end" });
    h.answers.push("cancel");
    expect(await h.s.remove(m.id)).toBe(false);
    expect(h.calls.some((c) => c.startsWith("remove"))).toBe(false);
    h.answers.push("delete");
    expect(await h.s.remove(m.id)).toBe(true);
    expect(h.calls.at(-1)).toBe("remove C:/w/nova-wt-1 force=true");
    expect(h.s.meta(m.id)).toBeUndefined();
    expect(h.sent.some((c) => c.c === "close" && c.sid === m.id)).toBe(true);
  });

  it("a worktree git cannot remove: asks to remove the folder anyway, and the session goes", async () => {
    const h = harness({ removeFails: "unforced" });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("make a change");
    h.emit(m.id, { t: "done", reason: "end" });
    // Cancel at the second question keeps the session.
    h.answers.push("delete", "cancel");
    expect(await h.s.remove(m.id)).toBe(false);
    expect(h.s.meta(m.id)).toBeDefined();
    h.answers.push("delete", "force");
    expect(await h.s.remove(m.id)).toBe(true);
    expect(h.calls.slice(-2)).toEqual(["remove failed force=false", "remove C:/w/nova-wt-1 force=true"]);
    expect(h.s.meta(m.id)).toBeUndefined();
  });

  it("a folder that stays held: the session can still be deleted, leaving the folder", async () => {
    const h = harness({ removeFails: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("make a change");
    h.emit(m.id, { t: "done", reason: "end" });
    h.answers.push("delete", "force", "cancel");
    expect(await h.s.remove(m.id)).toBe(false);
    expect(h.s.meta(m.id)).toBeDefined();
    h.answers.push("delete", "force", "leave");
    expect(await h.s.remove(m.id)).toBe(true);
    expect(h.s.meta(m.id)).toBeUndefined();
  });

  it("a project that moved: sessions stored under the old path follow it once git relinks their worktrees", async () => {
    const wt = "C:/data/wt/1a2b3c4d/add-thing";
    const sessions = [
      { id: "w", project: "C:/old/nova", folder: wt, worktree: true, envId: "worktree", envType: "worktree", branch: "nova/add-thing", title: "Add thing", last: "done" },
      { id: "l", project: "C:/old/nova", folder: "C:/old/nova", envId: "local", envType: "local", title: "Local one", last: "done" },
      { id: "o", project: "C:/w/other", folder: "C:/data/wt/9f9f9f9f/x", worktree: true, envId: "worktree", envType: "worktree", title: "Other", last: "done" },
    ];
    const h = harness({ reconnect: [wt], files: { "state:sessions": JSON.stringify({ sessions }) } });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    await h.s.openProject("C:/w/nova");
    expect(h.calls[0]).toBe(`reconnect C:/w/nova ${wt},C:/data/wt/9f9f9f9f/x`);
    expect(h.s.meta("w")).toMatchObject({ project: "C:/w/nova", folder: wt, worktree: true });
    expect(h.s.meta("l")).toMatchObject({ project: "C:/w/nova", folder: "C:/w/nova" });
    expect(h.s.meta("o")).toMatchObject({ project: "C:/w/other" });
    // The project's own sessions now show: the moved worktree session opens.
    expect(h.s.currentId()).toBe("w");
    expect(JSON.parse(h.files["state:sessions"]).sessions.find((s: { id: string }) => s.id === "l").project).toBe("C:/w/nova");
  });

  it("the empty draft behind the composer is not a listed session until it is used", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    expect(h.s.blank(h.s.meta(m.id)!)).toBe(true);
    h.s.chatFor(m.id).setDraft("fix the login");
    expect(h.s.blank(h.s.meta(m.id)!)).toBe(false);
    h.s.chatFor(m.id).setDraft("");
    expect(h.s.blank(h.s.meta(m.id)!)).toBe(true);
    h.s.rename(m.id, "Login");
    expect(h.s.blank(h.s.meta(m.id)!)).toBe(false);
    const n = (await h.s.newSession())!;
    await h.s.chatFor(n.id).send("go");
    expect(h.s.blank(h.s.meta(n.id)!)).toBe(false);
  });

  it("rename, archive, change counts and the meta line", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    h.s.rename(m.id, "  Rate limit  ");
    expect(h.s.meta(m.id)!.title).toBe("Rate limit");
    expect(h.s.state(h.s.meta(m.id)!)).toBe("draft");
    await h.s.chatFor(m.id).send("go");
    h.emit(m.id, { t: "status", kind: "approve", target: "run cargo test" });
    expect(h.s.state(h.s.meta(m.id)!)).toBe("waiting");
    expect(h.s.metaLine(h.s.meta(m.id)!)).toBe("needs approval");
    h.emit(m.id, { t: "error", kind: "provider", message: "boom" });
    h.emit(m.id, { t: "done", reason: "error" });
    await tick();
    expect(h.s.state(h.s.meta(m.id)!)).toBe("failed");
    expect(h.s.meta(m.id)!.changes).toEqual({ added: 7, removed: 2, uncommitted: { added: 7, removed: 2 } });
    h.s.setArchived(m.id, true);
    expect(h.s.meta(m.id)!.archived).toBe(true);
  });

  it("'always in this project' is stored per project and sent to new sessions", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const a = (await h.s.newSession())!;
    await h.s.chatFor(a.id).send("go");
    h.emit(a.id, { t: "remember", tool: "command", command: "cargo test" });
    expect(h.agent().projectAllow["C:/w/nova"]).toEqual({ edits: false, commands: ["cargo test"] });
    const b = (await h.s.newSession())!;
    await h.s.chatFor(b.id).send("go");
    const start = h.sent.filter((c) => c.c === "start").at(-1) as Extract<AgentCommand, { c: "start" }>;
    expect(start.allow).toEqual({ edits: false, commands: ["cargo test"] });
  });

  it("memory switches: master, project override, per-session off", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    h.s.toggleNoMemory(m.id);
    await h.s.chatFor(m.id).send("go");
    expect((h.sent.find((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>).memory).toBeNull();
    const mem = DEFAULT_AGENT.memory;
    expect(memoryFor(mem, "/p", false)).toEqual({ project: "/p", read: true, write: true });
    expect(memoryFor({ ...mem, write: false }, "/p", false)).toEqual({ project: "/p", read: true, write: false });
    expect(memoryFor({ ...mem, enabled: false }, "/p", false)).toBeNull();
    expect(memoryFor({ ...mem, projects: { "/p": "off" } }, "/p", false)).toBeNull();
    expect(memoryFor(mem, "/p", true)).toBeNull();
    expect(sanitizeAgent({ memory: { enabled: false, write: "x", projects: { "/p": "off", "/q": "maybe" } } }).memory).toEqual({ enabled: false, write: true, projects: { "/p": "off" } });
  });

  it("the project map goes with the start for the project root; the switch reaches an open session with its next message", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const starts = () => h.sent.filter((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>[];
    const a = (await h.s.newSession())!;
    await h.s.chatFor(a.id).send("go");
    expect(starts().map((c) => c.map)).toEqual([{ project: "C:/w/nova" }]);
    h.s.dispatch({ sid: a.id, t: "done", reason: "end" });
    h.setAgent({ ...h.agent(), projectMap: false });
    await h.s.chatFor(a.id).send("go on");
    expect(starts().map((c) => c.map)).toEqual([{ project: "C:/w/nova" }, null]);
  });
});

describe("crash and restart recovery", () => {
  it("a run that was going comes back interrupted with continue; drafts and queue survive", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    const c = h.s.chatFor(m.id);
    await c.send("Add rate limiting to login");
    h.emit(m.id, { t: "text", id: "t1", delta: "Reading the login handler" });
    c.setDraft("half-typed follow-up");
    await c.send("and then add tests"); // queued while running
    await c.save();
    // Write-ahead: the user's message was on disk before the agent got it.
    expect(h.files[chatKey(m.id)]).toContain("Add rate limiting to login");
    expect(JSON.parse(h.files["state:sessions"]).sessions[0].last).toBe("running");

    // The app dies here. A new app instance reads the same files.
    const h2 = harness({ files: h.files });
    await h2.api.attach(h2.s.dispatch);
    await h2.s.load();
    const m2 = h2.s.meta(m.id)!;
    expect(m2.last).toBe("interrupted");
    expect(metaLine(m2, undefined)).toMatch(/^interrupted · /);
    const c2 = h2.s.chatFor(m.id);
    await c2.load();
    expect(c2.thread().interrupted).toBe(true);
    expect(c2.thread().running).toBe(false);
    expect(c2.thread().items.find((i) => i.k === "text")).toMatchObject({ text: "Reading the login handler" });
    expect(c2.thread().items.at(-1)).toMatchObject({ k: "note" });
    expect(c2.draft()).toBe("half-typed follow-up");
    expect(c2.queue().map((q) => q.text)).toEqual(["and then add tests"]);
    // The list file now says interrupted, so a second restart does not repeat it.
    expect(JSON.parse(h2.files["state:sessions"]).sessions[0].last).toBe("interrupted");

    await c2.continueRun();
    const send = h2.sent.filter((x) => x.c === "send").at(-1) as { text: string; about?: string };
    expect(send.text).toMatch(/^Continue where you left off/);
    // Says nothing about the work, so no map.
    expect(send.about).toBe("");
    expect(c2.thread().interrupted).toBe(false);
  });

  it("restoreList gives entries without times one time, so they keep their stored order", () => {
    let t = 1_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => t++);
    try {
      const r = restoreList({ sessions: [{ id: "a", project: "p", folder: "f" }, { id: "b", project: "p", folder: "f" }] });
      expect(r[0].updatedAt).toBe(r[1].updatedAt);
    } finally {
      clock.mockRestore();
    }
  });

  it("restoreList drops bad entries and keeps good ones", () => {
    const l = restoreList({ sessions: [{ id: "a", project: "/p", folder: "/p", last: "running" }, { nope: 1 }, "x", { id: "b", project: "/p", folder: "/w", envType: "weird", last: "done" }] });
    expect(l.map((x) => [x.id, x.last, x.envType])).toEqual([
      ["a", "interrupted", "local"],
      ["b", "done", "local"],
    ]);
    expect(restoreList(null)).toEqual([]);
  });

  it("stateOf follows the live chat first", () => {
    const meta = { last: "done", note: "finished", updatedAt: 0 } as SessionMeta;
    expect(stateOf(meta, undefined)).toBe("done");
    expect(stateOf({ ...meta, last: "none" }, undefined)).toBe("draft");
    expect(stateOf({ ...meta, last: "stopped" }, undefined)).toBe("idle");
  });
});

describe("environment settings", () => {
  it("always has the two built-ins; secrets never sit in plain variables", () => {
    const e = sanitizeEnvs([{ id: "pg", name: "Rust + Postgres", type: "container", setup: "cargo fetch", vars: { RUST_LOG: "info", API_TOKEN: "leaked", "bad name": "x" }, secrets: ["API_TOKEN", "1BAD"], container: ".devcontainer/devcontainer.json" }, { id: "x", type: "cloud" }, { id: "s", name: "devbox", type: "ssh", ssh: { host: "evil host", folder: "/x" } }]);
    expect(e.map((x) => x.id)).toEqual(["local", "worktree", "pg", "s"]);
    expect(e[2].vars).toEqual({ RUST_LOG: "info" });
    expect(e[2].secrets).toEqual(["API_TOKEN"]);
    expect(e[3].ssh).toBeUndefined();
    expect(describeVars(e[2])).toEqual(["RUST_LOG=info", "API_TOKEN=•••• (keychain)"]);
    expect(BUILTIN_ENVS.map((x) => x.id)).toEqual(["local", "worktree"]);
  });
});

describe("recovery details", () => {
  it("a streaming reply is saved while it streams, without waiting for a pause", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("go");
    const t0 = Date.now();
    let i = 0;
    while (Date.now() - t0 < 2200) {
      h.emit(m.id, { t: "text", id: "t", delta: `word${i++} ` });
      await tick(100);
    }
    // Deltas never paused for 1.2 s, yet the file already holds part of the reply.
    expect(h.files[chatKey(m.id)]).toContain("word3 ");
  }, 10_000);

  it("the interrupted mark survives a second restart until the user continues", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("go");
    for (let restart = 0; restart < 2; restart++) {
      const h2 = harness({ files: h.files });
      await h2.s.load();
      const c = h2.s.chatFor(m.id);
      await c.load();
      expect(c.thread().interrupted).toBe(true);
      Object.assign(h.files, h2.files);
    }
  });

  it("the project override wins over the master switch", () => {
    const mem = { enabled: false, write: true, projects: { "/p": "on" as const } };
    expect(memoryFor(mem, "/p", false)).toEqual({ project: "/p", read: true, write: true });
    expect(memoryFor(mem, "/q", false)).toBeNull();
    expect(memoryFor(mem, "/p", true)).toBeNull();
  });
});

describe("session names", () => {
  it("after the first finished turn the model names the session, once", async () => {
    const asked: string[] = [];
    const h = harness({ name: async (_id, thread) => (asked.push(thread), "Rate limit the login route") });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login, 5 tries a minute per IP");
    h.emit(m.id, { t: "text", id: "r1", delta: "Added a limiter in src/login.rs." });
    h.emit(m.id, { t: "done", reason: "end" });
    await tick();
    expect(h.s.meta(m.id)!.title).toBe("Rate limit the login route");
    expect(asked[0]).toContain("user: Add rate limiting to login");
    expect(asked[0]).toContain("assistant: Added a limiter");
    await h.s.chatFor(m.id).send("and log the blocked ones");
    h.emit(m.id, { t: "done", reason: "end" });
    await tick();
    expect(asked).toHaveLength(1);
  });

  it("keeps a title the user gave, and the first-message title when the model cannot name it", async () => {
    const h = harness({ name: async () => { throw new Error("no draft for this provider"); } });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    await h.s.chatFor(m.id).send("Add rate limiting to login");
    const auto = h.s.meta(m.id)!.title;
    h.emit(m.id, { t: "done", reason: "end" });
    await tick();
    expect(h.s.meta(m.id)!.title).toBe(auto);

    let resolve: (t: string) => void = () => {};
    const h2 = harness({ name: () => new Promise((r) => (resolve = r)) });
    await h2.api.attach(h2.s.dispatch);
    await h2.s.load();
    const m2 = (await h2.s.newSession())!;
    await h2.s.chatFor(m2.id).send("Add rate limiting to login");
    h2.emit(m2.id, { t: "done", reason: "end" });
    h2.s.patch(m2.id, { title: "My own name" });
    resolve("Model name");
    await tick();
    expect(h2.s.meta(m2.id)!.title).toBe("My own name");
  });
});

describe("unmergedSibling", () => {
  const base = { id: "a", project: "C:/p", title: "", createdAt: 0, updatedAt: 1, envId: "wt", envType: "worktree", envName: "Worktree", folder: "C:/wt/a", branch: "nova/a", base: "main", worktree: true, changes: { added: 3, removed: 0 } } as unknown as SessionMeta;
  const other = (p: Partial<SessionMeta>): SessionMeta => ({ ...base, id: "b", title: "Other", folder: "C:/wt/b", branch: "nova/b", ...p });
  const me = { ...base, id: "me", branch: null, changes: { added: 0, removed: 0 } } as SessionMeta;

  it("finds a sibling with work the base lacks", () => {
    expect(unmergedSibling([me, other({})], me, "main")?.id).toBe("b");
  });

  it("skips merged, empty, foreign and own sessions", () => {
    const list = [
      me,
      other({ id: "m", pr: { state: "merged" } as SessionMeta["pr"] }),
      other({ id: "e", changes: { added: 0, removed: 0 } }),
      other({ id: "p", project: "C:/q" }),
      other({ id: "l", worktree: false }),
      other({ id: "s", branch: "main" }),
    ];
    expect(unmergedSibling(list, me, "main")).toBeUndefined();
  });

  it("prefers the most recently updated", () => {
    expect(unmergedSibling([me, other({ id: "x", updatedAt: 5 }), other({ id: "y", updatedAt: 9 })], me, "main")?.id).toBe("y");
  });
});

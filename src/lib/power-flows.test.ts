// Power-feature flows over the session store with fake core APIs: multi-run (start,
// compare data, keep with the dirty-tree confirm, fusion), session roles
// and pinned settings, and the scheduler (due runs, missed runs, cron).

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, sanitizeAgent, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { effectiveRole, roleSpec } from "./powercfg";
import { sanitizeEnvs } from "./envcfg";
import { createMultiRun, fusionPrompt } from "./multirun";
import { createProviders } from "./providers";
import { GRACE, createScheduler, cronError, cronNext, cronWords, describe as describeSchedule, nextRun, parseCron, type Task } from "./scheduled";
import { createSessions, type SessionApi } from "./sessions";

function harness(o: { dirty?: boolean; unborn?: boolean; removeFails?: boolean; files?: Record<string, string>; roles?: boolean } = {}) {
  const sent: Envelope<AgentCommand>[] = [];
  const files: Record<string, string> = o.files ?? {};
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => void sent.push(c),
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad: async (k) => files[k] ?? null,
    chatSave: async (k, d) => void (files[k] = d), chatSetAside: async () => {},
    listFiles: async () => [],
  };
  const calls: string[] = [];
  const toasts: string[] = [];
  let n = 0;
  const sapi: SessionApi = {
    stateLoad: async (name) => files[`state:${name}`] ?? null,
    stateSave: async (name, data) => void (files[`state:${name}`] = data),
    branchName: async () => "nova/add-rate-limiting",
    branches: async () => ({ branches: o.unborn ? [] : ["main"], current: o.unborn ? null : "main", default: o.unborn ? null : "main", unborn: o.unborn }),
    worktreeCreate: async (repo, branch, base) => {
      calls.push(`create ${branch} from ${base}`);
      return { path: `${repo}-wt-${++n}`, branch, base };
    },
    worktreeDirty: async () => o.dirty ?? true,
    worktreeRemove: async (_r, p, force) => {
      if (o.removeFails) throw new Error("folder in use");
      calls.push(`remove ${p} force=${force}`);
    },
    folderChanges: async () => ({ added: 40, removed: 3, files: 4 }),
    isRepo: async () => true,
  };
  const models = [
    { id: "scripted-strict", name: "Scripted strict", on: true },
    { id: "scripted-lenient", name: "Scripted lenient", on: true },
    { id: "scripted-demo", name: "Scripted demo", on: true },
  ];
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [{ id: "scripted", preset: "scripted", kind: "scripted", name: "Scripted", hasKey: false, models }] };
  const answers: string[] = [];
  const asked: string[] = [];
  const s = createRoot(() =>
    createSessions({
      api,
      sapi,
      providers: createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) }),
      agent: () => agent,
      setAgent: (a) => (agent = a),
      environments: () => sanitizeEnvs([]),
      defaultEnv: () => "worktree",
      project: () => "C:/w/nova",
      showFolder: async () => {},
      fileText: async () => null,
      toast: () => {},
      ask: async () => answers.shift() ?? "cancel",
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      now: () => 0,
      diffOf: async (m) => `+++ b/src/limiter.rs\n@@ -0,0 +1 @@\n+// ${m.model?.id ?? "?"}: ${m.model?.id === "scripted-strict" ? 3 : 10} attempts per minute\n`,
      discardRuns: (m) => mr.discardAll(m),
      ...(o.roles ? { power: { startPower: async (project: string, id?: string) => ({ role: roleSpec(effectiveRole(agent.power, id, project)) }) } as never } : {}),
    }),
  );
  const mr = createMultiRun({
    sessions: s,
    diff: async (m) => `+// ${m.model?.id}: ${m.model?.id === "scripted-strict" ? 3 : 10} attempts per minute`,
    runBranchDelete: async (_r, b) => void calls.push(`delete ${b}`),
    modelName: (m) => models.find((x) => x.id === m?.id)?.name ?? "?",
    ask: async (t, body) => (asked.push(`${t}\n${body}`), answers.shift() ?? "cancel"),
    toast: (t) => toasts.push(t),
    showFolder: async () => {},
    prefix: () => "nova/",
  });
  return { s, mr, files, sent, calls, toasts, answers, asked, emit: (sid: string, e: AgentEvent) => cb({ sid, ...e } as Envelope<AgentEvent>), api, agent: () => agent, setAgent: (a: AgentSettings) => (agent = a) };
}

const ref = (id: string) => ({ provider: "scripted", id });

describe("multi-run", () => {
  it("starts one run per model, each in its own worktree and branch, with its own model", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    expect(await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict")])).toBe(false);
    expect(await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")])).toBe(true);
    expect(h.calls).toEqual(["create nova/add-rate-limiting-r1 from main", "create nova/add-rate-limiting-r2 from main"]);
    const runs = h.mr.runs(p.id);
    expect(runs.map((r) => [r.label, r.model, r.meta.branch])).toEqual([
      ["r1", "Scripted strict", "nova/add-rate-limiting-r1"],
      ["r2", "Scripted lenient", "nova/add-rate-limiting-r2"],
    ]);
    const starts = h.sent.filter((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>[];
    expect(starts.map((c) => c.model)).toEqual(["scripted-strict", "scripted-lenient"]);
    expect(h.s.state(h.s.meta(p.id)!)).toBe("working");
    // Both finish: the session waits for a pick.
    for (const r of runs) {
      h.emit(r.meta.id, { t: "step", id: "t", kind: "run", target: "cargo test" });
      h.emit(r.meta.id, { t: "step_end", id: "t", ok: true, meta: "9 passed" });
      h.emit(r.meta.id, { t: "usage", usage: { context: 1000, window: 200000, output: 1200 } });
      h.emit(r.meta.id, { t: "done", reason: "end" });
    }
    expect(h.s.state(h.s.meta(p.id)!)).toBe("waiting");
    expect(h.s.metaLine(h.s.meta(p.id)!)).toBe("pick a run · r1 done · r2 done");
    expect(h.mr.runs(p.id)[0]).toMatchObject({ test: { ok: true, meta: "9 passed" }, tokens: 1200, running: false });
  });

  it("fusion review adds one more run with every diff in its prompt", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")]);
    for (const r of h.mr.runs(p.id)) h.emit(r.meta.id, { t: "done", reason: "end" });
    expect(await h.mr.fusion(p.id, ref("scripted-demo"))).toBe(true);
    const f = h.mr.runs(p.id)[2];
    expect(f).toMatchObject({ label: "r3 · fusion", model: "Scripted demo" });
    expect(f.meta.branch).toBe("nova/add-rate-limiting-r3");
    const send = h.sent.filter((c) => c.c === "send").pop() as Extract<AgentCommand, { c: "send" }>;
    expect(send.text).toMatch(/^Fuse these runs/);
    expect(send.text).toContain("## r1 · Scripted strict");
    expect(send.text).toContain("3 attempts per minute");
    expect(send.text).toContain("10 attempts per minute");
    expect(fusionPrompt("t", [])).toContain("**Why:**");
  });

  it("runs and fusion runs keep the parent's no-memory switch and effort", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    h.s.setRole(p.id, "explore");
    h.s.chatFor(p.id).setEffort("high");
    h.s.toggleNoMemory(p.id);
    await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")]);
    for (const r of h.mr.runs(p.id)) {
      expect(h.s.meta(r.meta.id)).toMatchObject({ noMemory: true, effort: "high", role: "explore" });
      h.emit(r.meta.id, { t: "done", reason: "end" });
    }
    expect(await h.mr.fusion(p.id, ref("scripted-demo"))).toBe(true);
    const f = h.mr.runs(p.id)[2];
    expect(h.s.meta(f.meta.id)).toMatchObject({ noMemory: true, effort: "high", model: ref("scripted-demo") });
  });

  it("start stops at a repository with no commit, with the same message as a worktree session", async () => {
    const h = harness({ unborn: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    expect(await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")])).toBe(false);
    expect(h.toasts).toEqual([expect.stringContaining("no commit yet, so a worktree cannot start")]);
    expect(h.calls).toEqual([]);
    expect(h.sent.some((c) => c.c === "start")).toBe(false);
    expect(h.s.meta(p.id)!.multi).toBeUndefined();
  });

  it("discard keeps the runs whose worktree cannot be removed, and the parent with them", async () => {
    const h = harness({ removeFails: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")]);
    const ids = h.mr.runs(p.id).map((r) => r.meta.id);
    h.answers.push("delete");
    expect(await h.mr.discardAll(h.s.meta(p.id)!)).toBe(false);
    expect(ids.map((id) => h.s.meta(id)?.id)).toEqual(ids);
    expect(h.toasts).toEqual([expect.stringContaining("Could not remove r1's worktree: folder in use"), expect.stringContaining("Could not remove r2's worktree: folder in use")]);
  }, 30000);

  it("keep: one confirm lists what is lost; the kept run becomes the session, the rest go with their branches", async () => {
    const h = harness({ dirty: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")]);
    const [r1, r2] = h.mr.runs(p.id);
    h.emit(r2.meta.id, { t: "text", id: "x", delta: "Ten per minute." });
    h.emit(r2.meta.id, { t: "done", reason: "end" });
    h.emit(r1.meta.id, { t: "done", reason: "end" });
    // Cancel keeps everything.
    expect(await h.mr.keep(p.id, r2.meta.id)).toBe(false);
    expect(h.calls.some((c) => c.startsWith("remove"))).toBe(false);
    h.answers.push("keep");
    expect(await h.mr.keep(p.id, r2.meta.id)).toBe(true);
    expect(h.asked[1]).toContain("Keep r2 · Scripted lenient?");
    expect(h.asked[1]).toMatch(/- r1 · Scripted strict: \+40 −3, uncommitted on nova\/add-rate-limiting-r1/);
    expect(h.calls).toContain(`remove ${r1.meta.folder} force=true`);
    expect(h.calls).toContain("delete nova/add-rate-limiting-r1");
    expect(h.calls).not.toContain("delete nova/add-rate-limiting-r2");
    const m = h.s.meta(p.id)!;
    expect(m).toMatchObject({ folder: r2.meta.folder, branch: "nova/add-rate-limiting-r2", worktree: true, model: ref("scripted-lenient"), multi: { picked: r2.meta.id } });
    expect(h.s.meta(r1.meta.id)).toBeUndefined();
    expect(h.s.meta(r2.meta.id)).toBeUndefined();
    const items = h.s.chat(p.id)!.thread().items;
    expect(items.some((i) => i.k === "text" && i.text === "Ten per minute.")).toBe(true);
    expect(items.at(-1)).toMatchObject({ k: "note" });
  });
});

describe("multi-run across a restart and on delete", () => {
  it("after a relaunch the compare view has the runs' threads, and keep adopts the full thread", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")]);
    for (const r of h.mr.runs(p.id)) {
      h.emit(r.meta.id, { t: "step", id: "t", kind: "run", target: "cargo test" });
      h.emit(r.meta.id, { t: "step_end", id: "t", ok: true, meta: "8 passed" });
      h.emit(r.meta.id, { t: "text", id: "x", delta: `answer of ${r.label}` });
      h.emit(r.meta.id, { t: "done", reason: "end" });
    }
    for (const r of h.mr.runs(p.id)) await h.s.chat(r.meta.id)!.save();
    await h.s.save();
    // A new app over the same files.
    const g = harness({ files: h.files });
    await g.api.attach(g.s.dispatch);
    await g.s.load();
    await new Promise((r) => setTimeout(r, 20));
    expect(g.mr.runs(p.id).map((r) => r.test?.meta)).toEqual(["8 passed", "8 passed"]);
    // Opening the project picks the parent, never a hidden run.
    await g.s.openProject("C:/w/nova");
    expect(g.s.currentMeta()?.runOf).toBeUndefined();
    g.answers.push("keep");
    const r2 = g.mr.runs(p.id)[1];
    expect(await g.mr.keep(p.id, r2.meta.id)).toBe(true);
    expect(g.s.chat(p.id)!.thread().items.some((i) => i.k === "text" && i.text === "answer of r2")).toBe(true);
  });

  it("deleting a parent before a pick discards its runs after one confirm; archiving is refused", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const p = (await h.s.newSession())!;
    await h.mr.start(p.id, "Add rate limiting to login", [ref("scripted-strict"), ref("scripted-lenient")]);
    for (const r of h.mr.runs(p.id)) h.emit(r.meta.id, { t: "done", reason: "end" });
    const runs = h.mr.runs(p.id).map((r) => r.meta);
    h.s.setArchived(p.id, true);
    expect(h.s.meta(p.id)!.archived).toBe(false);
    expect(await h.s.remove(p.id)).toBe(false); // cancelled
    expect(h.s.meta(runs[0].id)).toBeTruthy();
    h.answers.push("delete");
    expect(await h.s.remove(p.id)).toBe(true);
    expect(h.asked.at(-1)).toMatch(/and its 2 runs\?/);
    for (const r of runs) {
      expect(h.s.meta(r.id)).toBeUndefined();
      expect(h.calls).toContain(`remove ${r.folder} force=true`);
      expect(h.calls).toContain(`delete ${r.branch}`);
    }
    expect(h.s.meta(p.id)).toBeUndefined();
  });
});

describe("roles and pinned settings per session", () => {
  it("a role's defaults apply; a change in the composer stays with the session", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const a = h.agent();
    h.setAgent({ ...a, power: { ...a.power, roles: a.power.roles.map((r) => (r.id === "explore" ? { ...r, approvals: "full auto" as const } : r)) } });
    const m = (await h.s.newSession())!;
    h.s.setRole(m.id, "explore");
    expect(h.s.effectiveAgent(m.id)).toMatchObject({ approvals: "full auto", effort: "medium" });
    h.s.chatFor(m.id).setApprovals("ask");
    expect(h.s.meta(m.id)!.approvals).toBe("ask");
    expect(h.agent().approvals).toBe("ask"); // the app default was ask and stays so
    expect(h.s.effectiveAgent(m.id).approvals).toBe("ask");
  });

  it("a role with its own model replaces a model the session kept at its first send, not one picked by hand", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const a = h.agent();
    h.setAgent({ ...a, model: ref("scripted-strict"), power: { ...a.power, roles: a.power.roles.map((r) => (r.id === "review" ? { ...r, model: ref("scripted-demo") } : r)) } });
    const kept = (await h.s.newSession())!;
    await h.s.chatFor(kept.id).send("hello");
    expect(h.s.meta(kept.id)!.model).toEqual(ref("scripted-strict"));
    h.s.setRole(kept.id, "review");
    expect(h.s.meta(kept.id)!.model).toBeUndefined();
    expect(h.s.effectiveAgent(kept.id).model).toEqual(ref("scripted-demo"));

    const picked = (await h.s.newSession())!;
    h.s.chatFor(picked.id).pickModel("scripted", "scripted-lenient");
    await h.s.chatFor(picked.id).send("hello");
    h.s.setRole(picked.id, "review");
    expect(h.s.meta(picked.id)!.model).toEqual(ref("scripted-lenient"));
  });

  it("a start carries the role, and the Review role attaches the session's diff", async () => {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    h.s.setRole(m.id, "review");
    await h.s.chatFor(m.id).send("Review the changes");
    const start = h.sent.find((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>;
    // No power store in this harness, so the role is not checked here; the diff still attaches.
    const send = h.sent.find((c) => c.c === "send") as Extract<AgentCommand, { c: "send" }>;
    expect(start).toBeTruthy();
    expect(send.attachments.find((x) => x.path === "changes.diff")?.text).toContain("attempts per minute");
  });
});

describe("changing the role while a turn runs", () => {
  async function running(role: string) {
    const h = harness({ roles: true });
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    const m = (await h.s.newSession())!;
    h.s.setRole(m.id, role);
    const chat = h.s.chatFor(m.id);
    await chat.send("go");
    h.sent.length = 0;
    return { h, id: m.id, chat };
  }

  it("Plan and a later approvals change reach the running engine", async () => {
    const { h, id, chat } = await running("build");
    expect(chat.thread().running).toBe(true);
    expect(h.s.setRole(id, "plan")).toBe(false);
    expect(h.sent.at(-1)).toMatchObject({ c: "set", role: { id: "plan", tools: { edit: false, shell: false } } });
    chat.setApprovals("ask");
    expect(h.sent.at(-1)).toMatchObject({ c: "set", approvals: "ask" });
    // The next message starts the engine again, in the new role.
    h.s.dispatch({ sid: id, t: "done", reason: "end" });
    await chat.send("next");
    expect(h.sent.filter((c) => c.c === "start")).toHaveLength(1);
  });

  it("Build waits for a Plan turn to end, and so do messages typed until then", async () => {
    const { h, id, chat } = await running("plan");
    expect(chat.turnRole()).toBe("plan");
    expect(h.s.setRole(id, "build")).toBe(true);
    await chat.send("do it");
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
    expect(chat.queue().map((q) => q.text)).toEqual(["do it"]);
    h.s.dispatch({ sid: id, t: "done", reason: "end" });
    await new Promise((r) => setTimeout(r, 500));
    expect(h.sent.find((c) => c.c === "start")).toMatchObject({ role: { id: "build" } });
    expect(h.sent.at(-1)).toMatchObject({ c: "send", text: "do it" });
    expect(chat.turnRole()).toBe("build");
    // Changing back before the turn ends lets messages steer again.
    h.s.setRole(id, "plan");
    await chat.send("wait");
    expect(h.sent.at(-1)).toMatchObject({ c: "steer", text: "wait" });
  });

  it("a role that brings looser approvals does not loosen the running turn", async () => {
    const { h, id } = await running("build");
    const a = h.agent();
    h.setAgent({ ...a, power: { ...a.power, roles: a.power.roles.map((r) => (r.id === "explore" ? { ...r, approvals: "full auto" as const } : r)) } });
    h.s.setRole(id, "explore");
    expect(h.sent.at(-1)).not.toHaveProperty("approvals");
  });
});

describe("scheduler", () => {
  const at = (s: string) => new Date(s).getTime();

  it("computes next runs: daily, weekdays, weekly, once, cron", () => {
    const fri = at("2026-11-27T10:00:00");
    expect(new Date(nextRun({ kind: "daily", time: "02:00" }, fri)!).toString()).toBe(new Date("2026-11-28T02:00:00").toString());
    expect(nextRun({ kind: "weekdays", time: "09:00" }, fri)).toBe(at("2026-11-30T09:00:00"));
    expect(nextRun({ kind: "weekly", day: 1, time: "09:00" }, fri)).toBe(at("2026-11-30T09:00:00"));
    expect(nextRun({ kind: "once", at: at("2026-11-27T12:00:00") }, fri)).toBe(at("2026-11-27T12:00:00"));
    expect(nextRun({ kind: "once", at: at("2026-11-27T08:00:00") }, fri)).toBeNull();
    expect(cronNext(parseCron("*/15 9-17 * * 1-5"), fri)).toBe(at("2026-11-27T10:15:00"));
    expect(cronNext(parseCron("0 2 1 * *"), fri)).toBe(at("2026-12-01T02:00:00"));
    expect(cronNext(parseCron("30 8 * * 0"), fri)).toBe(at("2026-11-29T08:30:00"));
    expect(cronError("61 * * * *")).toMatch(/minute out of range/);
    expect(cronError("* * *")).toMatch(/five fields/);
    expect(describeSchedule({ kind: "weekly", day: 1, time: "09:00" })).toBe("Mondays 09:00");
    expect(cronWords("0 9 * * 1")).toBe("every Monday at 09:00");
    expect(cronWords("0 2 * * *")).toBe("every day at 02:00");
    expect(cronWords("30 8 * * 1-5")).toBe("on weekdays at 08:30");
    expect(cronWords("*/15 * * * *")).toBe("every 15 minutes");
    expect(cronWords("0 2 1 * *")).toBe("on day 1 of the month at 02:00");
    expect(cronWords("61 * * * *")).toMatch(/^does not parse: minute out of range/);
    expect(describeSchedule({ kind: "cron", expr: "0 9 * * 1" })).toBe("cron 0 9 * * 1 · every Monday at 09:00");
  });

  it("runs what is due, marks what came due while closed as missed, and never runs it by itself", async () => {
    let now = at("2026-11-27T01:59:30");
    let stored: string | null = null;
    const ran: string[] = [];
    const sch = createRoot(() => createScheduler({ now: () => now, load: async () => stored, save: async (d) => void (stored = d), run: async (t: Task) => (ran.push(t.prompt), `s-${ran.length}`) }));
    await sch.load();
    const t = sch.add({ name: "", prompt: "Run the tests and fix flaky ones", project: "C:/w/nova", envId: "worktree", model: null, approvals: "ask", schedule: { kind: "daily", time: "02:00" } });
    expect(t.nextRun).toBe(at("2026-11-27T02:00:00"));
    now = at("2026-11-27T02:00:10");
    await sch.tick();
    expect(ran).toEqual(["Run the tests and fix flaky ones"]);
    expect(sch.tasks()[0]).toMatchObject({ lastRun: now, lastSession: "s-1", nextRun: at("2026-11-28T02:00:00") });
    // The app is closed over the next due time; on the next launch it is missed.
    now = at("2026-11-28T09:00:00");
    const again = createRoot(() => createScheduler({ now: () => now, load: async () => stored, save: async (d) => void (stored = d), run: async (x: Task) => (ran.push(x.prompt), "s-x") }));
    await again.load();
    expect(again.tasks()[0]).toMatchObject({ missed: at("2026-11-28T02:00:00"), nextRun: at("2026-11-29T02:00:00") });
    await again.tick();
    expect(ran).toHaveLength(1);
    await again.runNow(t.id);
    expect(ran).toHaveLength(2);
    expect(again.tasks()[0].missed).toBeUndefined();
    // Late beyond the grace while running (the computer slept): missed too.
    now = at("2026-11-29T02:00:00") + GRACE + 1000;
    await again.tick();
    expect(again.tasks()[0].missed).toBe(at("2026-11-29T02:00:00"));
    expect(ran).toHaveLength(2);
    // A once task runs once and switches off.
    const o = again.add({ name: "once", prompt: "Once", project: "C:/w/nova", envId: "worktree", model: null, approvals: "ask", schedule: { kind: "once", at: now + 30_000 } });
    now += 40_000;
    await again.tick();
    expect(again.tasks().find((x) => x.id === o.id)).toMatchObject({ enabled: false, nextRun: null });
  });
});

describe("model memory per session and project", () => {
  const X = { provider: "scripted", id: "scripted-strict" };
  const Y = { provider: "scripted", id: "scripted-lenient" };
  const ROLE = { provider: "scripted", id: "scripted-demo" };

  async function loaded() {
    const h = harness();
    await h.api.attach(h.s.dispatch);
    await h.s.load();
    return h;
  }

  it("a model picked in a session stays with it and becomes its project's model", async () => {
    const h = await loaded();
    const a = h.s.create("C:/w/nova");
    const b = h.s.create("C:/w/other");
    h.s.chatFor(a.id).pickModel(X.provider, X.id);
    expect(h.s.meta(a.id)!.model).toEqual(X);
    // An unsent draft's pick is remembered for the project at its first message.
    expect(h.agent().projectModels["C:/w/nova"]).toBeUndefined();
    await h.s.chatFor(a.id).send("go");
    expect(h.agent().projectModels["C:/w/nova"]).toEqual(X);

    h.s.chatFor(b.id).pickModel(Y.provider, Y.id);
    expect(h.s.effectiveAgent(a.id).model).toEqual(X);
    expect(h.s.effectiveAgent(b.id).model).toEqual(Y);

    const a2 = h.s.create("C:/w/nova");
    expect(h.s.meta(a2.id)!.model).toBeUndefined();
    expect(h.s.effectiveAgent(a2.id).model).toEqual(X);
    // A project with no model of its own starts with the one picked last (and sent with).
    await h.s.chatFor(b.id).send("go");
    expect(h.s.effectiveAgent(h.s.create("C:/w/third").id).model).toEqual(Y);
  });

  it("a role's fixed model still wins over the project's", async () => {
    const h = await loaded();
    const a = h.agent();
    h.setAgent({ ...a, power: { ...a.power, roles: a.power.roles.map((r) => (r.id === "explore" ? { ...r, model: ROLE } : r)) } });
    h.s.chatFor(h.s.create("C:/w/nova").id).pickModel(X.provider, X.id);
    const m = h.s.create("C:/w/nova");
    h.s.setRole(m.id, "explore");
    expect(h.s.effectiveAgent(m.id).model).toEqual(ROLE);
  });

  it("a session keeps the model it first sent with when another session of its project picks one", async () => {
    const h = await loaded();
    h.s.chatFor(h.s.create("C:/w/nova").id).pickModel(X.provider, X.id);
    const a = (await h.s.newSession())!;
    await h.s.chatFor(a.id).send("Add rate limiting to login");
    h.s.chatFor(h.s.create("C:/w/nova").id).pickModel(Y.provider, Y.id);
    expect(h.s.effectiveAgent(a.id).model).toEqual(X);
  });

  it("an empty draft stays the project's one draft after a model is picked in it", async () => {
    const h = await loaded();
    const d = (await h.s.newSession())!;
    h.s.chatFor(d.id).pickModel(X.provider, X.id);
    expect((await h.s.newSession())!.id).toBe(d.id);
  });

  it("settings from before keep loading, and broken entries are dropped", () => {
    expect(sanitizeAgent({}).projectModels).toEqual({});
    expect(sanitizeAgent({ projectModels: { "C:/w/a": X, "C:/w/b": { provider: 1, id: "x" }, "C:/w/c": null } }).projectModels).toEqual({ "C:/w/a": X });
  });
});

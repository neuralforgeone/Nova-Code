import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import { DEFAULT_GIT, apiOk, prefixOk, sanitizeGit, webBase, type GitSettings } from "./gitcfg";
import { checkFollowUp, checkState, commentFollowUp, createShip, duration, notPassingText, summarize, threadText, trimLog } from "./ship";
import { metaLine, prLine, restoreList, type SessionMeta } from "./sessions";
import { createDrafts, type Check, type Pr, type ShipApi } from "./shipapi";

const DIFF = "diff --git a/src/limiter.rs b/src/limiter.rs\nnew file mode 100644\n--- /dev/null\n+++ b/src/limiter.rs\n@@ -0,0 +1,3 @@\n+pub struct Limiter {\n+    max: u32,\n+}\n";

function meta(p: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id: "s1",
    project: "C:/repo",
    title: "Add rate limiting to login",
    createdAt: 0,
    updatedAt: 0,
    envId: "worktree",
    envType: "worktree",
    envName: "Worktree",
    folder: "C:/wt/rl",
    branch: "nova/rl",
    base: "main",
    worktree: true,
    setupDone: true,
    archived: false,
    noMemory: false,
    last: "done",
    note: "",
    changes: { added: 3, removed: 0 },
    ...p,
  };
}

const pr = (p: Partial<Pr> = {}): Pr => ({ number: 12, url: "http://mock/pull/12", title: "Add rate limiting", state: "open", merged: false, draft: false, headRef: "nova/rl", headSha: "abc1234", baseRef: "main", mergeableState: null, ...p });
const check = (name: string, status: string, conclusion: string | null, extra: Partial<Check> = {}): Check => ({ id: name.length, name, status, conclusion, startedAt: "2026-11-27T10:00:00Z", completedAt: status === "completed" ? "2026-11-27T10:01:05Z" : null, summary: "", url: "", ...extra });

function harness(o: { identity?: boolean; connected?: boolean; checks?: Check[][]; noProvider?: boolean; hidden?: boolean; sessionModel?: string } = {}) {
  const calls: string[] = [];
  let m = meta();
  let ahead = 1;
  let upstream: string | null = null;
  let currentPr: Pr | null = null;
  let checkRound = 0;
  const sent: string[] = [];
  const toasts: string[] = [];
  const opened: string[] = [];
  const timers: { f: () => void; ms: number }[] = [];
  let hidden = o.hidden ?? false;
  /** Lets a test do something while a call is under way. */
  const during: Partial<Record<"merge" | "pr" | "push" | "draft", () => Promise<unknown>>> = {};
  const api: ShipApi = {
    fileDiff: async (_f, rel, cached) => (calls.push(`diff ${rel} ${cached}`), DIFF),
    apply: async () => {},
    discard: async () => {},
    identity: async () => (o.identity === false ? { name: null, email: null } : { name: "Ada", email: "ada@example.com" }),
    setIdentity: async (_f, n, e) => void calls.push(`identity ${n} ${e}`),
    commit: async (_f, msg) => {
      if (o.identity === false && !calls.some((c) => c.startsWith("identity "))) throw new Error("identity");
      calls.push(`commit ${msg}`);
      ahead = 1;
      return { sha: "abc1234", summary: msg.split("\n")[0], files: 2 };
    },
    branchInfo: async () => ({ branch: "nova/rl", head: "abc1234", upstream, ahead, sinceBase: 1, mergeBase: "000" }),
    rangeDiff: async (_f, _b, wt) => (calls.push(`range ${wt}`), DIFF),
    log: async () => ["Add per-IP rate limiting to login"],
    remote: async () => ({ remote: "origin", url: "http://127.0.0.1:5999/nova/nova-api.git", origin: "http://127.0.0.1:5999", owner: "nova", name: "nova-api" }),
    push: async (_f, remote, branch, apiBase) => {
      await during.push?.();
      calls.push(`push ${remote} ${branch} ${apiBase}`);
      upstream = `${remote}/${branch}`;
      ahead = 0;
      return " * [new branch] HEAD -> nova/rl";
    },
    deleteBranch: async () => {},
    ghTokenSet: async () => ({ login: "dev" }),
    ghTokenDelete: async () => {},
    ghStatus: async () => (o.connected === false ? null : { login: "dev" }),
    ghDeviceStart: async () => ({ userCode: "ABCD-1234", verificationUri: "http://mock/login/device", interval: 1, expiresIn: 900 }),
    ghDevicePoll: async () => ({ status: "pending", login: null, interval: null, message: null }),
    ghDeviceCancel: async () => {},
    prCreate: async (_a, owner, repo, p) => {
      calls.push(`pr ${owner}/${repo} ${p.head}->${p.base} draft=${p.draft} ${p.title}`);
      currentPr = pr({ title: p.title, draft: p.draft });
      return currentPr;
    },
    prGet: async () => {
      const mine = m.id === "s2" ? pr({ number: 99, headRef: "nova/other" }) : currentPr!;
      await during.pr?.();
      return mine;
    },
    prFind: async () => (m.id === "s2" ? pr({ number: 99, headRef: "nova/other" }) : currentPr),
    checks: async () => {
      const rounds = o.checks ?? [[check("tests", "completed", "success")]];
      return rounds[Math.min(checkRound++, rounds.length - 1)];
    },
    checkLog: async () => "line 1\nerror: magic number in a duration; use a named const\n --> src/limiter.rs:37:26\n\n",
    comments: async () => [{ id: 9, path: "src/limiter.rs", line: 37, body: "Use a const for the 60 s window.", author: "reviewer", url: "" }],
    merge: async (_a, _o, _r, n, method, sha) => {
      calls.push(`merge #${n} ${method} ${sha}`);
      await during.merge?.();
      currentPr = { ...currentPr!, merged: true, state: "closed" };
      return { merged: true, sha: "fff", message: "Pull Request successfully merged" };
    },
    deleteRemoteBranch: async (_a, _o, _r, b) => void calls.push(`delete remote ${b}`),
  };
  let git: GitSettings = { ...DEFAULT_GIT, api: "http://127.0.0.1:5999" };
  const agent: AgentSettings = {
    ...DEFAULT_AGENT,
    providers: o.noProvider ? [] : [{ id: "scripted", preset: "scripted", kind: "scripted", name: "Scripted demo", hasKey: false, models: [{ id: "scripted-demo", name: "Scripted demo", window: 200_000, on: true }, { id: "scripted-alt", name: "Scripted alt", window: 200_000, on: true }] }],
  };
  const sessionAgent: AgentSettings = { ...agent, model: { provider: "scripted", id: o.sessionModel ?? "scripted-demo" } };
  const drafts: string[] = [];
  const models: string[] = [];
  const ship = createRoot(() =>
    createShip({
      api,
      draft: async (_p, model, kind) => {
        drafts.push(kind);
        models.push(model);
        await during.draft?.();
        if (kind === "commit") return "Add per-IP rate limiting to login";
        if (kind === "pr") return "Add per-IP rate limiting to login\n\n## What changed\n- limiter";
        return JSON.stringify([{ file: "src/limiter.rs", start: 1, end: 3, reason: "A new limiter." }]);
      },
      git: () => git,
      agent: (id) => (id ? sessionAgent : agent),
      meta: () => m,
      patchMeta: (_id, p) => void (m = { ...m, ...p }),
      chatOf: () => ({ send: async (t: string) => void sent.push(t), thread: () => ({ items: [{ k: "user", id: "u", text: "Add rate limiting to login", atts: [] }] }) }) as never,
      refreshStatus: async () => {},
      toast: (t) => void toasts.push(t),
      ask: async () => "remove",
      openAt: async (p, l, e) => (opened.push(`${p}:${l}-${e}`), true),
      retire: async (id, head) => (calls.push(id === "s1" ? `retire ${head}` : `retired the wrong session ${id}`), true),
      hidden: () => hidden,
      setTimer: (f, ms) => (timers.push({ f, ms }), timers.length),
      clearTimer: () => {},
    }),
  );
  /** Shows another session, as a click in the list does. */
  const show = async (id: string) => {
    m = id === "s1" ? { ...first } : meta({ id, title: "Other", folder: "C:/wt/other", branch: "nova/other" });
    await ship.refresh();
  };
  const first = m;
  return { ship, calls, sent, toasts, opened, timers, drafts, models, during, show, meta: () => m, setGit: (g: Partial<GitSettings>) => (git = { ...git, ...g }), setHidden: (h: boolean) => (hidden = h) };
}

describe("git settings", () => {
  it("sanitize with safe defaults", () => {
    expect(sanitizeGit(undefined)).toEqual(DEFAULT_GIT);
    const g = sanitizeGit({ api: "http://api.github.com", prefix: "../x", remote: "-x", mergeMethod: "yolo", clientId: "a b", draftPrs: true, cleanupAfterMerge: false });
    expect(g.api).toBe("https://api.github.com");
    expect(g.prefix).toBe("nova/");
    expect(g.remote).toBe("origin");
    expect(g.mergeMethod).toBe("squash");
    expect(g.clientId).toBe("");
    expect(g.draftPrs).toBe(true);
    expect(g.cleanupAfterMerge).toBe(false);
    expect(JSON.stringify(sanitizeGit({ token: "ghp_x" }))).not.toContain("ghp_");
  });

  it("check API bases, prefixes and web hosts like the core", () => {
    expect(apiOk("http://127.0.0.1:5999")).toBe(true);
    expect(apiOk("https://ghe.example.com/api/v3")).toBe(true);
    expect(apiOk("http://example.com")).toBe(false);
    expect(prefixOk("team/ai-")).toBe(true);
    expect(prefixOk("nova")).toBe(false);
    expect(webBase("https://api.github.com")).toBe("https://github.com");
    expect(webBase("http://127.0.0.1:5999")).toBe("http://127.0.0.1:5999");
  });
});

describe("pull request state words", () => {
  it("count checks and name the state", () => {
    const cs = [check("tests", "completed", "success"), check("lint", "completed", "failure"), check("build", "in_progress", null)];
    expect(cs.map(checkState)).toEqual(["pass", "fail", "pending"]);
    const s = summarize(pr(), cs, "nova", "nova-api");
    expect(prLine(s)).toBe("PR #12 · 1 check failing");
    expect(prLine({ ...s, failing: 0 })).toBe("PR #12 · checks running");
    expect(prLine({ ...s, failing: 0, pending: 0 })).toBe("PR #12 · ready to merge");
    expect(prLine({ ...s, state: "merged" })).toBe("merged #12");
    expect(prLine(summarize(pr({ mergeableState: "dirty" }), [], "nova", "nova-api"))).toBe("PR #12 · merge conflicts");
    expect(metaLine(meta({ pr: { ...s, state: "merged" } }), undefined, 0)).toBe("merged #12 · just now");
    expect(duration(cs[0])).toBe("1 m 5 s");
    expect(notPassingText([check("a", "in_progress", null), check("b", "queued", null), check("c", "in_progress", null)])).toBe("3 checks still running");
    expect(notPassingText(cs)).toBe("1 failing, 1 running");
    expect(notPassingText([check("a", "completed", "failure"), check("bb", "completed", "failure")])).toBe("2 checks failing");
    expect(notPassingText([check("a", "in_progress", null)])).toBe("1 check still running");
    expect(restoreList({ sessions: [{ ...meta(), pr: s }] })[0].pr).toEqual(s);
    expect(restoreList({ sessions: [{ ...meta(), pr: { number: "x" } }] })[0].pr).toBeUndefined();
  });

  it("follow-up messages carry the check, log tail, file, line and author", () => {
    const t = checkFollowUp(check("lint", "completed", "failure", { summary: "1 warning" }), 12, "a\n".repeat(80) + "error: magic number\n --> src/limiter.rs:37:26\n\n");
    expect(t).toContain('"lint" check failed on pull request #12');
    expect(t).toContain("magic number");
    expect(t.split("\n").filter((l) => l === "a").length).toBeLessThanOrEqual(40);
    const c = commentFollowUp({ id: 1, path: "src/limiter.rs", line: 37, body: "Use a const\nfor the window.", author: "reviewer", url: "" }, 12);
    expect(c).toContain("@reviewer");
    expect(c).toContain("src/limiter.rs:37");
    expect(c).toContain("> Use a const\n> for the window.");
    expect(trimLog("x\n\n\n")).toBe("x");
    expect(threadText([{ k: "user", id: "u", text: "hi", atts: [] }, { k: "step", id: "s", kind: "run", target: "cargo test", state: "ok", meta: "9 passed" }])).toBe("user: hi\nran cargo test: 9 passed");
  });
});

describe("review and ship store", () => {
  it("drafts a message, commits, pushes with the API base, and opens a pull request", async () => {
    const h = harness();
    await h.ship.refresh();
    expect(h.ship.login()).toBe("dev");
    await h.ship.generateMessage();
    expect(h.ship.message()).toBe("Add per-IP rate limiting to login");
    expect(h.calls).toContain("diff . true");
    expect(await h.ship.commit()).toBe(true);
    expect(h.calls).toContain("commit Add per-IP rate limiting to login");
    expect(await h.ship.push()).toBe(true);
    expect(h.calls).toContain("push origin nova/rl http://127.0.0.1:5999");
    expect(h.ship.branch()?.upstream).toBe("origin/nova/rl");
    await h.ship.startPr();
    expect(h.ship.prDraft()?.title).toBe("Add per-IP rate limiting to login");
    h.setGit({ draftPrs: true });
    h.ship.setPrDraft({ ...h.ship.prDraft()!, draft: true });
    expect(await h.ship.createPr()).toBe(true);
    expect(h.calls.find((c) => c.startsWith("pr "))).toBe("pr nova/nova-api nova/rl->main draft=true Add per-IP rate limiting to login");
    expect(h.meta().pr?.number).toBe(12);
  });

  it("asks for an identity when the repo has none, then commits", async () => {
    const h = harness({ identity: false });
    await h.ship.refresh();
    expect(h.ship.identityMissing()).toBe(true);
    h.ship.setMessage("Add limiter");
    expect(await h.ship.commit()).toBe(false);
    expect(h.ship.identityMissing()).toBe(true);
    expect(await h.ship.saveIdentity("Ada", "ada@example.com")).toBe(true);
    expect(h.ship.identityMissing()).toBe(false);
    expect(await h.ship.commit()).toBe(true);
  });

  it("drafts with the session's model, not the app's", async () => {
    const h = harness({ sessionModel: "scripted-alt" });
    await h.ship.refresh();
    await h.ship.generateMessage();
    expect(h.models).toEqual(["scripted-alt"]);
  });

  it("without a provider, drafts fall back to NovaCode's own wording", async () => {
    const h = harness({ noProvider: true });
    await h.ship.refresh();
    await h.ship.generateMessage();
    expect(h.drafts).toEqual([]);
    expect(h.ship.message()).toBe("Add per-IP rate limiting to login");
  });

  it("without GitHub, pushes carry no API base and no PR is read", async () => {
    const h = harness({ connected: false });
    await h.ship.refresh();
    expect(h.ship.login()).toBeNull();
    await h.ship.push();
    expect(h.calls).toContain("push origin nova/rl null");
    expect(h.ship.pr()).toBeNull();
  });

  it("polls with backoff while checks run, and waits while the app is hidden", async () => {
    const h = harness({ checks: [[check("tests", "in_progress", null)], [check("tests", "in_progress", null)], [check("tests", "completed", "success")]] });
    await h.ship.refresh();
    await h.ship.push();
    await h.ship.startPr();
    await h.ship.createPr();
    expect(h.timers.length).toBe(1);
    expect(h.timers[0].ms).toBe(4000);
    await h.timers[0].f();
    expect(h.timers[1].ms).toBe(8000);
    h.setHidden(true);
    await h.timers[1].f();
    expect(h.timers.length).toBe(2); // hidden: no fetch, no new timer
    h.setHidden(false);
    h.ship.onVisible();
    expect(h.timers.length).toBe(3);
    await h.timers[2].f();
    expect(h.meta().pr?.pending).toBe(0);
    expect(h.timers.length).toBe(3); // panel closed and nothing pending: polling stops
  });

  it("an open pull request found on refresh (a switch or restart) starts polling while a check runs", async () => {
    const h = harness({ checks: [[check("tests", "in_progress", null)]] });
    await h.ship.refresh();
    await h.ship.push();
    await h.ship.startPr();
    await h.ship.createPr();
    h.ship.stopPolling();
    const before = h.timers.length;
    expect(h.ship.polling()).toBe(false);
    await h.ship.refresh(); // the session comes back on screen with its PR
    expect(h.ship.polling()).toBe(true);
    expect(h.timers.length).toBe(before + 1);
    expect(h.timers[h.timers.length - 1].ms).toBe(4000);
  });

  it("sends a failing check and a review comment back to the agent", async () => {
    const h = harness({ checks: [[check("lint", "completed", "failure")]] });
    await h.ship.refresh();
    await h.ship.push();
    await h.ship.startPr();
    await h.ship.createPr();
    expect(prLine(h.meta().pr!)).toBe("PR #12 · 1 check failing");
    await h.ship.sendCheck(h.ship.checks()[0]);
    expect(h.sent[0]).toContain('"lint" check failed');
    expect(h.sent[0]).toContain("src/limiter.rs:37:26");
    await h.ship.sendComment(h.ship.comments()[0]);
    expect(h.sent[1]).toContain("@reviewer");
  });

  it("merge with failing checks needs a second confirm, then cleans up", async () => {
    const h = harness({ checks: [[check("lint", "completed", "failure")]] });
    await h.ship.refresh();
    await h.ship.push();
    await h.ship.startPr();
    await h.ship.createPr();
    expect(await h.ship.merge(false)).toBe("confirm");
    expect(h.calls.some((c) => c.startsWith("merge"))).toBe(false);
    expect(await h.ship.merge(true)).toBe(true);
    expect(h.calls).toContain("merge #12 squash abc1234");
    expect(h.calls).toContain("delete remote nova/rl");
    expect(h.calls).toContain("retire abc1234");
    expect(h.meta().note).toBe("merged #12");
    expect(h.meta().last).toBe("done");
    expect(prLine(h.meta().pr!)).toBe("merged #12");
  });

  it("merges right away when every check passed; cleanup is optional", async () => {
    const h = harness();
    h.setGit({ cleanupAfterMerge: false, mergeMethod: "rebase" });
    await h.ship.refresh();
    await h.ship.push();
    await h.ship.startPr();
    await h.ship.createPr();
    expect(await h.ship.merge(false)).toBe(true);
    expect(h.calls).toContain("merge #12 rebase abc1234");
    expect(h.calls.some((c) => c.startsWith("retire"))).toBe(false);
  });

  it("walks through steps, jumping the editor to each hunk", async () => {
    const h = harness();
    await h.ship.refresh();
    await h.ship.startWalk();
    expect(h.calls).toContain("range true");
    expect(h.ship.walk()?.steps).toHaveLength(1);
    expect(h.opened).toEqual(["src/limiter.rs:1-3"]);
    await h.ship.next();
    expect(h.ship.walk()).toBeNull();
  });
});

describe("drafts channel", () => {
  it("routes draft answers by id and keeps them out of sessions", async () => {
    const sent: unknown[] = [];
    const d = createDrafts(async (c) => void sent.push(c));
    const p = d.request({ id: "scripted", kind: "scripted" }, "scripted-demo", "commit", { diff: "" });
    const id = (sent[0] as { id: string }).id;
    expect((sent[0] as { sid: string }).sid).toBe("draft");
    expect(d.onEvent({ sid: "draft", t: "draft", id, text: "Add x" })).toBe(true);
    await expect(p).resolves.toBe("Add x");
    expect(d.onEvent({ sid: "s1", t: "status", kind: "think" })).toBe(false);
    const q = d.request({ id: "m", kind: "muse" }, "x", "pr", { diff: "" });
    d.onEvent({ sid: "draft", t: "draft", id: (sent[1] as { id: string }).id, error: "cannot" });
    await expect(q).rejects.toThrow("cannot");
  });
});

describe("another session is opened while something runs", () => {
  /** Session s1 with an open pull request, its panel loaded. */
  async function ready() {
    const h = harness();
    await h.ship.refresh();
    await h.ship.push();
    h.ship.setPrDraft({ title: "T", body: "B", draft: false });
    await h.ship.createPr();
    h.calls.length = 0;
    return h;
  }

  it("a merge cleans up its own session, never the one on screen", async () => {
    const h = await ready();
    h.during.merge = () => h.show("s2");
    expect(await h.ship.merge(true)).toBe(true);
    expect(h.calls).toEqual(["merge #12 squash abc1234", "delete remote nova/rl", "retire abc1234"]);
    expect(h.ship.pr()?.number).toBe(99);
    expect(h.ship.pr()?.merged).toBe(false);
  });

  it("a merge stops when the session changes before it was sent", async () => {
    const h = await ready();
    h.during.pr = async () => {
      h.during.pr = undefined;
      await h.show("s2");
    };
    expect(await h.ship.merge(true)).toBe(false);
    expect(h.calls.filter((c) => /merge|delete|retire/.test(c))).toEqual([]);
  });

  it("drafts land in the session that asked for them and come back with it", async () => {
    const h = harness();
    await h.ship.refresh();
    h.during.draft = () => h.show("s2");
    await h.ship.generateMessage();
    expect(h.ship.message()).toBe("");
    await h.show("s1");
    expect(h.ship.message()).toBe("Add per-IP rate limiting to login");
    await h.ship.startPr();
    expect(h.ship.prDraft()).toBeNull();
    h.ship.setMessage("typed in s2");
    await h.show("s1");
    expect(h.ship.prDraft()?.title).toBe("Add per-IP rate limiting to login");
    h.ship.setMessage("typed in s1");
    await h.show("s2");
    expect(h.ship.message()).toBe("typed in s2");
    expect(h.ship.prDraft()).toBeNull();
    await h.show("s1");
    expect(h.ship.message()).toBe("typed in s1");
  });

  it("each action has its own busy mark: a push cannot start twice", async () => {
    const h = harness();
    await h.ship.refresh();
    let release = () => {};
    h.during.push = () => new Promise<void>((r) => (release = r));
    const first = h.ship.push();
    await h.ship.generateMessage();
    expect(h.ship.busy("push")).toBe(true);
    expect(h.ship.busy("message")).toBe(false);
    expect(await h.ship.push()).toBe(false);
    await h.show("s2");
    expect(h.ship.busy("push")).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(h.calls.filter((c) => c.startsWith("push"))).toHaveLength(1);
    expect(h.ship.pushOut()).toBe("");
  });
});

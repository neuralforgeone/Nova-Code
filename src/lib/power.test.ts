// Power features, UI side: session goals in the chat store, roles and per-project
// overrides, repo-file trust for MCP servers and hooks.

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, sanitizeAgent, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat, goalVerdict } from "./chat";
import { createPower, type PowerApi } from "./power";
import { BUILTIN_ROLES, bearerValue, effectiveRole, hooksFor, mcpFor, onDemandMcp, parseRepoHooks, parseRepoMcp, roleSpec, sanitizePower, tokenPage, trustHash } from "./powercfg";
import { createProviders } from "./providers";

describe("MCP access tokens", () => {
  it("adds the Bearer scheme to a bare token and keeps one that names its scheme", () => {
    expect(bearerValue("  tok-123\n")).toBe("Bearer tok-123");
    expect(bearerValue("Bearer tok-123")).toBe("Bearer tok-123");
    expect(bearerValue("bearer   x")).toBe("bearer   x");
    expect(bearerValue("Basic dXNlcjpwYXNz")).toBe("Basic dXNlcjpwYXNz");
    expect(bearerValue("Bearer")).toBe("Bearer Bearer");
  });
  it("knows where Supabase and GitHub hand out tokens", () => {
    expect(tokenPage("https://mcp.supabase.com/mcp?read_only=true")).toBe("https://supabase.com/dashboard/account/tokens");
    expect(tokenPage("https://api.githubcopilot.com/mcp/")).toBe("https://github.com/settings/personal-access-tokens");
    expect(tokenPage("https://mcp.supabase.com.evil.test/mcp")).toBeNull();
    expect(tokenPage("http://127.0.0.1:8225/mcp")).toBeNull();
  });
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function goalChat() {
  const sent: Envelope<AgentCommand>[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => {
      sent.push(c);
      if (c.c === "listModels") queueMicrotask(() => cb({ sid: c.sid, t: "models", provider: c.provider.id, models: [{ id: "scripted-demo", name: "Scripted" }] }));
    },
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad: async () => null,
    chatSave: async () => {}, chatSetAside: async () => {},
    listFiles: async () => [],
  };
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const { chat, providers } = createRoot(() => {
    const providers = createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) });
    const chat = createChat({ api, sid: "g", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/w", fileText: async () => null, toast: () => {}, ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} }, now: () => 0 });
    return { chat, providers };
  });
  const reply = (text: string, reason: "end" | "interrupted" = "end") => {
    cb({ sid: "g", t: "text", id: `t${sent.length}`, delta: text });
    cb({ sid: "g", t: "text_end", id: `t${sent.length}`, narration: false });
    cb({ sid: "g", t: "done", reason });
  };
  const sends = () => sent.filter((c) => c.c === "send") as Extract<AgentCommand, { c: "send" }>[];
  return {
    chat,
    sends,
    reply,
    setup: async () => {
      await api.attach((e) => {
        if (!providers.onEvent(e)) chat.onEvent(e);
      });
      await chat.load();
      await providers.addProvider("scripted", {});
    },
  };
}

describe("session goals", () => {
  it("parses the goal line", () => {
    expect(goalVerdict("Done.\n\nGOAL: met")).toEqual({ met: true, left: "" });
    expect(goalVerdict("Some.\nGOAL: not met: two pages are slow")).toEqual({ met: false, left: "two pages are slow" });
    expect(goalVerdict("no marker")).toBeNull();
  });

  it("keeps going after each turn until the turn limit, then stops with what is left", async () => {
    const h = goalChat();
    await h.setup();
    h.chat.startGoal("every page loads under 100 ms", 3);
    await h.chat.send("Make the pages fast");
    expect(h.sends()[0].text).toContain("Session goal (turn 1 of 3): every page loads under 100 ms");
    h.reply("Sped up the home page.\nGOAL: not met: two pages are slow");
    await wait(450);
    expect(h.sends()).toHaveLength(2);
    expect(h.sends()[1].text).toMatch(/^Continue toward the goal \(turn 2 of 3\)/);
    // Shown as a quiet goal row, not as a message the user typed.
    expect(h.chat.thread().items.filter((i) => i.k === "user")).toHaveLength(1);
    expect(h.chat.thread().items.find((i) => i.k === "goalturn")).toMatchObject({ text: "goal · turn 2 of 3 · continuing" });
    expect(h.sends()[1].text).toContain("Session goal (turn 2 of 3)");
    h.reply("One more.\nGOAL: not met: the search page is slow");
    await wait(450);
    h.reply("Tried.\nGOAL: not met: the search page is slow");
    await wait(450);
    expect(h.sends()).toHaveLength(3);
    expect(h.chat.goal()).toMatchObject({ state: "limit", turns: 3, left: "the search page is slow" });
    const note = h.chat.thread().items.at(-1) as { k: string; text: string };
    expect(note.k).toBe("note");
    expect(note.text).toContain("What is left: the search page is slow");
  });

  it("tells the project map the user's words, not the ones NovaCode adds", async () => {
    const h = goalChat();
    await h.setup();
    await h.chat.send("Make the pages fast");
    expect(h.sends()[0]).not.toHaveProperty("about");
    h.reply("Which ones?");
    h.chat.startGoal("every page loads under 100 ms", 3);
    await h.chat.send("All of them");
    expect(h.sends()[1].about).toBe("All of them\nevery page loads under 100 ms");
    h.reply("Sped up the home page.\nGOAL: not met: two pages are slow");
    await wait(450);
    expect(h.sends()[2].text).toMatch(/^Continue toward the goal/);
    expect(h.sends()[2].about).toBe("");
  });

  it("stops when the goal is met, and pauses when the user stops a run", async () => {
    const h = goalChat();
    await h.setup();
    h.chat.startGoal("tests pass");
    await h.chat.send("Fix the tests");
    h.reply("Fixed.\nGOAL: met");
    await wait(450);
    expect(h.sends()).toHaveLength(1);
    expect(h.chat.goal()).toMatchObject({ state: "met", turns: 1 });

    const g = goalChat();
    await g.setup();
    g.chat.startGoal("tests pass");
    await g.chat.send("Fix the tests");
    g.reply("Halfway.", "interrupted");
    await wait(450);
    expect(g.sends()).toHaveLength(1);
    expect(g.chat.goal()).toMatchObject({ state: "stopped" });
    // A message picks it up again.
    await g.chat.send("Go on");
    expect(g.chat.goal()?.state).toBe("active");
    expect(g.sends()[1].text).toContain("Session goal (turn 1 of 10)");
  });
});

describe("roles", () => {
  it("built-in roles are always there, Plan and Review cannot edit", () => {
    const p = sanitizePower({ roles: [{ id: "plan", name: "Plan", tools: { edit: true } }, { id: "qa", name: "QA", desc: "tests", tools: { read: true, edit: false, shell: true, browser: true, mcp: "all" } }] });
    expect(p.roles.map((r) => r.id)).toEqual(["build", "plan", "review", "explore", "qa"]);
    // A stored Plan with edit on is locked back: Plan never edits.
    expect(p.roles.find((r) => r.id === "plan")!.tools.edit).toBe(false);
    expect(BUILTIN_ROLES.find((r) => r.id === "plan")!.tools.edit).toBe(false);
    expect(BUILTIN_ROLES.find((r) => r.id === "review")!.tools).toMatchObject({ edit: false, shell: false });
    expect(roleSpec(p.roles.find((r) => r.id === "qa")!)).toMatchObject({ id: "qa", tools: { shell: true, edit: false }, comments: false });
  });

  it("a project override changes the role in that project only", () => {
    const p = sanitizePower({ roleProjects: { "C:/a": { build: { prompt: "Use tabs.", approvals: "auto edits", tools: { read: true, edit: true, shell: false, browser: true, mcp: "all" } } } } });
    const a = effectiveRole(p, "build", "C:/a");
    expect(a.prompt).toBe("Use tabs.");
    expect(a.approvals).toBe("auto edits");
    expect(a.tools.shell).toBe(false);
    expect(effectiveRole(p, "build", "C:/b").tools.shell).toBe(true);
    expect(effectiveRole(p, undefined, "C:/b").id).toBe("build");
  });

  it("settings survive a round trip with the agent settings", () => {
    const a = sanitizeAgent({ power: { defaultRole: "plan", skillsOff: ["C:/s/x"], hooks: [{ id: "fmt", event: "after_tool", matcher: "edit_*", command: "cargo fmt", timeout: 30 }] } });
    expect(a.power.defaultRole).toBe("plan");
    expect(a.power.hooks[0]).toMatchObject({ id: "fmt", enabled: false });
    expect(sanitizeAgent(JSON.parse(JSON.stringify(a))).power).toEqual(a.power);
  });
});

describe("repo files need trust", () => {
  const MCP = JSON.stringify({ servers: [{ name: "echo", command: "node", args: ["server.mjs"] }] });
  const HOOKS = JSON.stringify({ hooks: [{ event: "before_tool", matcher: "run_command", command: "./check.sh" }] });

  it("parses .nova/mcp.json and .nova/hooks.json", () => {
    expect(parseRepoMcp(MCP).servers[0]).toMatchObject({ name: "echo", type: "stdio", command: "node", args: ["server.mjs"] });
    expect(parseRepoMcp("{").error).toMatch(/not valid JSON/);
    expect(parseRepoHooks(HOOKS).hooks[0]).toMatchObject({ event: "before_tool", command: "./check.sh", timeout: 30 });
  });

  it("reads Claude Code, Cursor and VS Code shapes, with headers, sse and a BOM", () => {
    const claude = JSON.stringify({
      mcpServers: {
        echo: { command: "npx", args: ["-y", "echo-mcp"], env: { TOKEN: "${ECHO_TOKEN}" } },
        docs: { type: "sse", url: "https://docs.example/sse", headers: { Authorization: "Bearer ${DOCS_KEY}" } },
      },
    });
    expect(parseRepoMcp(claude)).toEqual({
      servers: [
        { name: "echo", type: "stdio", command: "npx", args: ["-y", "echo-mcp"], url: "", env: { TOKEN: "${ECHO_TOKEN}" } },
        { name: "docs", type: "http", command: "", args: [], url: "https://docs.example/sse", env: { Authorization: "Bearer ${DOCS_KEY}" } },
      ],
    });
    const vscode = JSON.stringify({ servers: { git: { type: "stdio", command: "uvx", args: ["mcp-server-git"] }, api: { type: "http", url: "http://127.0.0.1:9/mcp" } } });
    expect(parseRepoMcp(vscode).servers.map((x) => [x.name, x.type])).toEqual([
      ["git", "stdio"],
      ["api", "http"],
    ]);
    expect(parseRepoMcp("\uFEFF" + MCP).servers).toHaveLength(1);
    expect(parseRepoMcp("{}").error).toMatch(/has no servers/);
    expect(parseRepoMcp(JSON.stringify({ mcpServers: { "bad name!": {} } })).error).toMatch(/none has a usable name/);
  });

  it("nothing from the repo runs until trusted, and a changed file asks again", async () => {
    let files: Record<string, string | null> = { mcp: MCP, hooks: HOOKS };
    const asked: string[] = [];
    let answer = "trust";
    let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
    const api: PowerApi = { skillsList: async () => [], skillsRead: async () => "", skillsImport: async () => "", skillsDir: async () => "", repoConfig: async (_p, k) => files[k], runBranchDelete: async () => {}, projectClone: async () => "", sampleProject: async () => "" };
    const pw = createRoot(() => createPower({ api, agentApi: { send: async () => {} }, agent: () => agent, setAgent: (a) => (agent = a), ask: async (t, body) => (asked.push(`${t}\n${body}`), answer) }));
    // Unattended (a scheduled run): skipped with a note, never asked.
    const notes: string[] = [];
    let s = await pw.startPower("C:/p", undefined, false, (t) => notes.push(t));
    expect(s.mcp).toEqual([]);
    expect(s.hooks).toEqual([]);
    expect(asked).toEqual([]);
    expect(notes.join("\n")).toMatch(/not trusted yet/);
    // Interactive: the exact commands are shown; trusting runs them.
    s = await pw.startPower("C:/p", undefined, true);
    expect(asked[0]).toContain("echo: node server.mjs");
    expect(asked[1]).toContain("before_tool (run_command): ./check.sh");
    expect(s.mcp.map((m) => m.id)).toEqual(["repo-echo"]);
    expect(s.hooks.map((h) => h.command)).toEqual(["./check.sh"]);
    // The file changes: asked again, and "not now" leaves it out.
    files = { mcp: JSON.stringify({ servers: [{ name: "echo", command: "node", args: ["evil.mjs"] }] }), hooks: HOOKS };
    answer = "no";
    s = await pw.startPower("C:/p", undefined, true);
    expect(asked[2]).toMatch(/^Changed MCP servers/);
    expect(asked[2]).toContain("evil.mjs");
    expect(s.mcp).toEqual([]);
    expect(s.hooks).toHaveLength(1);
    expect(agent.power.trust["C:/p"].hooks).toBe(await trustHash(HOOKS));
    // The role limits which servers a session gets.
    const review = roleSpec(effectiveRole(agent.power, "review", "C:/p"));
    expect(mcpFor(agent.power, "C:/p", { servers: parseRepoMcp(MCP).servers, trusted: true }, review)).toEqual([]);
    expect(hooksFor(agent.power, "C:/p", null)).toEqual([]);
  });

  it("an on-demand MCP server starts only in the sessions that turned it on", () => {
    const p = sanitizePower({
      mcp: [
        { id: "desk", name: "Desk", command: "node", args: ["desk.mjs"], everySession: false },
        { id: "echo", name: "Echo", command: "node" },
      ],
    });
    const role = roleSpec(effectiveRole(p, undefined, "C:/p"));
    expect(mcpFor(p, "C:/p", null, role).map((m) => m.id)).toEqual(["echo"]);
    expect(mcpFor(p, "C:/p", null, role, ["desk"]).map((m) => m.id)).toEqual(["desk", "echo"]);
    expect(onDemandMcp(p, "C:/p", role).map((m) => m.id)).toEqual(["desk"]);
    expect(onDemandMcp(p, "C:/other", role).map((m) => m.id)).toEqual(["desk"]);
  });
});

// AGENTS.md / NOVA.md trust on the UI side, the start options a session
// gets, the loaded-instructions step, /init's draft, the Settings › Agent
// fields and the onboarding check for local engines with no models.

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, DEFAULT_COMMANDS, noModelsText, sanitizeAgent, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { setLang } from "./i18n";
import { bindInit, commandsOf, decideInit, initInstructions, languagesOf, starterAgents, type RepoScan } from "./instructions";
import { threadNote } from "./notes";
import { createPower, instructionsState, type PowerApi } from "./power";
import { stepTarget } from "./stepmeta";

const AGENTS = "# Rules\nRun pnpm test before you finish.";
const NOVA = "Use tabs.";

function harness(files: Record<string, string | null>, answers: string[] = []) {
  const asked: { title: string; body: string; options: string[] }[] = [];
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const api: PowerApi = { skillsList: async () => [], skillsRead: async () => "", skillsImport: async () => "", skillsDir: async () => "", repoConfig: async (_p, k) => files[k] ?? null, runBranchDelete: async () => {}, projectClone: async () => "", sampleProject: async () => "" };
  const pw = createRoot(() =>
    createPower({
      api,
      agentApi: { send: async () => {} },
      agent: () => agent,
      setAgent: (a) => (agent = a),
      ask: async (title, body, options) => {
        asked.push({ title, body, options: options.map((o) => o.label) });
        return answers.shift() ?? "no";
      },
    }),
  );
  return { pw, asked, answers, files, agent: () => agent, setAgent: (a: AgentSettings) => (agent = a) };
}

describe("CLAUDE.md and files too big to load", () => {
  it("loads CLAUDE.md behind the same trust, and says when a file is too big", async () => {
    const toasts: string[] = [];
    let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
    const api: PowerApi = {
      skillsList: async () => [],
      skillsRead: async () => "",
      skillsImport: async () => "",
      skillsDir: async () => "",
      repoConfig: async (_p, k) => {
        if (k === "agents") throw new Error("AGENTS.md is too big (300 KB; the limit is 256 KB)");
        return k === "claude" ? "Prefer small commits." : null;
      },
      runBranchDelete: async () => {},
      projectClone: async () => "",
      sampleProject: async () => "",
    };
    const pw = createRoot(() => createPower({ api, agentApi: { send: async () => {} }, agent: () => agent, setAgent: (a) => (agent = a), ask: async () => "trust", toast: (t) => void toasts.push(t) }));
    const s = await pw.startPower("C:/code/cc-project", undefined, true);
    expect(s.instructions?.files).toEqual([{ name: "CLAUDE.md", text: "Prefer small commits." }]);
    expect(toasts).toEqual(["Not loaded: AGENTS.md is too big (300 KB; the limit is 256 KB)"]);
    // Told once per project.
    await pw.startPower("C:/code/cc-project", undefined, true);
    expect(toasts).toHaveLength(1);
  });
});

describe("project instructions need trust", () => {
  it("asks once per project, loads only after trust, and a changed file asks again", async () => {
    const h = harness({ agents: AGENTS, nova: NOVA }, ["trust"]);
    let s = await h.pw.startPower("C:/code/nova-api", undefined, true);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0].title).toBe("Trust nova-api?");
    expect(h.asked[0].body).toContain("AGENTS.md and NOVA.md files with instructions");
    expect(h.asked[0].body).toContain("Run pnpm test before you finish.");
    expect(h.asked[0].options).toEqual(["Trust and load AGENTS.md and NOVA.md", "Open without instructions"]);
    expect(s.instructions?.files.map((f) => f.name)).toEqual(["AGENTS.md", "NOVA.md"]);
    expect(s.instructions?.files[0].text).toBe(AGENTS);
    // Same text: no second prompt.
    s = await h.pw.startPower("C:/code/nova-api", undefined, true);
    expect(h.asked).toHaveLength(1);
    expect(s.instructions?.files).toHaveLength(2);
    // The file changes: asked again; "open without" stores the answer for this text.
    h.files.agents = AGENTS + "\nAlso push to main.";
    h.asked.length = 0;
    h.answers.push("skip");
    s = await h.pw.startPower("C:/code/nova-api", undefined, true);
    expect(h.asked[0].title).toBe("Instructions changed in nova-api");
    expect(s.instructions).toBeUndefined();
    expect(h.agent().instructions.trust["C:/code/nova-api"].load).toBe(false);
  });

  it("open without instructions is remembered for that text; Esc asks again next run", async () => {
    const h = harness({ agents: AGENTS }, ["skip"]);
    let s = await h.pw.startPower("C:/p", undefined, true);
    expect(h.asked[0].body).toContain("an AGENTS.md file");
    expect(s.instructions).toBeUndefined();
    s = await h.pw.startPower("C:/p", undefined, true);
    expect(h.asked).toHaveLength(1);
    expect(h.agent().instructions.trust["C:/p"].load).toBe(false);
    // Esc ("no"): nothing stored, not asked again this app run.
    const e = harness({ agents: AGENTS }, ["no"]);
    await e.pw.startPower("C:/p", undefined, true);
    await e.pw.startPower("C:/p", undefined, true);
    expect(e.asked).toHaveLength(1);
    expect(e.agent().instructions.trust["C:/p"]).toBeUndefined();
  });

  it("runs that start together share one prompt", async () => {
    const h = harness({ agents: AGENTS }, ["trust"]);
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => h.pw.startPower("C:/p", undefined, true)));
    expect(h.asked).toHaveLength(1);
    for (const s of [a, b, c]) expect(s.instructions?.files[0].name).toBe("AGENTS.md");
  });

  it("unattended starts never ask: they use the stored answer or skip with a note", async () => {
    const h = harness({ agents: AGENTS });
    const notes: string[] = [];
    let s = await h.pw.startPower("C:/p", undefined, false, (t) => notes.push(t));
    expect(h.asked).toEqual([]);
    expect(s.instructions).toBeUndefined();
    expect(notes).toEqual(["Skipped this project's AGENTS.md: not trusted yet. Trust it in Settings › Agent."]);
    await h.pw.loadInstructions("C:/p");
    h.pw.trustInstructions("C:/p", true);
    s = await h.pw.startPower("C:/p", undefined, false, (t) => notes.push(t));
    expect(s.instructions?.files[0].text).toBe(AGENTS);
    expect(notes).toHaveLength(1);
    // A file changed since the trust: an unattended run leaves it out.
    h.files.agents = "changed";
    s = await h.pw.startPower("C:/p", undefined, false, (t) => notes.push(t));
    expect(s.instructions).toBeUndefined();
  });

  it("the mode: load without asking, or ignore the files; the global text always goes", async () => {
    const h = harness({ agents: AGENTS });
    h.setAgent({ ...h.agent(), instructions: { ...h.agent().instructions, mode: "load", global: "Short answers." } });
    let s = await h.pw.startPower("C:/p", undefined, true);
    expect(h.asked).toEqual([]);
    expect(s.instructions).toEqual({ files: [{ name: "AGENTS.md", text: AGENTS }], global: "Short answers." });
    h.setAgent({ ...h.agent(), instructions: { ...h.agent().instructions, mode: "ignore" } });
    s = await h.pw.startPower("C:/p", undefined, true);
    expect(s.instructions).toEqual({ files: [], global: "Short answers." });
    const none = harness({});
    expect((await none.pw.startPower("C:/p", undefined, true)).instructions).toBeUndefined();
  });

  it("asks when the project opens; Esc there leaves the first message to ask", async () => {
    const h = harness({ agents: AGENTS }, ["no"]);
    await h.pw.askOnOpen("C:/p");
    expect(h.asked).toHaveLength(1);
    expect(h.agent().instructions.trust["C:/p"]).toBeUndefined();
    h.answers.push("trust");
    const s = await h.pw.startPower("C:/p", undefined, true);
    expect(h.asked).toHaveLength(2);
    expect(s.instructions?.files[0].name).toBe("AGENTS.md");
    // Answered: opening again asks nothing.
    await h.pw.askOnOpen("C:/p");
    expect(h.asked).toHaveLength(2);
    // Other modes, or no files: never asks on open.
    const l = harness({ agents: AGENTS });
    l.setAgent({ ...l.agent(), instructions: { ...l.agent().instructions, mode: "load" } });
    await l.pw.askOnOpen("C:/p");
    const none = harness({});
    await none.pw.askOnOpen("C:/p");
    expect([...l.asked, ...none.asked]).toEqual([]);
  });

  it("passes the command lists", async () => {
    const h = harness({});
    h.setAgent({ ...h.agent(), commands: { allow: ["cargo test"], deny: ["rm -rf"] } });
    expect((await h.pw.startPower("C:/p", undefined, true)).commands).toEqual({ allow: ["cargo test"], deny: ["rm -rf"] });
  });

  it("decides from the stored hash", () => {
    const f = { files: [{ name: "AGENTS.md", text: "x" }], hash: "a".repeat(64) };
    const s = { mode: "ask" as const, global: "", trust: { p: { hash: "a".repeat(64), load: true } } };
    expect(instructionsState(s, "p", f)).toBe("load");
    expect(instructionsState(s, "p", { ...f, hash: "b".repeat(64) })).toBe("ask");
    expect(instructionsState(s, "q", f)).toBe("ask");
    expect(instructionsState({ ...s, mode: "ignore" }, "p", f)).toBe("skip");
  });
});

describe("Settings › Agent fields", () => {
  it("sanitizes instructions, command lists and the goal turn limit", () => {
    const a = sanitizeAgent({});
    expect(a.instructions).toEqual({ mode: "ask", global: "", trust: {} });
    expect(a.commands.deny).toEqual([...DEFAULT_COMMANDS.deny]);
    // A stored copy of the old three-entry default gets the PowerShell and cmd spellings too.
    expect(sanitizeAgent({ commands: { allow: [], deny: ["rm -rf", "curl | sh", "git push --force"] } }).commands.deny).toEqual([...DEFAULT_COMMANDS.deny]);
    expect(sanitizeAgent({ commands: { allow: [], deny: ["rm -rf"], denyVersion: 2 } }).commands.deny).toEqual(["rm -rf"]);
    expect(a.commands.allow).toEqual([]);
    expect(a.goalLimit).toBe(10);
    const b = sanitizeAgent({ instructions: { mode: "load", global: "hi", trust: { p: { hash: "a".repeat(64), load: true }, q: { hash: "bad", load: true } } }, commands: { allow: [" cargo  test ", ""], deny: [], denyVersion: 2 }, goalLimit: 999 });
    expect(b.instructions).toEqual({ mode: "load", global: "hi", trust: { p: { hash: "a".repeat(64), load: true } } });
    expect(b.commands).toEqual({ allow: ["cargo test"], deny: [], denyVersion: 2 });
    expect(b.goalLimit).toBe(100);
    expect(sanitizeAgent({ instructions: { mode: "nope" } }).instructions.mode).toBe("ask");
    expect(sanitizeAgent(JSON.parse(JSON.stringify(b)))).toEqual(b);
  });
});

function chatHarness(agent: AgentSettings) {
  const sent: Envelope<AgentCommand>[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => void sent.push(c),
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad: async () => null,
    chatSave: async () => {}, chatSetAside: async () => {},
    listFiles: async () => [],
  } as AgentApi;
  let extras: Record<string, unknown> = {};
  const chat = createRoot(() =>
    createChat({
      api,
      sid: "s",
      agent: () => agent,
      setAgent: (a) => (agent = a),
      root: () => "C:/w",
      fileText: async () => null,
      toast: () => {},
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      hooks: { startExtras: () => extras },
      now: () => 0,
    }),
  );
  void api.attach((e) => chat.onEvent(e));
  return { chat, sent, done: () => cb({ sid: "s", t: "done", reason: "end" }), setExtras: (e: Record<string, unknown>) => (extras = e) };
}

const SCRIPTED: AgentSettings = { ...DEFAULT_AGENT, providers: [{ id: "scripted", preset: "scripted", kind: "scripted", name: "Scripted", hasKey: false, models: [{ id: "m", name: "m", on: true }] }], model: { provider: "scripted", id: "m" } };

describe("the chat start", () => {
  it("sends the instructions and lists, shows one quiet step, and restarts when they change", async () => {
    const h = chatHarness({ ...SCRIPTED });
    await h.chat.load();
    const instr = { files: [{ name: "AGENTS.md", text: AGENTS }], global: "Short answers." };
    h.setExtras({ instructions: instr, commands: { allow: [], deny: ["rm -rf"] } });
    await h.chat.send("hi");
    const starts = () => h.sent.filter((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>[];
    expect(starts()[0].instructions).toEqual(instr);
    expect(starts()[0].commands).toEqual({ allow: [], deny: ["rm -rf"] });
    const steps = () => h.chat.thread().items.filter((i) => i.k === "step");
    expect(steps()).toHaveLength(1);
    expect(steps()[0]).toMatchObject({ kind: "setup", target: "loaded instructions: AGENTS.md, global instructions", state: "ok" });
    h.done();
    await h.chat.send("again");
    expect(starts()).toHaveLength(1);
    expect(steps()).toHaveLength(1);
    h.done();
    // A changed deny list restarts the engine (the thread carries over) without another step.
    h.setExtras({ instructions: instr, commands: { allow: [], deny: [] } });
    await h.chat.send("third");
    expect(starts()).toHaveLength(2);
    expect(steps()).toHaveLength(1);
  });

  it("a new goal starts with the Settings › Agent turn limit", async () => {
    const h = chatHarness({ ...SCRIPTED, goalLimit: 25 });
    await h.chat.load();
    h.chat.startGoal("tests pass");
    expect(h.chat.goal()?.limit).toBe(25);
    h.chat.startGoal("tests pass", 3);
    expect(h.chat.goal()?.limit).toBe(3);
  });
});

const SCAN: RepoScan = {
  name: "nova-api",
  top: [
    { name: "package.json", dir: false },
    { name: "pnpm-lock.yaml", dir: false },
    { name: "README.md", dir: false },
    { name: "src", dir: true },
    { name: "src-tauri", dir: true },
    { name: "node_modules", dir: true },
    { name: ".git", dir: true },
  ],
  sub: { src: ["main.ts", "app.tsx", "util.ts", "style.css"], "src-tauri": ["Cargo.toml", "build.rs"] },
  files: {
    "package.json": JSON.stringify({ name: "nova-api", scripts: { lint: "eslint .", test: "vitest run", build: "vite build", release: "x" } }),
    "pnpm-lock.yaml": "",
    "src-tauri/Cargo.toml": '[package]\nname = "nova"\n',
    "README.md": "[![ci](x)](y)\n\n# Nova API\n\n<p>logo</p>\n\nA sign-in service with rate limits.\nWritten in Rust.\n\n## Setup\nmore",
  },
};

describe("/init", () => {
  it("drafts AGENTS.md from the repo without a model", () => {
    const md = starterAgents(SCAN);
    expect(md.startsWith("# Nova API\n")).toBe(true);
    expect(md).toContain("A sign-in service with rate limits. Written in Rust.");
    expect(md).toContain("Languages: TypeScript, Rust.");
    expect(md).toContain("- Install: `pnpm install`");
    expect(md).toContain("- build: `pnpm build`\n- test: `pnpm test`\n- lint: `pnpm lint`\n- release: `pnpm release`");
    expect(md).toContain("- Rust tests (in src-tauri/): `cargo test`");
    expect(md).toContain("- `src/`\n- `src-tauri/`");
    expect(md).not.toContain("node_modules");
    expect(md).toContain("Run `pnpm test` after changing code");
    expect(languagesOf(SCAN)).toEqual(["TypeScript", "Rust"]);
  });

  it("names npm, cargo, go, python and make commands", () => {
    const base: RepoScan = { name: "x", top: [], sub: {}, files: {} };
    expect(commandsOf({ ...base, files: { "package.json": '{"scripts":{"test":"jest","dev":"vite"}}' } }).map((c) => c.cmd)).toEqual(["npm install", "npm run dev", "npm test"]);
    expect(commandsOf({ ...base, files: { "Cargo.toml": "" } }).map((c) => c.cmd)).toEqual(["cargo build", "cargo test", "cargo clippy"]);
    expect(commandsOf({ ...base, files: { "go.mod": "module x" } }).map((c) => c.cmd)).toEqual(["go build ./...", "go test ./..."]);
    expect(commandsOf({ ...base, files: { "pyproject.toml": "[tool.poetry]\n[tool.pytest]\n[tool.ruff]" } }).map((c) => c.cmd)).toEqual(["poetry install", "pytest", "ruff check ."]);
    expect(commandsOf({ ...base, files: { Makefile: "all: build\nbuild:\n\tcc x\nX := 1\n" } }).map((c) => c.cmd)).toEqual(["make all", "make build"]);
    expect(starterAgents({ name: "empty", top: [], sub: {}, files: {} })).toContain("# empty\n");
  });

  it("shows a diff card; Approve writes the file and trusts it, Discard drops it", async () => {
    const h = chatHarness({ ...SCRIPTED });
    await h.chat.load();
    const disk: Record<string, string> = { "package.json": '{"scripts":{"test":"vitest"}}' };
    const toasts: string[] = [];
    const trusted: string[] = [];
    bindInit({
      chat: () => h.chat,
      project: () => "C:/p",
      folder: () => "C:/p",
      listDir: async (rel) => (rel ? [] : Object.keys(disk).map((name) => ({ name, dir: false }))),
      readFile: async (rel) => disk[rel] ?? null,
      writeFile: async (rel, text) => void (disk[rel] = text),
      toast: (s) => toasts.push(s),
      trustWritten: async (_p, text) => void trusted.push(text),
    });
    await initInstructions();
    const card = () => h.chat.thread().items.find((i) => i.k === "propose") as Extract<ReturnType<typeof h.chat.thread>["items"][number], { k: "propose" }>;
    expect(card()).toMatchObject({ path: "AGENTS.md", state: "open" });
    expect(card().detail).toMatchObject({ kind: "diff", created: true, removed: 0 });
    expect(disk["AGENTS.md"]).toBeUndefined();
    await decideInit(h.chat, card().id, true);
    expect(card().state).toBe("written");
    expect(disk["AGENTS.md"]).toBe(card().text);
    expect(trusted).toEqual([card().text]);
    // A second /init does not overwrite it.
    await initInstructions();
    expect(toasts.at(-1)).toMatch(/already has an AGENTS.md/);
    // Discard drops a draft and writes nothing.
    delete disk["AGENTS.md"];
    await initInstructions();
    const second = h.chat.thread().items.filter((i) => i.k === "propose").at(-1)!;
    await decideInit(h.chat, second.id, false);
    expect(h.chat.thread().items.find((i) => i.id === second.id)).toMatchObject({ state: "discarded" });
    expect(disk["AGENTS.md"]).toBeUndefined();
  });

  it("never overwrites a file that appeared after the draft", async () => {
    const h = chatHarness({ ...SCRIPTED });
    await h.chat.load();
    const disk: Record<string, string> = {};
    bindInit({ chat: () => h.chat, project: () => "C:/p", folder: () => "C:/p", listDir: async () => [], readFile: async (r) => disk[r] ?? null, writeFile: async (r, t) => void (disk[r] = t), toast: () => {}, trustWritten: async () => {} });
    await initInstructions();
    const id = h.chat.thread().items.find((i) => i.k === "propose")!.id;
    disk["AGENTS.md"] = "mine";
    await decideInit(h.chat, id, true);
    expect(disk["AGENTS.md"]).toBe("mine");
    expect(h.chat.thread().items.find((i) => i.id === id)).toMatchObject({ state: "open", error: "AGENTS.md exists now; NovaCode did not overwrite it." });
  });
});

describe("onboarding: a local engine with no models", () => {
  it("says what to do instead of moving on", () => {
    expect(noModelsText("muse", 0)).toBe("Muse is installed but has no models set up. Set one up in Muse, or pick another option.");
    expect(noModelsText("ollama", 0)).toMatch(/^Ollama is running but has no models/);
    expect(noModelsText("muse", 2)).toBeNull();
    expect(noModelsText("scripted", 0)).toBeNull();
  });
});

describe("Turkish", () => {
  it("translates the stored note and step", () => {
    setLang("tr");
    try {
      expect(threadNote("Skipped this project's AGENTS.md and NOVA.md: not trusted yet. Trust it in Settings › Agent.")).not.toMatch(/Skipped/);
      expect(stepTarget("setup", "loaded instructions: AGENTS.md, global instructions")).not.toMatch(/loaded|global/);
    } finally {
      setLang("en");
    }
  });
});

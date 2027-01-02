// Sidecar pieces: memory store and redaction, environments (with fake
// exec for containers and SSH), project approvals, and /remember.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { envVars, exportScript, makeEnvironment, q, realExec, sshFs, type Exec } from "./env.ts";
import { findSecret, fnv64, format, fromRemember, memoryFor, MemoryStore, parse, projectKey, slugName } from "./memory.ts";
import { NativeEngine, type ChatModel, type Chunk } from "./native.ts";
import { Policy } from "./policy.ts";
import type { AgentEvent, EnvSpec } from "./protocol.ts";
import { Session } from "./session.ts";
import { grepTool } from "./tools.ts";

let dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "nova-sess-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("memory redaction", () => {
  it.each([
    ["my key is sk-ant-api03-AbCdEf0123456789xyz", "an API key"],
    ["token ghp_abcdefghijklmnopqrstuvwxyz0123", "a GitHub token"],
    ["AKIAIOSFODNN7EXAMPLE", "an AWS access key"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----", "a private key"],
    ["password = hunter2hunter2", "a password or token"],
    ["the api_key: abcdef123456", "a password or token"],
    ["postgres://admin:s3cretpw@db/nova", "a URL with a password"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "a JSON web token"],
    ["Xk9mQ2vL8pR4tY7wZ1aB3cD5eF6gH0jK2lM", "a long token"],
  ])("rejects %s", (text, what) => {
    expect(findSecret(text)).toBe(what);
  });
  it.each(["The user prefers pnpm over npm", "Run cargo test before committing", "The login route lives in src/login.rs", "set RUST_LOG=info for debugging", "use-the-kebab-case-names-for-branches-always-please"])("keeps %s", (text) => {
    expect(findSecret(text)).toBeNull();
  });
});

describe("memory store", () => {
  it("saves, updates, lists and indexes memories in global and project folders", async () => {
    const data = tmp();
    const s = new MemoryStore(data, "C:\\work\\nova-api");
    const a = await s.save("project", { name: "Prefers pnpm", description: "use pnpm, not npm", type: "feedback", body: "The user asked to use pnpm.\nWhy: their CI uses it." });
    expect(a).toEqual({ file: "prefers-pnpm.md", updated: false, scope: "project" });
    const b = await s.save("project", { name: "Prefers pnpm", description: "use pnpm (updated)", type: "feedback", body: "Still pnpm." });
    expect(b.updated).toBe(true);
    await s.save("global", { name: "Writes in British English", description: "spelling", type: "user", body: "colour, not color" });
    const all = await s.list();
    expect(all.map((m) => [m.scope, m.name, m.type])).toEqual([
      ["project", "Prefers pnpm", "feedback"],
      ["global", "Writes in British English", "user"],
    ]);
    expect(all[0].description).toBe("use pnpm (updated)");
    // Stored where the Rust core looks: <data>/memory/projects/<fnv of the project key>.
    const projDir = path.join(data, "memory", "projects", fnv64(projectKey("C:\\work\\nova-api", "win32")));
    if (process.platform === "win32") expect(readdirSync(projDir)).toEqual(["prefers-pnpm.md"]);
    const idx = await s.index();
    expect(idx).toContain("- Prefers pnpm (feedback, project): use pnpm (updated)");
    expect(idx).toContain("colour, not color");
  });
  it("keeps two memories whose names make the same file name, and still updates each by its name", async () => {
    const s = new MemoryStore(tmp(), null);
    const save = (name: string, body: string) => s.save("global", { name, description: "d", type: "user", body });
    expect((await save("Ağ", "one")).file).toBe("a.md");
    expect(await save("Aş", "two")).toMatchObject({ file: "a-2.md", updated: false });
    expect(await save("aş!", "two, again")).toMatchObject({ file: "a-2.md", updated: true });
    expect(await save("Ağ", "one, again")).toMatchObject({ file: "a.md", updated: true });
    expect((await s.list()).map((m) => m.body)).toEqual(["two, again", "one, again"]);
    expect((await save("памятка", "x")).file).toBe("memory.md");
    expect((await save("заметка", "y")).file).toBe("memory-2.md");
  });
  it("refuses secrets and malformed entries", async () => {
    const s = new MemoryStore(tmp(), null);
    await expect(s.save("global", { name: "deploy", description: "x", type: "reference", body: "token: ghp_abcdefghijklmnopqrstuvwxyz0123" })).rejects.toThrow(/secret/);
    await expect(s.save("global", { name: "", description: "x", type: "user", body: "y" })).rejects.toThrow(/name/);
    await expect(s.save("global", { name: "a", description: "x", type: "diary", body: "y" })).rejects.toThrow(/type/);
    await expect(s.save("project", { name: "a", description: "x", type: "user", body: "y" })).rejects.toThrow(/project/);
    expect(await s.list()).toEqual([]);
  });
  it("formats and parses frontmatter", () => {
    const t = format({ name: "Uses tabs", description: "indent with tabs", type: "feedback", body: "Tabs in Go files." });
    expect(t).toBe("---\nname: Uses tabs\ndescription: indent with tabs\ntype: feedback\n---\n\nTabs in Go files.\n");
    expect(parse("uses-tabs.md", t, "global")).toMatchObject({ name: "Uses tabs", type: "feedback", body: "Tabs in Go files." });
    expect(parse("x.md", "no frontmatter", "global")).toBeNull();
    expect(slugName("  Prefers PNPM!! ")).toBe("prefers-pnpm");
    expect(fnv64("a")).toBe("af63dc4c8601ec8c"); // same as the Rust core
    expect(fromRemember("remember we deploy on Fridays only").type).toBe("user");
  });
  it("switches: off, read-only, read and write", () => {
    expect(memoryFor({ memory: null })).toBeUndefined();
    expect(memoryFor({ memory: { project: "/p", read: false, write: false } })).toBeUndefined();
    expect(memoryFor({ memory: { project: "/p", read: true, write: false } }, tmp())).toMatchObject({ read: true, write: false });
  });
});

const fakeExec = (handler: (args: string[], input?: string) => { code: number; out?: string; err?: string }) => {
  const calls: { exe: string; args: string[]; input?: string }[] = [];
  const exec: Exec = async (exe, args, o) => {
    calls.push({ exe, args, input: o.input });
    const r = handler(args, o.input);
    return { code: r.code, out: r.out ?? "", err: r.err ?? "" };
  };
  return { exec, calls };
};

const spec = (p: Partial<EnvSpec>): EnvSpec => ({ id: "e", name: "e", type: "worktree", vars: {}, secrets: [], firstRun: true, ...p });

describe("environments", () => {
  it("merges plain variables and keychain secrets, quoting for remote shells", () => {
    const v = envVars(spec({ vars: { RUST_LOG: "info", "bad-name": "x" }, secretValues: { API_TOKEN: "t'k" } }));
    expect(v).toEqual({ RUST_LOG: "info", API_TOKEN: "t'k" });
    expect(exportScript(v)).toBe("export RUST_LOG='info'\nexport API_TOKEN='t'\\''k'");
    expect(q("a b")).toBe("'a b'");
  });

  it("SSH: files and commands go over ssh with BatchMode; secrets travel on stdin, not argv", async () => {
    const files: Record<string, string> = { "/srv/nova/src/a.rs": "fn a() {}\n" };
    const { exec, calls } = fakeExec((args, input) => {
      const cmd = args[args.length - 1];
      let m = /; cat -- '(.+)'$/.exec(cmd);
      if (m) return files[m[1]] !== undefined ? { code: 0, out: files[m[1]] } : { code: 1, err: "cat: No such file or directory" };
      m = /^mkdir -p '.+' && cat > '(.+)'$/.exec(cmd);
      if (m) {
        files[m[1]] = input ?? "";
        return { code: 0 };
      }
      if (cmd.startsWith("cd '/srv/nova' && (git ls-files")) return { code: 0, out: "src/a.rs\nCargo.toml\n" };
      if (cmd.includes("echo ok")) return { code: 0, out: "ok\n" };
      return { code: 0 };
    });
    const fs = sshFs("devbox", "/srv/nova", exec);
    expect(await fs.read("src/a.rs")).toBe("fn a() {}\n");
    expect(await fs.tryRead("nope.rs")).toBeNull();
    await fs.write("src/b.rs", "fn b() {}\n");
    expect(files["/srv/nova/src/b.rs"]).toBe("fn b() {}\n");
    expect(await fs.list()).toEqual(["src/a.rs", "Cargo.toml"]);
    for (const c of calls) expect(c.args.slice(0, 5)).toEqual(["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "devbox"]);

    const env = makeEnvironment("/srv/nova", spec({ type: "ssh", ssh: { host: "devbox", folder: "/srv/nova" }, secretValues: { API_TOKEN: "sentinel-token" } }), {}, exec);
    const how = env.spec!("cargo test");
    expect(how.exe).toBe("ssh");
    expect(how.args.join(" ")).not.toContain("sentinel-token");
    expect(how.input).toContain("export API_TOKEN='sentinel-token'");
    expect(how.args.at(-1)).toBe("cd '/srv/nova' && { set -a; . /dev/stdin; set +a; } && cargo test");
    expect(() => makeEnvironment("/x", spec({ type: "ssh", ssh: { host: "evil; rm -rf /", folder: "/x" } }), {}, exec)).toThrow(/host/);
  });

  it("SSH output keeps letters whole, wherever the chunks end", async () => {
    const code = `const b = Buffer.from("ğ".repeat(9) + "\\n"); for (let i = 0; i < b.length; i++) await new Promise((r) => process.stdout.write(b.subarray(i, i + 1), () => setTimeout(r, 3)));`;
    expect((await realExec(process.execPath, ["--input-type=module", "-e", code], {})).out).toBe("ğ".repeat(9) + "\n");
  });

  it.skipIf(spawnSync("sh", ["-c", "exit 0"]).status !== 0)("SSH: a search reads all files over a few connections, through a real shell", async () => {
    const root = tmp();
    for (let i = 0; i < 230; i++) writeFileSync(path.join(root, `f${i}.txt`), i % 100 === 7 ? `first\nthe ğüş needle ${i}\n` : "hay\n");
    writeFileSync(path.join(root, "a b'c.txt"), "a needle without a last line break");
    writeFileSync(path.join(root, "big.txt"), "needle\n".repeat(400_000));
    writeFileSync(path.join(root, "bin.dat"), "needle\0");
    let calls = 0;
    const exec: Exec = (_exe, args, o) => (calls++, realExec("sh", ["-c", args.at(-1)!], o));
    const fs = sshFs("devbox", root.replaceAll("\\", "/"), exec);
    const r = await grepTool(root, { pattern: "needle" }, fs);
    expect(r.content.split("\n").sort()).toEqual(["a b'c.txt:1: a needle without a last line break", "f107.txt:2: the ğüş needle 107", "f207.txt:2: the ğüş needle 207", "f7.txt:2: the ğüş needle 7"]);
    expect(calls).toBeLessThan(6);
    await expect(fs.read("big.txt")).rejects.toThrow("larger than 2 MB");
    await expect(fs.read("gone.txt")).rejects.toThrow("file not found");
    await expect(grepTool(root, { pattern: "x" }, { ...fs, list: async () => ["a"], readMany: sshFs("devbox", "/no/such/folder", exec).readMany })).rejects.toThrow("could not read over SSH");
  }, 60_000);

  it("SSH setup shows the connect step in the trace", async () => {
    const { exec } = fakeExec(() => ({ code: 0, out: "ok\n" }));
    const events: AgentEvent[] = [];
    await makeEnvironment("/srv/nova", spec({ type: "ssh", ssh: { host: "devbox", folder: "/srv/nova" } }), {}, exec).prepare((e) => events.push(e), new AbortController().signal);
    expect(events).toContainEqual({ t: "status", kind: "setup", target: "devbox over SSH" });
    expect(events.find((e) => e.t === "step_end")).toMatchObject({ ok: true });
  });

  it("dev container: runs commands through the devcontainer CLI, explains when it is missing", async () => {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const env = makeEnvironment("C:/w/nova", spec({ type: "container", container: ".devcontainer/devcontainer.json", vars: { RUST_LOG: "info" } }), {}, exec, (n) => (n === "devcontainer" ? "C:/bin/devcontainer.cmd" : null));
    expect(env.spec!("cargo test")).toEqual({ exe: "C:/bin/devcontainer.cmd", args: ["exec", "--workspace-folder", "C:/w/nova", "--remote-env", "RUST_LOG=info", "sh", "-lc", "cargo test"] });
    await env.prepare(() => {}, new AbortController().signal);
    expect(calls[0].args.slice(0, 3)).toEqual(["up", "--workspace-folder", "C:/w/nova"]);

    const none = makeEnvironment("C:/w/nova", spec({ type: "container" }), {}, exec, () => null);
    const events: AgentEvent[] = [];
    await expect(none.prepare((e) => events.push(e), new AbortController().signal)).rejects.toThrow(/devcontainer CLI/);
    expect(events.find((e) => e.t === "step_end")).toMatchObject({ ok: false, meta: "failed" });
    const dockerOnly = makeEnvironment("C:/w/nova", spec({ type: "container" }), {}, exec, (n) => (n === "docker" ? "docker" : null));
    await expect(dockerOnly.prepare(() => {}, new AbortController().signal)).rejects.toThrow(/Docker is installed, but the devcontainer CLI is not/);
  });

  it("worktree: the setup script runs once, locally, with the variables; the trace shows it", async () => {
    const root = tmp();
    const events: AgentEvent[] = [];
    const setup = process.platform === "win32" ? "Set-Content -Path out.txt -Value $env:NOVA_TEST_VAR -Encoding ascii" : "echo $NOVA_TEST_VAR > out.txt";
    const env = makeEnvironment(root, spec({ setup, vars: { NOVA_TEST_VAR: "hello-env" } }), process.env);
    await env.prepare((e) => events.push(e), new AbortController().signal);
    expect(readFileSync(path.join(root, "out.txt"), "utf8")).toContain("hello-env");
    const kinds = events.filter((e) => e.t === "status").map((e) => (e as { kind: string }).kind);
    expect(new Set(kinds)).toEqual(new Set(["setup"]));
    expect(events.filter((e) => e.t === "step").map((e) => (e as { target: string }).target)).toEqual([setup, "1 variable loaded"]);
  }, 30_000);
});

describe("project approvals", () => {
  it("always in this project allows across sessions and reports what to store", () => {
    const p = new Policy("ask");
    expect(p.remember("project", "command", "cargo test")).toBe(true);
    expect(p.remember("always", "command", "ls")).toBe(false);
    // A new session in the same project starts with the stored list.
    const next = new Policy("ask", { edits: false, commands: ["cargo  test"] });
    expect(next.needsApproval("command", "cargo test")).toBe(false);
    expect(next.needsApproval("command", "ls")).toBe(true);
    next.reset();
    expect(next.needsApproval("command", "cargo test")).toBe(false);
    expect(new Policy("ask", { edits: true, commands: [] }).needsApproval("edit")).toBe(false);
  });
});

describe("native loop with memory", () => {
  it("loads the index, gives the tool only when writing is on, and emits a memory event", async () => {
    const data = tmp();
    const store = new MemoryStore(data, "/proj");
    await store.save("project", { name: "Uses pnpm", description: "pnpm only", type: "feedback", body: "pnpm" });
    const seen: { system: string; tools: string[] }[] = [];
    let n = 0;
    const model: ChatModel = {
      async *stream(r): AsyncIterable<Chunk> {
        seen.push({ system: r.messages[0].content, tools: r.tools.map((t) => t.name) });
        if (n++ === 0 && r.tools.some((t) => t.name === "memory_save"))
          yield { type: "tool_call", call: { id: "m1", name: "memory_save", args: { scope: "project", type: "user", name: "Ships Fridays", description: "deploy day", body: "Deploys happen on Fridays." } } };
        else yield { type: "text", delta: "ok" };
      },
    };
    const events: AgentEvent[] = [];
    const e = new NativeEngine(model, { model: "m", window: 100000, effort: "high", approvals: "ask", root: data, compactAt: 0.85, env: {}, memory: { store, read: true, write: true } }, (x) => events.push(x));
    await e.send("remember we ship on Fridays", []);
    expect(seen[0].system).toContain("Uses pnpm (feedback, project)");
    expect(seen[0].tools).toContain("memory_save");
    expect(events).toContainEqual({ t: "memory", name: "Ships Fridays", scope: "project", updated: false });

    const ro = new NativeEngine(model, { model: "m", window: 100000, effort: "high", approvals: "ask", root: data, compactAt: 0.85, env: {}, memory: { store, read: true, write: false } }, () => {});
    await ro.send("hi", []);
    expect(seen.at(-1)!.tools).not.toContain("memory_save");
    expect(seen.at(-1)!.system).toContain("read-only");
  });

  it("/remember saves without a model turn, and is refused when memory is off", async () => {
    const out: AgentEvent[] = [];
    const s = new Session("s", (_sid, e) => out.push(e));
    process.env.NOVA_DATA_DIR = path.join(tmp(), "agent");
    await s.handle({ c: "start", provider: { id: "scripted", kind: "scripted" }, model: "scripted-demo", window: 200000, effort: "high", approvals: "ask", root: tmp(), compactAt: 0.85, memory: { project: "/p", read: true, write: true } });
    await s.handle({ c: "remember", text: "we deploy on Fridays only" });
    expect(out).toContainEqual({ t: "memory", name: "we deploy on Fridays only", scope: "project", updated: false });
    await s.handle({ c: "start", provider: { id: "scripted", kind: "scripted" }, model: "scripted-demo", window: 200000, effort: "high", approvals: "ask", root: tmp(), compactAt: 0.85, memory: null });
    await s.handle({ c: "remember", text: "x" });
    expect(out.at(-1)).toMatchObject({ t: "error" });
    await s.handle({ c: "remember", text: "x" });
    delete process.env.NOVA_DATA_DIR;
  });

  it("remote environments are refused for the SDK and Muse paths with a clear message", async () => {
    const out: AgentEvent[] = [];
    const s = new Session("s", (_sid, e) => out.push(e));
    await s.handle({ c: "start", provider: { id: "anthropic", kind: "anthropic", key: "k" }, model: "m", window: 1, effort: "high", approvals: "ask", root: tmp(), compactAt: 0.85, env: spec({ type: "ssh", ssh: { host: "devbox", folder: "/x" } }) });
    expect(out.at(-1)).toMatchObject({ t: "error", message: expect.stringContaining("own agent loop") });
  });
});

describe("resumed native history", () => {
  it("gets a fresh system message, so old memory never leaks past the switches", async () => {
    const seen: string[] = [];
    const model: ChatModel = {
      async *stream(r) {
        seen.push(r.messages[0].content);
        yield { type: "text", delta: "ok" };
      },
    };
    const old = [
      { role: "system" as const, content: "You are NovaCode...\n\n## Memory\n- Secret plan (project, project): do not show" },
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "hello" },
    ];
    const e = new NativeEngine(model, { model: "m", window: 100000, effort: "high", approvals: "ask", root: tmp(), compactAt: 0.85, env: {}, history: old }, () => {});
    await e.send("again", []);
    expect(seen[0]).not.toContain("Secret plan");
    expect(seen[0]).not.toContain("## Memory");
    expect(e.messages[1]).toEqual({ role: "user", content: "hi" });
  });
});

describe("memory list titles", () => {
  it("keep a short name and cut a long one to six words", async () => {
    const { shortTitle } = await import("./memfmt.ts");
    expect(shortTitle("deploy days")).toBe("deploy days");
    expect(shortTitle("the team prefers small pull requests with one change each")).toBe("the team prefers small pull requests…");
    expect(shortTitle("", "we deploy on Fridays only")).toBe("we deploy on Fridays only");
    expect(fromRemember("the team prefers small pull requests with one change each").name).toBe("the team prefers small pull requests");
  });
});

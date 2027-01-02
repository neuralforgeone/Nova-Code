// NovaCode's tools as the MCP server Muse starts: run as a real process, as Muse runs it.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commandEnv } from "./env.ts";
import { McpClient } from "./mcp.ts";
import { answerCall, novaServer } from "./novatools.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  dirs = [];
});

function project() {
  const top = mkdtempSync(path.join(tmpdir(), "nova-tools-"));
  dirs.push(top);
  const root = path.join(top, "p");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src", "limiter.ts"), "/** Counts requests per address. */\nexport function allow(ip: string) {\n  return ip.length > 0;\n}\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  return { root, data: path.join(top, "data", "agent") };
}

describe("NovaCode's tools for Muse", () => {
  it("offers what the session allows, and nothing when there is nothing", () => {
    const argv = ["node", "/app/sidecar/main.mjs"];
    expect(novaServer({ root: "/p" }, argv)).toBeNull();
    expect(novaServer({ root: "/p", memory: { project: "/p", read: true, write: false } }, argv)).toBeNull();
    const s = novaServer({ root: "/p", map: { project: "/p" }, memory: { project: "/p", read: true, write: true } }, argv)!;
    expect(s).toMatchObject({ transport: "stdio", command: process.execPath, mode: "optional" });
    expect((s.args as string[]).slice(-2)).toEqual(["/app/sidecar/main.mjs", "tools"]);
  });

  it("answers about the project and saves a memory, as a program of its own", async () => {
    const { root, data } = project();
    process.env.NOVA_DATA_DIR = data;
    const s = novaServer({ root, map: { project: root }, memory: { project: root, read: true, write: true } }, ["node", path.join(import.meta.dirname, "main.ts")])!;
    delete process.env.NOVA_DATA_DIR;
    const c = new McpClient({ id: "nova", name: "nova", type: "stdio", command: s.command as string, args: s.args as string[], env: s.env as Record<string, string>, secrets: [], tools: {} });
    await c.connect(commandEnv(), root, 20_000);
    expect((await c.listTools()).map((t) => t.name)).toEqual(["project_map", "memory_save"]);
    expect((await c.callTool("project_map", { about: "src/limiter.ts" })).text).toContain("Counts requests per address");
    const save = (body: string) => c.callTool("memory_save", { scope: "project", type: "project", name: "Limits", description: "d", body, files: [path.join(root, "src", "limiter.ts")] });
    expect((await save("60 per minute")).text).toBe('Saved memory "Limits" (project).');
    expect((await save("100 per minute")).text).toBe('Updated memory "Limits" (project).');
    expect((await c.callTool("project_map", { about: "src/limiter.ts" })).text).toContain("100 per minute");
    expect((await c.callTool("rm", {})).text).toMatch(/no tool named rm/);
    c.close();
  }, 40_000);

  it("keeps to read-only memory", async () => {
    const o = { root: "/p", memory: { project: "/p", read: true, write: false } };
    expect(await answerCall(o, { id: 1, method: "tools/list" })).toMatchObject({ result: { tools: [] } });
    expect(await answerCall(o, { id: 2, method: "tools/call", params: { name: "memory_save", arguments: {} } })).toMatchObject({ result: { isError: true } });
    expect(await answerCall(o, { method: "notifications/initialized" })).toBeUndefined();
    expect(await answerCall(o, { id: 3, method: "x" })).toMatchObject({ error: { code: -32601 } });
  });
});

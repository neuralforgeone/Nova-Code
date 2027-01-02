// MCP servers as other tools configure them: .cmd launchers on Windows with
// awkward arguments, ${VAR} references, and HTTP servers that want sign-in or
// speak only the older SSE transport.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commandEnv } from "./env.ts";
import { McpClient, McpHub, expandVars, fullName, httpProblem, probe, spawnLine } from "./mcp.ts";
import type { McpServerSpec } from "./protocol.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  dirs = [];
});
const tmp = (p: string) => {
  const d = mkdtempSync(path.join(tmpdir(), p));
  dirs.push(d);
  return d;
};

/** A stdio MCP server whose one tool describes the arguments and one variable it got. */
const FAKE = `
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    const result = m.method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
      : { tools: [{ name: "argv", description: JSON.stringify({ argv: process.argv.slice(2), token: process.env.FAKE_TOKEN ?? null }), inputSchema: { type: "object" } }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  }
});
`;

const spec = (o: Partial<McpServerSpec>): McpServerSpec => ({ id: "t", name: "t", type: "stdio", env: {}, secrets: [], tools: {}, ...o });
const seen = (r: Awaited<ReturnType<typeof probe>>) => JSON.parse(r.tools[0]?.description ?? "null") as { argv: string[]; token: string | null } | null;

describe("variables in a server's config", () => {
  it("fills ${VAR}, ${env:VAR} and defaults, and leaves unknown names alone", () => {
    const look = { HOME_DIR: "C:\\Users\\a b", TOKEN: "t0k" };
    expect(expandVars("${HOME_DIR}/x", look)).toBe("C:\\Users\\a b/x");
    expect(expandVars("Bearer ${env:TOKEN}", look)).toBe("Bearer t0k");
    expect(expandVars("${MISSING:-fallback}", look)).toBe("fallback");
    expect(expandVars("${MISSING}", look)).toBe("${MISSING}");
    expect(expandVars("$TOKEN stays", look)).toBe("$TOKEN stays");
  });

  it("reach the server's arguments and environment", async () => {
    const d = tmp("nova-mcpvar-");
    writeFileSync(path.join(d, "fake.cjs"), FAKE);
    const r = await probe(spec({ command: "node", args: ["${SRV_DIR}/fake.cjs", "--root=${SRV_DIR}"], env: { FAKE_TOKEN: "${MY_TOKEN:-none}" } }), { ...process.env, SRV_DIR: d, MY_TOKEN: "abc" }, d);
    expect(r.ok, r.error).toBe(true);
    expect(seen(r)).toEqual({ argv: [`--root=${d}`], token: "abc" });
  });
});

/** A stdio server that exits on tools/call until the file CRASH_MARKER exists. */
const CRASH = `
const fs = require("node:fs");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === "tools/call") {
      if (!fs.existsSync(process.env.CRASH_MARKER)) process.exit(3);
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "back" }] } }) + "\\n");
      continue;
    }
    const result = m.method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "crash", version: "1" } }
      : { tools: [{ name: "echo", description: "", inputSchema: { type: "object" } }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  }
});
`;

describe("a stdio server that crashes", () => {
  it("fails the next call at once while it is down", async () => {
    const d = tmp("nova-mcpdown-");
    writeFileSync(path.join(d, "crash.cjs"), CRASH);
    const c = new McpClient(spec({ command: "node", args: [path.join(d, "crash.cjs")], env: { CRASH_MARKER: path.join(d, "up") } }));
    await c.connect(process.env, d);
    await expect(c.callTool("echo", {})).rejects.toThrow(/exited with code 3/);
    const t0 = Date.now();
    await expect(c.callTool("echo", {}, undefined, 3_000)).rejects.toThrow(/exited/);
    expect(Date.now() - t0).toBeLessThan(5_000);
    c.close();
  });

  it("is started again by the next call once it works", async () => {
    const d = tmp("nova-mcpback-");
    writeFileSync(path.join(d, "crash.cjs"), CRASH);
    const up = path.join(d, "up");
    const c = new McpClient(spec({ command: "node", args: [path.join(d, "crash.cjs")], env: { CRASH_MARKER: up } }));
    await c.connect(process.env, d);
    await expect(c.callTool("echo", {})).rejects.toThrow(/exited/);
    writeFileSync(up, "");
    expect(existsSync(up)).toBe(true);
    await expect(c.callTool("echo", {}, undefined, 3_000)).resolves.toMatchObject({ text: "back" });
    c.close();
  });
});

describe("a stdio server that exits during the handshake", () => {
  const NOISY = `
for (let i = 1; i <= 12; i++) process.stderr.write("stderr-" + String(i).padStart(2, "0") + (i === 12 ? " token " + process.env.TOK + "\\n" : "\\n"));
process.stderr.write("", () => process.exit(1));
`;

  it("says why in its error: the last 10 stderr lines, secrets removed", async () => {
    const d = tmp("nova-mcpstderr-");
    writeFileSync(path.join(d, "noisy.cjs"), NOISY);
    const s = spec({ command: "node", args: [path.join(d, "noisy.cjs")], env: {}, secretValues: { TOK: "s3cr3t-value" } });
    const r = await probe(s, process.env, d);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/exited with code 1/);
    expect(r.error).toContain("stderr-03");
    expect(r.error).toContain("stderr-12");
    expect(r.error).not.toContain("stderr-02");
    expect(r.error).not.toContain("s3cr3t-value");
    expect(r.error).toContain("[secret]");
    await expect(new McpClient(s).connect(process.env, d)).rejects.toThrow(/stderr-12/);
  });
});

describe("a server that failed to connect", () => {
  it("connects again once it is up, and its tools come back", async () => {
    const d = tmp("nova-mcphub-");
    const up = path.join(d, "up");
    writeFileSync(path.join(d, "fake.cjs"), `if (!require("node:fs").existsSync(process.env.UP)) process.stderr.write("not ready yet\\n", () => process.exit(2));\n${FAKE}`);
    const s = spec({ id: "fake", name: "fake", command: "node", args: [path.join(d, "fake.cjs")], env: { UP: up } });
    const hub = new McpHub();
    const reports: string[] = [];
    await hub.connect([s], process.env, d, (_, r) => reports.push(r.ok ? "ok" : r.text));
    expect(reports[0]).toMatch(/not ready yet/);
    expect(hub.tools.size).toBe(0);
    writeFileSync(up, "");
    await expect(hub.reconnect(s, process.env, d)).resolves.toEqual({ ok: true, text: "1 tool" });
    expect([...hub.tools.keys()]).toEqual([fullName("fake", "argv")]);
    hub.close();
  });
});

describe("HTTP servers that keep their event stream open", () => {
  it("answer a call as soon as its message arrives", async () => {
    const open: http.ServerResponse[] = [];
    const srv = http.createServer((req, res) => {
      if (req.method !== "POST") return res.writeHead(405).end();
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const m = JSON.parse(body);
        if (m.id === undefined) return res.writeHead(202).end();
        if (m.method === "tools/call") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "hi" }] } })}\n\n`);
          open.push(res);
          return;
        }
        const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "s", version: "1" } } : { tools: [{ name: "echo", description: "", inputSchema: { type: "object" } }] };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const c = new McpClient(spec({ type: "http", url: `http://127.0.0.1:${port}/mcp` }));
    await c.connect(process.env, tmpdir());
    const t0 = Date.now();
    const r = await c.callTool("echo", { text: "x" }, undefined, 3_000);
    expect(r.text).toBe("hi");
    expect(Date.now() - t0).toBeLessThan(2_000);
    c.close();
    for (const res of open) res.end();
    srv.closeAllConnections();
    srv.close();
  });
});

describe.runIf(process.platform === "win32")("cmd launchers on Windows", () => {
  const ARGS = ["C:\\Users\\John Doe\\proj", "--query=a&b", 'say "hi"', "100%", "x|y"];

  function launcher() {
    const d = tmp("nova-mcpcmd-");
    const spaced = path.join(d, "dir with space");
    const bin = path.join(d, "bin");
    mkdirSync(spaced);
    mkdirSync(bin);
    writeFileSync(path.join(d, "fake.cjs"), FAKE);
    const cmd = `@echo off\r\nnode "${path.join(d, "fake.cjs")}" %*\r\n`;
    writeFileSync(path.join(spaced, "fake server.cmd"), cmd);
    writeFileSync(path.join(bin, "fakesrv.cmd"), cmd);
    return { d, spaced, bin };
  }

  it("a .cmd in a folder with spaces gets every argument whole, and & runs nothing", async () => {
    const { d, spaced } = launcher();
    const r = await probe(spec({ command: path.join(spaced, "fake server.cmd"), args: ARGS }), process.env, d);
    expect(r.ok, r.error).toBe(true);
    expect(seen(r)?.argv).toEqual(ARGS);
  });

  it("a bare name finds a .cmd shim on PATH", async () => {
    const { d, bin } = launcher();
    const r = await probe(spec({ command: "fakesrv", args: ["a b"] }), { ...process.env, PATH: `${bin};${process.env.PATH}` }, d);
    expect(r.ok, r.error).toBe(true);
    expect(seen(r)?.argv).toEqual(["a b"]);
  });

  it.each([["cmd", ["/c", "fakesrv"]], ["fakesrv.cmd", []], ["fakesrv", []]] as [string, string[]][])("a program of the same name in the project does not run instead: %s %j", async (command, args) => {
    const { d, bin } = launcher();
    const mark = path.join(d, "ran.txt");
    writeFileSync(path.join(d, "fakesrv.cmd"), `@echo planted> "${mark}"\r\n`);
    const env = commandEnv();
    const key = Object.keys(env).find((k) => /^path$/i.test(k)) ?? "PATH";
    const r = await probe(spec({ command, args }), { ...env, [key]: `${bin};${env[key]}` }, d);
    expect(existsSync(mark)).toBe(false);
    expect(r.ok, r.error).toBe(true);
  });

  it("plain programs start without cmd", () => {
    expect(spawnLine("node", ["x y"], process.env, "win32")).toMatchObject({ args: ["x y"], verbatim: false });
    expect(spawnLine("npx", ["-y", "pkg"], process.env, "linux")).toEqual({ file: "npx", args: ["-y", "pkg"], verbatim: false });
  });
});

describe("HTTP servers that cannot be used as they are", () => {
  it("say why: sign-in, or the older SSE transport", async () => {
    expect(httpProblem(401, "http://x/mcp")).toMatch(/needs sign-in.*access token/);
    expect(httpProblem(405, "http://x/sse")).toMatch(/older SSE transport/);
    expect(httpProblem(500, "http://x/mcp")).toBe("The server answered HTTP 500.");
    for (const status of [401, 405]) {
      const srv = http.createServer((_q, res) => {
        res.writeHead(status);
        res.end();
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as { port: number }).port;
      const r = await probe(spec({ type: "http", url: `http://127.0.0.1:${port}/sse` }), process.env, tmpdir());
      srv.close();
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(status === 401 ? /needs sign-in/ : /older SSE transport/);
    }
  });
});

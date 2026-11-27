// A small MCP client for NovaCode's own loop and for Settings › MCP's status
// check: JSON-RPC 2.0 over stdio (one JSON object per line) or over
// Streamable HTTP (POST, answered with JSON or an event stream). Only what
// NovaCode needs: initialize, tools/list, tools/call.
//
// Secret values (from the OS keychain, filled in by the Rust core) are passed
// to the server's environment or headers and removed from every error text.

import { spawn, type ChildProcess } from "node:child_process";
import type { McpServerSpec } from "./protocol.ts";
import { killTree } from "./tools.ts";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

const PROTOCOL = "2025-06-18";
const CLIENT = { name: "novacode", version: "0.1.0" };

/** The name a tool gets in the model's tool list: mcp__<server>__<tool>. */
export const fullName = (server: string, tool: string) => `mcp__${slug(server)}__${slug(tool)}`.slice(0, 64);
const slug = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

/** Removes secret values from text shown to the user or the model. */
export function scrub(text: string, secrets: Record<string, string> | undefined): string {
  let t = text;
  for (const v of Object.values(secrets ?? {})) if (v && v.length >= 4) t = t.split(v).join("[secret]");
  return t;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export class McpClient {
  readonly spec: McpServerSpec;
  private child: ChildProcess | null = null;
  private buf = "";
  private seq = 0;
  private pending = new Map<number, Pending>();
  private session: string | null = null;
  private stderr = "";
  private closed = false;

  constructor(spec: McpServerSpec) {
    this.spec = spec;
  }

  private vars(): Record<string, string> {
    return { ...this.spec.env, ...(this.spec.secretValues ?? {}) };
  }

  private fail(msg: string): Error {
    const tail = this.stderr.trim().split("\n").slice(-3).join("\n");
    return new Error(scrub(tail ? `${msg}\n${tail}` : msg, this.spec.secretValues));
  }

  /** Starts (stdio) and initializes the server. */
  async connect(env: NodeJS.ProcessEnv, cwd: string, timeoutMs = 15_000): Promise<void> {
    if (this.spec.type === "stdio") {
      if (!this.spec.command?.trim()) throw new Error("This server has no command.");
      const child = spawn(this.spec.command, this.spec.args ?? [], { cwd, env: { ...env, ...this.vars() }, windowsHide: true, shell: process.platform === "win32" && /(\.(cmd|bat)|^(npx|npm|pnpm|yarn))$/i.test(this.spec.command.trim()) });
      this.child = child;
      child.stdout?.on("data", (d: Buffer) => this.onData(d.toString()));
      child.stderr?.on("data", (d: Buffer) => (this.stderr = (this.stderr + d.toString()).slice(-4000)));
      child.on("error", (e) => this.rejectAll(this.fail(`Could not start the server: ${e.message}`)));
      child.on("close", (code) => {
        if (!this.closed) this.rejectAll(this.fail(`The server exited${code === null ? "" : ` with code ${code}`}.`));
      });
      child.stdin?.on("error", () => {});
    } else if (!this.spec.url || !/^https?:\/\//i.test(this.spec.url)) throw new Error("This server has no http(s) URL.");
    await this.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT }, timeoutMs);
    await this.notify("notifications/initialized", {});
  }

  async listTools(timeoutMs = 15_000): Promise<McpTool[]> {
    const out: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = (await this.request("tools/list", cursor ? { cursor } : {}, timeoutMs)) as { tools?: { name: string; description?: string; inputSchema?: unknown }[]; nextCursor?: string };
      for (const t of r.tools ?? []) out.push({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? { type: "object", properties: {} } });
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out;
  }

  /** Calls a tool; resolves with its text and whether the server marked it an error. */
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 300_000): Promise<{ text: string; isError: boolean }> {
    const p = this.request("tools/call", { name, arguments: args }, timeoutMs) as Promise<{ content?: { type: string; text?: string }[]; isError?: boolean; structuredContent?: unknown }>;
    const r = await (signal ? Promise.race([p, new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("Stopped by the user.")), { once: true }))]) : p);
    const text = (r.content ?? [])
      .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type} content]`))
      .join("\n")
      .trim();
    return { text: scrub(text || (r.structuredContent ? JSON.stringify(r.structuredContent) : ""), this.spec.secretValues), isError: r.isError === true };
  }

  close() {
    this.closed = true;
    this.rejectAll(new Error("closed"));
    if (this.child?.pid) {
      this.child.stdin?.end();
      killTree(this.child.pid);
    }
    this.child = null;
    if (this.spec.type === "http" && this.session && this.spec.url) {
      void fetch(this.spec.url, { method: "DELETE", headers: { ...this.headers(), "Mcp-Session-Id": this.session } }).catch(() => {});
    }
  }

  private rejectAll(e: Error) {
    const p = [...this.pending.values()];
    this.pending.clear();
    for (const x of p) x.reject(e);
  }

  private onData(s: string) {
    this.buf += s;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string) {
    let m: { id?: number | string; result?: unknown; error?: { message?: string }; method?: string };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    // A request from the server (ping, roots): answer so it does not wait.
    if (m.method && m.id !== undefined) {
      const result = m.method === "ping" ? {} : m.method === "roots/list" ? { roots: [] } : undefined;
      this.write(result ? { jsonrpc: "2.0", id: m.id, result } : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not supported" } });
      return;
    }
    if (typeof m.id !== "number") return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.error) p.reject(this.fail(m.error.message ?? "The server returned an error."));
    else p.resolve(m.result ?? {});
  }

  private write(msg: unknown) {
    this.child?.stdin?.write(JSON.stringify(msg) + "\n");
  }

  private headers(): Record<string, string> {
    return { ...this.vars(), "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  }

  private async request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const id = ++this.seq;
    const msg = { jsonrpc: "2.0", id, method, params };
    if (this.spec.type === "http") return this.post(msg, id, timeoutMs);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(this.fail(`The server did not answer ${method} within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.write(msg);
    });
  }

  private async notify(method: string, params: unknown) {
    const msg = { jsonrpc: "2.0", method, params };
    if (this.spec.type === "http") await this.post(msg, null, 15_000).catch(() => {});
    else this.write(msg);
  }

  /** Streamable HTTP: one POST per message; the answer is JSON or an event stream. */
  private async post(msg: unknown, id: number | null, timeoutMs: number): Promise<unknown> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(this.spec.url!, { method: "POST", headers: { ...this.headers(), ...(this.session ? { "Mcp-Session-Id": this.session } : {}) }, body: JSON.stringify(msg), signal: ac.signal });
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.session = sid;
      if (id === null) return {};
      if (!res.ok) throw this.fail(`The server answered HTTP ${res.status}.`);
      const type = res.headers.get("content-type") ?? "";
      const body = await res.text();
      const msgs: string[] = type.includes("text/event-stream")
        ? body
            .split(/\r?\n\r?\n/)
            .map((ev) =>
              ev
                .split(/\r?\n/)
                .filter((l) => l.startsWith("data:"))
                .map((l) => l.slice(5).trim())
                .join("\n"),
            )
            .filter(Boolean)
        : [body];
      for (const s of msgs) {
        let m: { id?: number; result?: unknown; error?: { message?: string } };
        try {
          m = JSON.parse(s);
        } catch {
          continue;
        }
        if (m.id !== id) continue;
        if (m.error) throw this.fail(m.error.message ?? "The server returned an error.");
        return m.result ?? {};
      }
      throw this.fail("The server's answer had no result.");
    } catch (e) {
      if (ac.signal.aborted) throw this.fail(`The server did not answer within ${Math.round(timeoutMs / 1000)} s.`);
      throw e instanceof Error ? new Error(scrub(e.message, this.spec.secretValues)) : e;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Connects, lists the tools and disconnects: Settings › MCP's status check. */
export async function probe(spec: McpServerSpec, env: NodeJS.ProcessEnv, cwd: string): Promise<{ ok: boolean; error?: string; tools: { name: string; description: string }[] }> {
  const c = new McpClient(spec);
  try {
    await c.connect(env, cwd);
    const tools = await c.listTools();
    return { ok: true, tools: tools.map((t) => ({ name: t.name, description: t.description.slice(0, 300) })) };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 1000), tools: [] };
  } finally {
    c.close();
  }
}

/** The MCP servers of one native-loop session: their clients and tools by full name. */
export class McpHub {
  private clients: McpClient[] = [];
  readonly tools = new Map<string, { client: McpClient; server: string; tool: McpTool }>();

  /** Connects every server; one that fails is reported and left out. */
  async connect(specs: readonly McpServerSpec[], env: NodeJS.ProcessEnv, cwd: string, report: (server: McpServerSpec, r: { ok: boolean; text: string }) => void) {
    await Promise.all(
      specs.map(async (s) => {
        const c = new McpClient(s);
        try {
          await c.connect(env, cwd);
          const list = await c.listTools();
          this.clients.push(c);
          for (const t of list) this.tools.set(fullName(s.id, t.name), { client: c, server: s.id, tool: t });
          report(s, { ok: true, text: `${list.length} tool${list.length === 1 ? "" : "s"}` });
        } catch (e) {
          c.close();
          report(s, { ok: false, text: (e as Error).message });
        }
      }),
    );
  }

  close() {
    for (const c of this.clients) c.close();
    this.clients = [];
    this.tools.clear();
  }
}

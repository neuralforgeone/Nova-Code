// A small MCP client (initialize, tools/list, tools/call) for the native loop and
// Settings › MCP's status check, over stdio or Streamable HTTP. Secret values go to
// the server's environment or headers and are removed from every error text.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { notFromHere } from "./env.ts";
import type { McpServerSpec } from "./protocol.ts";
import { killTree } from "./tools.ts";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

const PROTOCOL = "2025-06-18";
const CLIENT = { name: "novacode", version: "0.1.0" };
/** The stderr lines kept, and the length of each, that an error quotes. */
const STDERR_LINES = 10;
const STDERR_CUT = 200;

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
  spec: McpServerSpec;
  private child: ChildProcess | null = null;
  private buf = "";
  private seq = 0;
  private pending = new Map<number, Pending>();
  private session: string | null = null;
  /** The last lines a stdio server wrote to stderr: why it failed when it exits. */
  private errLines: string[] = [];
  private errPart = "";
  private closed = false;
  private dead: Error | null = null;
  private env: NodeJS.ProcessEnv = {};
  private cwd = "";

  constructor(spec: McpServerSpec) {
    this.spec = spec;
  }

  private vars(): Record<string, string> {
    return { ...this.spec.env, ...(this.spec.secretValues ?? {}) };
  }

  private fail(msg: string): Error {
    const tail = [...this.errLines, this.errPart.slice(0, STDERR_CUT)].filter((l) => l.trim()).slice(-STDERR_LINES).join("\n");
    return new Error(scrub(tail ? `${msg}\n${tail}` : msg, this.spec.secretValues));
  }

  private onErr(d: string) {
    const parts = (this.errPart + d).split("\n");
    this.errPart = parts.pop() ?? "";
    for (const l of parts) if (l.trim()) this.errLines.push(l.trim().slice(0, STDERR_CUT));
    this.errLines.splice(0, Math.max(0, this.errLines.length - STDERR_LINES));
  }

  /** Starts (stdio) and initializes the server. */
  async connect(env: NodeJS.ProcessEnv, cwd: string, timeoutMs = 15_000): Promise<void> {
    this.env = env;
    this.cwd = cwd;
    // ${VAR}, ${env:VAR} and ${VAR:-default} in the command, args, URL and values,
    // as configs copied from other tools write them.
    const look = { ...env, ...this.vars() };
    const x = (s: string) => expandVars(s, look);
    this.spec = {
      ...this.spec,
      command: this.spec.command && x(this.spec.command),
      args: this.spec.args?.map(x),
      url: this.spec.url && x(this.spec.url),
      env: Object.fromEntries(Object.entries(this.spec.env).map(([k, v]) => [k, x(v)])),
    };
    if (this.spec.type === "stdio") {
      if (!this.spec.command?.trim()) throw new Error("This server has no command.");
      const vars = { ...env, ...notFromHere, ...this.vars() };
      const run = spawnLine(this.spec.command.trim(), this.spec.args ?? [], vars);
      const child = spawn(run.file, run.args, { cwd, env: vars, windowsHide: true, windowsVerbatimArguments: run.verbatim });
      this.child = child;
      this.dead = null;
      this.buf = "";
      this.errLines = [];
      this.errPart = "";
      // As strings, so a character split across two chunks is joined first.
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => this.onData(d));
      child.stderr?.on("data", (d: string) => this.onErr(d));
      child.on("error", (e) => this.died(child, this.fail(`Could not start the server: ${e.message}`)));
      child.on("close", (code) => this.died(child, this.fail(`The server exited${code === null ? "" : ` with code ${code}`}.`)));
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

  /** Calls a tool. Returns its text, pictures (base64) and error flag. */
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 300_000): Promise<{ text: string; pictures: string[]; isError: boolean }> {
    if (this.dead && !this.closed) {
      try {
        await this.connect(this.env, this.cwd);
      } catch (e) {
        this.stop();
        this.dead = e as Error;
        throw e;
      }
    }
    const p = this.request("tools/call", { name, arguments: args }, timeoutMs) as Promise<{ content?: { type: string; text?: string; data?: string }[]; isError?: boolean; structuredContent?: unknown }>;
    const r = await (signal ? Promise.race([p, new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("Stopped by the user.")), { once: true }))]) : p);
    const text = (r.content ?? [])
      .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type} content]`))
      .join("\n")
      .trim();
    const pictures = (r.content ?? []).flatMap((c) => (c.type === "image" && c.data ? [c.data] : []));
    return { text: scrub(text || (r.structuredContent ? JSON.stringify(r.structuredContent) : ""), this.spec.secretValues), pictures, isError: r.isError === true };
  }

  close() {
    this.closed = true;
    this.stop();
    if (this.spec.type === "http" && this.session && this.spec.url) {
      void fetch(this.spec.url, { method: "DELETE", headers: { ...this.headers(), "Mcp-Session-Id": this.session } }).catch(() => {});
    }
  }

  private rejectAll(e: Error) {
    const p = [...this.pending.values()];
    this.pending.clear();
    for (const x of p) x.reject(e);
  }

  private stop() {
    this.rejectAll(new Error("closed"));
    if (this.child?.pid) {
      this.child.stdin?.end();
      killTree(this.child.pid);
    }
    this.child = null;
  }

  /** The stdio server of this child went away: its calls fail, and the next call starts it again. */
  private died(child: ChildProcess, e: Error) {
    if (this.child !== child) return;
    this.child = null;
    this.dead = e;
    this.rejectAll(e);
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
      if (!this.child) return reject(this.dead ?? this.fail("The server is not running."));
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

  /** The result of the message with this id (its error is thrown); undefined for another message or text that is not JSON. */
  private match(data: string, id: number): { result: unknown } | undefined {
    let m: { id?: number; result?: unknown; error?: { message?: string } };
    try {
      m = JSON.parse(data);
    } catch {
      return undefined;
    }
    if (m.id !== id) return undefined;
    if (m.error) throw this.fail(m.error.message ?? "The server returned an error.");
    return { result: m.result ?? {} };
  }

  /** Reads an event stream as it arrives and returns at the answer to this id; the stream may stay open after it. */
  private async readEvents(res: Response, id: number): Promise<unknown> {
    const reader = res.body?.getReader();
    if (!reader) throw this.fail("The server's answer had no result.");
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (let done = false; !done; ) {
        const chunk = await reader.read();
        done = chunk.done;
        buf += chunk.done ? dec.decode() + "\n\n" : dec.decode(chunk.value, { stream: true });
        for (let m = /\r?\n\r?\n/.exec(buf); m; m = /\r?\n\r?\n/.exec(buf)) {
          const ev = buf.slice(0, m.index);
          buf = buf.slice(m.index + m[0].length);
          const data = ev
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("\n");
          const hit = data ? this.match(data, id) : undefined;
          if (hit) return hit.result;
        }
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
    throw this.fail("The server's answer had no result.");
  }

  /** Streamable HTTP: one POST per message; the answer is JSON or an event stream. */
  private async post(msg: unknown, id: number | null, timeoutMs: number): Promise<unknown> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(this.spec.url!, { method: "POST", headers: { ...this.headers(), ...(this.session ? { "Mcp-Session-Id": this.session } : {}) }, body: JSON.stringify(msg), signal: ac.signal });
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.session = sid;
      if (id === null) {
        void res.body?.cancel().catch(() => {});
        return {};
      }
      if (!res.ok) throw this.fail(httpProblem(res.status, this.spec.url ?? ""));
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("text/event-stream")) return await this.readEvents(res, id);
      const hit = this.match(await res.text(), id);
      if (!hit) throw this.fail("The server's answer had no result.");
      return hit.result;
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
    return { ok: false, error: (e as Error).message.slice(0, 2500), tools: [] };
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
    await Promise.all(specs.map(async (s) => report(s, await this.open(s, env, cwd))));
  }

  /** Connects one server again: a client it had is closed and its tools dropped first. */
  async reconnect(s: McpServerSpec, env: NodeJS.ProcessEnv, cwd: string): Promise<{ ok: boolean; text: string }> {
    this.clients = this.clients.filter((c) => {
      if (c.spec.id !== s.id) return true;
      c.close();
      return false;
    });
    for (const [name, t] of this.tools) if (t.server === s.id) this.tools.delete(name);
    return this.open(s, env, cwd);
  }

  private async open(s: McpServerSpec, env: NodeJS.ProcessEnv, cwd: string): Promise<{ ok: boolean; text: string }> {
    const c = new McpClient(s);
    try {
      await c.connect(env, cwd);
      const list = await c.listTools();
      this.clients.push(c);
      for (const t of list) this.tools.set(fullName(s.id, t.name), { client: c, server: s.id, tool: t });
      return { ok: true, text: `${list.length} tool${list.length === 1 ? "" : "s"}` };
    } catch (e) {
      c.close();
      return { ok: false, text: (e as Error).message };
    }
  }

  close() {
    for (const c of this.clients) c.close();
    this.clients = [];
    this.tools.clear();
  }
}

/** Fills ${NAME}, ${env:NAME} and ${NAME:-default}; an unknown name without a default stays as written. */
export function expandVars(s: string, look: Record<string, string | undefined>): string {
  return s.replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (all, name: string, def: string | undefined) => look[name] ?? def ?? all);
}

// cmd.exe quoting, as cross-spawn does it: every argument quoted, then each
// character cmd treats specially escaped with ^ (twice for an npm .bin shim,
// which hands its arguments to cmd once more).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function cmdArg(arg: string, twice: boolean): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  a = `"${a}"`.replace(CMD_META, "^$1");
  return twice ? a.replace(CMD_META, "^$1") : a;
}

/** The full path of a bare command name as cmd would find it through PATH and PATHEXT, or null. */
export function whereOnPath(cmd: string, env: Record<string, string | undefined>): string | null {
  if (/[\\/]/.test(cmd) || /\.[a-z0-9]+$/i.test(cmd)) return null;
  const exts = (env.PATHEXT ?? env.Pathext ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  for (const dir of (env.PATH ?? env.Path ?? "").split(";").filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir.replace(/^"|"$/g, ""), cmd + ext.toLowerCase());
      if (existsSync(p)) return p;
    }
  }
  return null;
}

/**
 * How to start a stdio server. On Windows a .cmd or .bat (npx, npm shims, a
 * script of the user's) can only run through cmd.exe; there every argument is
 * quoted and escaped, so a space splits nothing and & runs nothing.
 */
export function spawnLine(command: string, args: string[], env: Record<string, string | undefined>, platform = process.platform): { file: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32") return { file: command, args, verbatim: false };
  const full = whereOnPath(command, env) ?? command;
  if (!/\.(cmd|bat)$/i.test(full)) return { file: full, args, verbatim: false };
  const shim = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(full);
  const line = [full.replace(CMD_META, "^$1"), ...args.map((a) => cmdArg(a, shim))].join(" ");
  return { file: env.ComSpec ?? env.COMSPEC ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/** What an HTTP error from an MCP server most likely means, in words. */
export function httpProblem(status: number, url: string): string {
  if (status === 401 || status === 403)
    return `The server answered HTTP ${status}: it needs sign-in. NovaCode does not do OAuth sign-in for MCP servers yet. If the server accepts an access token, paste it under edit › access token in Settings › MCP (in .nova/mcp.json, an Authorization: Bearer header).`;
  if (status === 405 || (status === 404 && /\/sse\/?$/i.test(url)))
    return `The server answered HTTP ${status} to a Streamable HTTP request. It may only speak the older SSE transport, which NovaCode does not support; check whether it also offers a /mcp address.`;
  return `The server answered HTTP ${status}.`;
}

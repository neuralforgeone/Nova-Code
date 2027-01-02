// NovaCode's own tools for an engine that runs as a program of its own (Muse): a small MCP
// server on stdio. Muse starts it with the sidecar's script and the argument "tools".

import { createInterface } from "node:readline";
import { notFromHere } from "./env.ts";
import { Guide, noteFiles } from "./guide.ts";
import { MAP_TOOL } from "./maptool.ts";
import { MEMORY_TOOL, memoryFor } from "./memory.ts";
import type { MemoryType, Scope } from "./memory.ts";
import type { StartOptions } from "./protocol.ts";

/** What the server needs to know about the session, handed over in its environment. */
type ToolsFor = Pick<StartOptions, "root" | "map" | "memory">;

/** The server as Muse's `config.mcpServers` takes it, or null when the session has nothing to offer. */
export function novaServer(o: ToolsFor, argv: readonly string[] = process.argv): Record<string, unknown> | null {
  if (!o.map && !o.memory?.write) return null;
  const about: ToolsFor = { root: o.root, map: o.map, memory: o.memory };
  return {
    transport: "stdio",
    command: process.execPath,
    args: [...process.execArgv, argv[1], "tools"],
    env: { ...notFromHere, NOVA_TOOLS: JSON.stringify(about), ...(process.env.NOVA_DATA_DIR ? { NOVA_DATA_DIR: process.env.NOVA_DATA_DIR } : {}) },
    // A server that does not start must not keep the session from starting.
    mode: "optional",
  };
}

type Call = { jsonrpc?: string; id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } };

/** Answers one message of the client, or undefined for a notification. */
export async function answerCall(o: ToolsFor, m: Call, guide = o.map ? new Guide(o) : null): Promise<object | undefined> {
  if (m.id === undefined) return undefined;
  const ok = (result: object) => ({ jsonrpc: "2.0", id: m.id, result });
  const text = (t: string, good = true) => ok({ content: [{ type: "text", text: t }], ...(good ? {} : { isError: true }) });
  const mem = memoryFor(o);
  const tools = [...(guide ? [MAP_TOOL] : []), ...(mem?.write ? [MEMORY_TOOL] : [])];
  if (m.method === "initialize") return ok({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "nova", version: "0.1.0" } });
  if (m.method === "ping") return ok({});
  if (m.method === "tools/list") return ok({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters })) });
  if (m.method !== "tools/call") return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } };
  const a = m.params?.arguments ?? {};
  if (guide && m.params?.name === MAP_TOOL.name) {
    const r = await guide.answer(String(a.about ?? ""));
    return text(r.text, r.ok);
  }
  if (mem?.write && m.params?.name === MEMORY_TOOL.name) {
    const str = (k: string) => String(a[k] ?? "");
    try {
      const r = await mem.store.save(str("scope") as Scope, { type: str("type") as MemoryType, name: str("name"), description: str("description"), body: str("body"), files: noteFiles(o.root, a.files) });
      return text(`${r.updated ? "Updated" : "Saved"} memory "${str("name")}" (${r.scope}).`);
    } catch (e) {
      return text(`Error: ${(e as Error).message}`, false);
    }
  }
  return text(`There is no tool named ${m.params?.name}.`, false);
}

/** Runs the server until the client closes it. */
export function serveTools() {
  const o = JSON.parse(process.env.NOVA_TOOLS ?? "{}") as ToolsFor;
  const guide = o.map ? new Guide(o) : null;
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    let m: Call;
    try {
      m = JSON.parse(line) as Call;
    } catch {
      return;
    }
    void answerCall(o, m, guide).then((r) => r && process.stdout.write(JSON.stringify(r) + "\n"));
  });
  rl.on("close", () => process.exit(0));
}

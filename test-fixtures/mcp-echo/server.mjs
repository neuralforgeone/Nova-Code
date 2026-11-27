#!/usr/bin/env node
// A tiny MCP server for NovaCode's tests and live checks. No dependencies.
//
//   node test-fixtures/mcp-echo/server.mjs              stdio (one JSON object per line)
//   node test-fixtures/mcp-echo/server.mjs --http 4319  Streamable HTTP on 127.0.0.1
//
// Tools:
//   echo         returns its text
//   add          adds two numbers
//   token_check  says whether ECHO_TOKEN (stdio env) or the X-Echo-Token header
//                is set and how long it is; never prints the value
//   fail         always returns a tool error

import http from "node:http";

const TOOLS = [
  { name: "echo", description: "Echo the text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "add", description: "Add two numbers.", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] } },
  { name: "token_check", description: "Report whether the server got its secret token (never shows it).", inputSchema: { type: "object", properties: {} } },
  { name: "fail", description: "Always fails (for error handling checks).", inputSchema: { type: "object", properties: {} } },
];

function call(name, args, token) {
  if (name === "echo") return { content: [{ type: "text", text: String(args?.text ?? "") }] };
  if (name === "add") return { content: [{ type: "text", text: String(Number(args?.a) + Number(args?.b)) }] };
  if (name === "token_check") return { content: [{ type: "text", text: token ? `token set (${token.length} characters)` : "no token" }] };
  if (name === "fail") return { content: [{ type: "text", text: "this tool always fails" }], isError: true };
  return null;
}

function handle(msg, token) {
  const { id, method, params } = msg;
  if (id === undefined) return null; // a notification
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return ok({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "nova-echo", version: "1.0.0" } });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS });
  if (method === "tools/call") {
    const r = call(params?.name, params?.arguments, token);
    return r ? ok(r) : { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${params?.name}` } };
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } };
}

const at = process.argv.indexOf("--http");
if (at >= 0) {
  const port = Number(process.argv[at + 1] ?? 4319);
  http
    .createServer((req, res) => {
      if (req.method === "DELETE") return res.writeHead(200).end();
      if (req.method !== "POST") return res.writeHead(405).end();
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        let msg;
        try {
          msg = JSON.parse(body);
        } catch {
          return res.writeHead(400).end();
        }
        const out = handle(msg, String(req.headers["x-echo-token"] ?? ""));
        if (!out) return res.writeHead(202).end();
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "echo-session" }).end(JSON.stringify(out));
      });
    })
    .listen(port, "127.0.0.1", () => process.stderr.write(`nova-echo MCP on http://127.0.0.1:${port}/mcp\n`));
} else {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const out = handle(msg, process.env.ECHO_TOKEN ?? "");
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    }
  });
  process.stdin.on("end", () => process.exit(0));
  process.stderr.write("nova-echo MCP ready on stdio\n");
}

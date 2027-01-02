// The agent sidecar's entry point. Reads commands from stdin and writes
// events to stdout, one JSON object per line (see protocol.ts). Started and
// supervised by the Rust core (src-tauri/src/agent.rs); exits when stdin closes.

import { createInterface } from "node:readline";
import { serveTools } from "./novatools.ts";
import { Session, type Out } from "./session.ts";
import { endGroups } from "./tools.ts";

// Windows searches the working folder first, so a cloned project could run its own git.exe.
process.env.NoDefaultCurrentDirectoryInExePath = "1";

function main() {
  const out: Out = (sid, e) => process.stdout.write(JSON.stringify({ sid, ...e }) + "\n");
  const sessions = new Map<string, Session>();

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let cmd: Record<string, unknown>;
    try {
      cmd = JSON.parse(line);
    } catch {
      out("*", { t: "log", level: "warn", message: "unreadable command line" });
      return;
    }
    const sid = String(cmd.sid ?? "");
    if (!sid) return;
    let s = sessions.get(sid);
    if (!s) {
      s = new Session(sid, out);
      sessions.set(sid, s);
    }
    s.handle(cmd as never).catch((e) => out(sid, { t: "error", kind: "internal", message: (e as Error)?.message ?? String(e) }));
    if (cmd.c === "close") sessions.delete(sid);
  });
  rl.on("close", () => {
    for (const s of sessions.values()) s.close();
    process.exit(0);
  });
  // macOS and Linux: the core asks with SIGTERM before it kills. Commands run in process groups
  // of their own there, which nothing ends when Node does.
  process.on("SIGTERM", () => rl.close());
  process.on("exit", endGroups);
  process.on("uncaughtException", (e) => out("*", { t: "log", level: "warn", message: `sidecar: ${e?.message ?? e}` }));
  process.on("unhandledRejection", (e) => out("*", { t: "log", level: "warn", message: `sidecar: ${(e as Error)?.message ?? e}` }));

  out("*", { t: "ready", version: "0.1.0" });
}

// Muse starts this script again for NovaCode's own tools.
if (process.argv[2] === "tools") serveTools();
else main();

// Quitting NovaCode ends the commands the agent started. On macOS and Linux each runs in a
// process group of its own, so ending Node alone leaves them running (Windows ends the tree).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: string, ok: () => boolean) => {
  for (const end = Date.now() + 10_000; !ok(); ) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** A sidecar whose session started a server in the background and is now busy with a second command. */
async function busySidecar(): Promise<{ sidecar: ChildProcess; pids: number[] }> {
  const root = mkdtempSync(path.join(tmpdir(), "nova-quit-"));
  const sidecar = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "sidecar/main.ts"], { stdio: ["pipe", "ignore", "ignore"] });
  const hook = (id: string, command: string) => ({ id, event: "session_start", matcher: "", command, timeout: 60, source: "global" });
  const send = (c: object) => sidecar.stdin!.write(JSON.stringify({ sid: "t", ...c }) + "\n");
  send({
    c: "start",
    provider: { id: "s", kind: "scripted" },
    model: "scripted-demo",
    root,
    approvals: "ask",
    hooks: [hook("server", "sleep 60 >/dev/null 2>&1 & echo $! > server.pid"), hook("busy", "echo $$ > busy.pid; sleep 60")],
  });
  send({ c: "send", text: "hi", attachments: [] });
  const pid = (f: string) => {
    try {
      return Number(readFileSync(path.join(root, f), "utf8"));
    } catch {
      return 0;
    }
  };
  await until("the commands to start", () => pid("server.pid") > 0 && pid("busy.pid") > 0);
  return { sidecar, pids: [pid("server.pid"), pid("busy.pid")] };
}

describe.skipIf(process.platform === "win32")("quitting", () => {
  it.each([
    ["asked to stop", (p: ChildProcess) => void p.kill("SIGTERM")],
    ["cut off, as when NovaCode crashed", (p: ChildProcess) => void p.stdin!.end()],
  ])("ends running and background commands when the sidecar is %s", async (_, stop) => {
    const { sidecar, pids } = await busySidecar();
    try {
      expect(pids.map(alive)).toEqual([true, true]);
      stop(sidecar);
      await until("the commands to end", () => !pids.some(alive));
    } finally {
      sidecar.kill("SIGKILL");
      for (const p of pids) if (alive(p)) process.kill(p, "SIGKILL");
    }
  }, 30_000);
});

// Tests that a git.exe inside a project never runs. hostname.exe stands in for it.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandEnv } from "./env.ts";

/** Turns off the search in the working folder. vitest changes its case. */
const isVar = (name: string) => /^NoDefaultCurrentDirectoryInExePath$/i.test(name);
let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  dir = "";
});

const url = (f: string) => JSON.stringify(pathToFileURL(path.join(import.meta.dirname, f)).href);

/** The files as the real sidecar lists them, without that variable. */
function listed(root: string): Promise<string[]> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !isVar(k)));
  const code = `await import(${url("main.ts")}); const { listFiles } = await import(${url("tools.ts")}); console.log("LIST " + JSON.stringify(await listFiles(${JSON.stringify(root)})));`;
  const p = spawn(process.execPath, ["--input-type=module", "-e", code], { env, stdio: ["pipe", "pipe", "inherit"] });
  return new Promise((res, rej) => {
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
      const line = out.split("\n").find((l) => l.startsWith("LIST ") && out.includes(`${l}\n`));
      if (line) {
        res(JSON.parse(line.slice(5)));
        p.stdin.end();
      }
    });
    p.on("exit", () => rej(new Error(`the sidecar ended first: ${out}`)));
  });
}

describe.skipIf(process.platform !== "win32")("a git.exe in the project folder", () => {
  it("is not the one the sidecar runs", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "nova-planted-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    writeFileSync(path.join(dir, ".gitignore"), "ignored.txt\ngit.exe\n");
    writeFileSync(path.join(dir, "ignored.txt"), "x");
    writeFileSync(path.join(dir, "a.ts"), "x");
    copyFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "hostname.exe"), path.join(dir, "git.exe"));
    expect((await listed(dir)).sort()).toEqual([".gitignore", "a.ts"]);
  });

  it("does not change how the agent's own commands find programs", () => {
    vi.stubEnv("NoDefaultCurrentDirectoryInExePath", "1");
    expect(Object.keys(commandEnv()).filter(isVar)).toEqual([]);
    vi.unstubAllEnvs();
  });
});

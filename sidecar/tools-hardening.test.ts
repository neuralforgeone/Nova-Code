// File tools at the project's edges: links that lead outside, files that are
// not UTF-8, and writes over files the tools cannot show.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { globTool, grepTool, listFiles, localFs } from "./tools.ts";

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

/** A project with a folder link to a secret outside it. */
function linked(git: boolean) {
  const top = tmp("nova-link-");
  const root = path.join(top, "proj");
  const outside = path.join(top, "outside");
  mkdirSync(path.join(root, "src"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(root, "src", "a.ts"), "const SECRET_NAME = 1;\n");
  writeFileSync(path.join(outside, "secret.txt"), "TOP SECRET\n");
  symlinkSync(outside, path.join(root, "link-out"), process.platform === "win32" ? "junction" : "dir");
  if (git) execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}

describe("links out of the project", () => {
  for (const git of [true, false]) {
    it(`grep and glob never read through a folder link (${git ? "git" : "no git"})`, async () => {
      const root = linked(git);
      const files = await listFiles(root);
      expect(files).toContain("src/a.ts");
      expect(files.some((f) => f.startsWith("link-out"))).toBe(false);
      const g = await grepTool(root, { pattern: "SECRET" });
      expect(g.content).toContain("src/a.ts:1:");
      expect(g.content).not.toContain("TOP SECRET");
      expect((await globTool(root, { pattern: "**/secret.txt" })).content).toBe("no files match");
    });
  }

  it("the file system refuses a path that resolves outside", async () => {
    const root = linked(false);
    await expect(localFs(root).read("link-out/secret.txt")).rejects.toThrow(/outside the project/);
    expect(readFileSync(path.join(root, "src", "a.ts"), "utf8")).toContain("SECRET_NAME");
  });
});

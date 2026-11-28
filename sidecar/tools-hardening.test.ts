// File tools at the project's edges: links that lead outside, files that are
// not UTF-8, and writes over files the tools cannot show.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commit, diffDetail, globTool, grepTool, listFiles, localFs, planEdit, planWrite, readTool, sizeText } from "./tools.ts";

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

describe("files the tools cannot show", () => {
  // "Giriş başarılı" in Windows-1254: ş is 0xFE and ı is 0xFD, neither valid UTF-8 on its own.
  const cp1254 = Buffer.from([0x47, 0x69, 0x72, 0x69, 0xfe, 0x20, 0x62, 0x61, 0xfe, 0x61, 0x72, 0xfd, 0x6c, 0xfd, 0x0a]);

  it("an edit refuses a file that is not UTF-8 and leaves it as it was", async () => {
    const root = tmp("nova-enc-");
    writeFileSync(path.join(root, "msg.txt"), cp1254);
    await expect(planEdit(root, { path: "msg.txt", old_string: "Giri", new_string: "Login" })).rejects.toThrow(/not UTF-8 text/);
    expect(readFileSync(path.join(root, "msg.txt")).equals(cp1254)).toBe(true);
    // Reading still works, for the model to see what is there.
    expect((await readTool(root, { path: "msg.txt" })).ok).toBe(true);
  });

  it("an edit keeps a UTF-8 BOM and Turkish text", async () => {
    const root = tmp("nova-enc-");
    writeFileSync(path.join(root, "a.cs"), "\uFEFFvar s = \"Giriş başarılı\";\n");
    const p = await planEdit(root, { path: "a.cs", old_string: "var s", new_string: "string s" });
    await commit(p, localFs(root));
    expect(readFileSync(path.join(root, "a.cs"), "utf8")).toBe("\uFEFFstring s = \"Giriş başarılı\";\n");
  });

  it("a write over a big, binary or non-UTF-8 file says it replaces it", async () => {
    const root = tmp("nova-repl-");
    writeFileSync(path.join(root, "big.log"), "x".repeat(3 * 1024 * 1024));
    writeFileSync(path.join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    writeFileSync(path.join(root, "msg.txt"), cp1254);
    const big = await planWrite(root, { path: "big.log", content: "short\n" });
    expect(big).toMatchObject({ created: false, replaces: { bytes: 3 * 1024 * 1024, why: "large" } });
    expect(diffDetail(big.rel, big.before, big.after, big.created, big.replaces)).toMatchObject({ created: false, replaces: { why: "large" } });
    expect((await planWrite(root, { path: "logo.png", content: "x" })).replaces).toMatchObject({ why: "binary" });
    expect((await planWrite(root, { path: "msg.txt", content: "x" })).replaces).toMatchObject({ why: "encoding" });
    const fresh = await planWrite(root, { path: "new.txt", content: "x" });
    expect(fresh.created).toBe(true);
    expect(fresh.replaces).toBeUndefined();
    expect(sizeText(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("line endings on edit", () => {
  const edit = async (text: string, old_string: string, new_string: string, replace_all = false) => {
    const root = tmp("nova-eol-");
    writeFileSync(path.join(root, "f.md"), text);
    const p = await planEdit(root, { path: "f.md", old_string, new_string, replace_all });
    await commit(p, localFs(root));
    return { p, out: readFileSync(path.join(root, "f.md"), "utf8") };
  };

  it("one CRLF line in an LF file stays the only one", async () => {
    const { p, out } = await edit("# Başlık\nline one\nline two\r\nline three\nline four\n", "line four", "line 4");
    expect(out).toBe("# Başlık\nline one\nline two\r\nline three\nline 4\n");
    expect(p.before).toBe("# Başlık\nline one\nline two\nline three\nline four\n");
    expect(p.after).toBe("# Başlık\nline one\nline two\nline three\nline 4\n");
  });

  it("new lines take the ending of the text they replace or the line they sit on", async () => {
    expect((await edit("a\r\nb\r\nc\n", "a\nb", "a\nx\nb")).out).toBe("a\r\nx\r\nb\r\nc\n");
    expect((await edit("a\r\nb\nc\n", "b", "b\nb2")).out).toBe("a\r\nb\nb2\nc\n");
    expect((await edit("a\r\nb\nc\n", "a", "a\na2")).out).toBe("a\r\na2\r\nb\nc\n");
    expect((await edit("x\ny", "y", "y\nz")).out).toBe("x\ny\nz");
  });

  it("replace_all keeps each line's ending, and counts matches across endings", async () => {
    expect((await edit("k = 1\r\nk = 1\nend\n", "k = 1", "k = 2", true)).out).toBe("k = 2\r\nk = 2\nend\n");
    await expect(edit("a\r\nb\na\nb\n", "a\nb", "c")).rejects.toThrow(/appears 2 times/);
    expect((await edit("p$1 (x)\n", "p$1 (x)", "$& $1")).out).toBe("$& $1\n");
  });
});

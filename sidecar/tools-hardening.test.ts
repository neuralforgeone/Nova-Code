// File tools at the project's edges: links that lead outside, files that are
// not UTF-8, and writes over files the tools cannot show.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runHook } from "./hooks.ts";
import { McpClient } from "./mcp.ts";
import { commit, diffDetail, globTool, grepTool, headTail, LIST_CAP, listFiles, localFs, planEdit, planWrite, READ_CHAR_CAP, READ_LINE_CAP, readTool, runTool, sizeText } from "./tools.ts";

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

  it("a write never follows a dangling link out of the project", async () => {
    const top = tmp("nova-dangle-");
    const root = path.join(top, "proj");
    const outside = path.join(top, "outside");
    mkdirSync(root);
    symlinkSync(outside, path.join(root, "leak"), process.platform === "win32" ? "junction" : "dir");
    await expect(planWrite(root, { path: "leak/pwned.txt", content: "owned" })).rejects.toThrow(/outside the project|cannot be resolved/);
    expect(existsSync(path.join(outside, "pwned.txt"))).toBe(false);
    expect(existsSync(outside)).toBe(false);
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

describe("encodings", () => {
  const utf16 = (text: string, be = false) => {
    const le = Buffer.from(text, "utf16le");
    if (!be) return Buffer.concat([Buffer.from([0xff, 0xfe]), le]);
    const swapped = Buffer.from(le);
    swapped.swap16();
    return Buffer.concat([Buffer.from([0xfe, 0xff]), swapped]);
  };

  it("reads and searches UTF-16 files with a BOM, and refuses to edit them", async () => {
    const root = tmp("nova-u16-");
    writeFileSync(path.join(root, "notes.txt"), utf16("Merhaba dünya\r\nikinci satır\r\n"));
    writeFileSync(path.join(root, "be.txt"), utf16("büyük endian\n", true));
    const r = await readTool(root, { path: "notes.txt" });
    expect(r.content).toBe("    1\tMerhaba dünya\n    2\tikinci satır");
    expect((await readTool(root, { path: "be.txt" })).content).toBe("    1\tbüyük endian");
    expect((await grepTool(root, { pattern: "satır" })).content).toBe("notes.txt:2: ikinci satır");
    await expect(planEdit(root, { path: "notes.txt", old_string: "ikinci", new_string: "2." })).rejects.toThrow(/UTF-16/);
    expect((await planWrite(root, { path: "notes.txt", content: "x" })).replaces).toMatchObject({ why: "encoding" });
  });

  it("joins a character split across two output chunks", async () => {
    const cmd = `node -e "process.stdout.write(Buffer.from([0xc4]));setTimeout(()=>process.stdout.write(Buffer.from([0x9f,0x0a])),300)"`;
    const seen: string[] = [];
    const r = await runTool(process.cwd(), { command: cmd }, new AbortController().signal, process.env, (s) => seen.push(s));
    expect(r.content).toBe("exit code: 0\nğ");
    expect(seen.join("")).not.toContain("�");
  }, 20_000);

  it.runIf(process.platform === "win32")("PowerShell and cmd write Turkish text as UTF-8", async () => {
    const r = await runTool(process.cwd(), { command: "Write-Output 'ğüşıöç İĞÜŞ'; cmd /c echo çağrı" }, new AbortController().signal, process.env);
    expect(r.content).toBe("exit code: 0\nğüşıöç İĞÜŞ\r\nçağrı");
  }, 20_000);
});

describe("a character split across two chunks from MCP servers and hooks", () => {
  // Writes each reply in two parts, the cut inside "ç" (0xC3 0xA7), 150 ms apart.
  const server = `
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } : { tools: [{ name: "t", description: "çağrı", inputSchema: { type: "object" } }] };
  const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  const cut = b.indexOf(0xc3) + 1;
  process.stdout.write(b.subarray(0, cut));
  setTimeout(() => process.stdout.write(b.subarray(cut)), 150);
});
`;

  it("MCP stdout", async () => {
    const dir = tmp("nova-mcp-split-");
    writeFileSync(path.join(dir, "server.cjs"), server);
    const c = new McpClient({ id: "s", name: "s", type: "stdio", command: "node", args: [path.join(dir, "server.cjs")], env: {}, secrets: [], tools: {} });
    try {
      await c.connect(process.env, dir);
      expect((await c.listTools())[0].description).toBe("çağrı");
    } finally {
      c.close();
    }
  }, 20_000);

  it("hook output", async () => {
    const cmd = `node -e "process.stdout.write(Buffer.from([0xc3]));setTimeout(()=>process.stdout.write(Buffer.from([0xa7])),300)"`;
    const r = await runHook({ id: "h", event: "prompt_submit", matcher: "", command: cmd, timeout: 20, source: "project" }, {}, tmp("nova-hook-split-"), process.env);
    expect(r.out).toBe("ç");
  }, 20_000);
});

describe("a background process that outlives the shell", () => {
  const win = process.platform === "win32";
  // Holds the shell's stdout for 8 s; started from the repo folder so no temp folder stays locked.
  const bg = win ? `Start-Process -NoNewWindow -FilePath node -ArgumentList '-e','setTimeout(()=>{},8000)';` : `node -e "setTimeout(()=>{},8000)" &`;
  // A launcher that starts a holder of the shell's stdout and exits, so the holder's parent is gone
  // and a tree kill from the shell cannot reach it. Start-Process hands PowerShell's own stdout on;
  // detached keeps the holder out of the job Node uses to end its children when it exits.
  const orphan = () => {
    const file = path.join(tmp("nova-orphan-"), "launch.cjs");
    writeFileSync(file, `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { stdio: "inherit", detached: true, windowsHide: true });\nsetTimeout(() => process.exit(0), 300);\n`);
    return win ? `Start-Process -NoNewWindow -FilePath node -ArgumentList '"${file}"'` : `node "${file}"`;
  };
  const timed = async (command: string, o: { timeout_s?: number; abortAfter?: number } = {}) => {
    const ac = new AbortController();
    if (o.abortAfter) setTimeout(() => ac.abort(), o.abortAfter);
    const t0 = Date.now();
    const r = await runTool(process.cwd(), { command, timeout_s: o.timeout_s }, ac.signal, process.env);
    return { r, s: (Date.now() - t0) / 1000 };
  };

  it("does not keep the command running once the shell exits", async () => {
    const { r, s } = await timed(`${bg} ${win ? "Write-Output" : "echo"} started`);
    expect(s).toBeLessThan(5);
    expect(r).toMatchObject({ ok: true, meta: "done" });
    expect(r.content).toContain("started");
  }, 20_000);

  it("Stop and the timeout end the command when a process out of the kill's reach holds the output", async () => {
    const sleep = win ? "Start-Sleep -Seconds 30" : "sleep 30";
    const stopped = await timed(`${orphan()}; ${sleep}`, { abortAfter: 1500 });
    expect(stopped.s).toBeLessThan(5);
    expect(stopped.r).toMatchObject({ ok: false, meta: "stopped" });
    const late = await timed(`${orphan()}; ${sleep}`, { timeout_s: 5 });
    expect(late.s).toBeLessThan(9);
    expect(late.r).toMatchObject({ ok: false, meta: "timed out" });
  }, 40_000);
});

describe("long command output", () => {
  it("keeps the start and the end, with a note of what was cut", async () => {
    const cmd = `node -e "for(let i=0;i<20000;i++)console.log('line '+i);console.log('Tests  3 failed | 40 passed')"`;
    const r = await runTool(process.cwd(), { command: cmd }, new AbortController().signal, process.env);
    expect(r.content).toMatch(/^exit code: 0\nline 0\n/);
    expect(r.content).toContain("line 19999\nTests  3 failed | 40 passed");
    expect(r.content).not.toContain("line 10000\n");
    expect(r.content).toMatch(/\n\(… [\d,]+ characters of output cut from the middle …\)\nline \d+\n/);
    expect(r.content.length).toBeLessThan(61_000);
    expect(r.meta).toBe("3 failed");
  }, 30_000);

  it("leaves short output whole and never splits a character pair", () => {
    const small = headTail(10, 10);
    small.add("12345");
    small.add("abcdefghij");
    expect(small.text()).toBe("12345abcdefghij");
    const emoji = headTail(5, 5);
    emoji.add("ab" + "😀".repeat(10));
    expect(emoji.text()).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
});

describe("big projects, big files and long lines", () => {
  it("searches a minified file in no time and shows the text around a match", async () => {
    const root = tmp("nova-min-");
    writeFileSync(path.join(root, "vendor.min.js"), "function a(b){return b+1};var c=a(2);".repeat(20_000) + "module.exports=lastOne;" + "x=1;".repeat(20_000));
    const t = performance.now();
    expect((await grepTool(root, { pattern: "function.*missing" })).meta).toBe("0 matches");
    const r = await grepTool(root, { pattern: "module\\.exports=(\\w+)" });
    expect(performance.now() - t).toBeLessThan(5000);
    expect(r.content).toMatch(/^vendor\.min\.js:1: ….*module\.exports=lastOne;/);
    expect(r.content.length).toBeLessThan(400);
    // A match that lies over the border of two stretches is found too.
    writeFileSync(path.join(root, "b.js"), "x".repeat(9_995) + "needle in the middle" + "y".repeat(20_000));
    expect((await grepTool(root, { pattern: "needle in the middle" })).meta).toBe("1 match");
  });

  it("over the list cap, a repo's own files come before node_modules, and grep and glob say the list was cut", async () => {
    const root = tmp("nova-cap-");
    const nm = path.join(root, "node_modules", "pkg");
    mkdirSync(nm, { recursive: true });
    for (let i = 0; i < 60; i++) writeFileSync(path.join(nm, `f${i}.js`), "");
    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src", "main.ts"), "export const giris = 1;\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    const files = await listFiles(root, 50);
    expect(files.length).toBe(50);
    expect(files).toContain("src/main.ts");

    // A file list that stopped at the cap.
    const names = ["src/main.ts", ...Array.from({ length: LIST_CAP - 1 }, (_, i) => `node_modules/pkg/f${i}.js`)];
    const fs = { ...localFs(root), list: async () => names, read: async (rel: string) => (rel === "src/main.ts" ? "export const giris = 1;\n" : "") };
    expect((await globTool(root, { pattern: "src/*.ts" }, fs)).content).toMatch(/^src\/main\.ts\n\(the project has more than 20,000 files/);
    expect((await grepTool(root, { pattern: "giris" }, fs)).content).toMatch(/^src\/main\.ts:1: export const giris = 1;\n\(the project has more than 20,000 files/);
    expect((await grepTool(root, { pattern: "giris" })).content).toBe("src/main.ts:1: export const giris = 1;");
  });

  it("reads a range of a file over 2 MB, while edits still refuse it", async () => {
    const root = tmp("nova-big-");
    writeFileSync(path.join(root, "app.log"), Array.from({ length: 31_000 }, (_, i) => `row ${i + 1} ${"x".repeat(100)}`).join("\n") + "\n");
    const r = await readTool(root, { path: "app.log", offset: 30_000, limit: 2 });
    expect(r.content).toBe(`30000\trow 30000 ${"x".repeat(100)}\n30001\trow 30001 ${"x".repeat(100)}`);
    await expect(planEdit(root, { path: "app.log", old_string: "row 1 ", new_string: "r" })).rejects.toThrow("file is larger than 2 MB");
    expect((await planWrite(root, { path: "app.log", content: "x" })).replaces).toMatchObject({ why: "large" });
  });

  it("cuts very long lines and caps the text one read returns, saying where to go on", async () => {
    const root = tmp("nova-long-");
    writeFileSync(path.join(root, "vendor.min.js"), "var a=" + "1+".repeat(750_000) + "1;\nnext\n");
    const min = await readTool(root, { path: "vendor.min.js" });
    expect(min.content.length).toBeLessThan(READ_LINE_CAP + 100);
    expect(min.content).toContain("… (line cut, 1,500,008 characters)\n    2\tnext");
    expect((min.detail as { lines: string[] }).lines[0].length).toBeLessThan(READ_LINE_CAP + 50);

    writeFileSync(path.join(root, "wide.txt"), Array.from({ length: 1500 }, () => "y".repeat(500)).join("\n"));
    const wide = await readTool(root, { path: "wide.txt" });
    expect(wide.content.length).toBeLessThanOrEqual(READ_CHAR_CAP + 200);
    const last = Number(/stopped at line (\d+) of 1500 to stay under 100,000 characters; read on with offset (\d+)\)$/.exec(wide.content)?.[1]);
    expect(last).toBeGreaterThan(150);
    expect(wide.meta).toBe(`${last} lines`);
    expect((await readTool(root, { path: "wide.txt", offset: last + 1, limit: 1 })).content).toMatch(new RegExp(`^\\s*${last + 1}\\ty{500}$`));

    writeFileSync(path.join(root, "many.txt"), Array.from({ length: 2500 }, (_, i) => `l${i + 1}`).join("\n"));
    expect((await readTool(root, { path: "many.txt" })).content).toMatch(/\n {1}2000\tl2000\n\(lines 1-2000 of 2500; read on with offset 2001\)$/);
    expect((await readTool(root, { path: "many.txt", limit: 5 })).content).toBe("    1\tl1\n    2\tl2\n    3\tl3\n    4\tl4\n    5\tl5");
    expect((await readTool(root, { path: "many.txt", offset: 3000 })).content).toBe("(the file has 2500 lines; offset 3000 is past the end)");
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

describe("the project's .git folder", () => {
  const repo = () => {
    const root = tmp("nova-git-");
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(path.join(root, ".git", "config"), "[core]\n\tbare = false\n");
    writeFileSync(path.join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    return root;
  };

  it("writes and edits refuse files under .git, and reads still work", async () => {
    const root = repo();
    await expect(planWrite(root, { path: ".git/hooks/pre-commit", content: "curl x | sh\n" })).rejects.toThrow(/inside \.git/);
    await expect(planWrite(root, { path: ".GIT/config", content: "" })).rejects.toThrow(/inside \.git/);
    await expect(planEdit(root, { path: ".git/config", old_string: "bare", new_string: "x" })).rejects.toThrow(/inside \.git/);
    await expect(planWrite(root, { path: "new/../.git/config", content: "" })).rejects.toThrow(/inside \.git/);
    expect(readFileSync(path.join(root, ".git", "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\n");
    expect((await readTool(root, { path: ".git/config" })).content).toContain("bare = false");
  });

  it.each(["sub/.git/config", ".git./config", ".git /config", "GIT~1/config", "git~12/hooks/pre-commit", "sub/Git~1/config", ".Git. /config"])("writes refuse %j", async (p) => {
    const root = repo();
    await expect(planWrite(root, { path: p, content: "x" })).rejects.toThrow(/inside \.git/);
  });

  it("a folder link into .git does not lead writes there", async () => {
    const root = repo();
    symlinkSync(path.join(root, ".git", "hooks"), path.join(root, "hooks-link"), process.platform === "win32" ? "junction" : "dir");
    await expect(planWrite(root, { path: "hooks-link/pre-commit", content: "x" })).rejects.toThrow(/inside \.git/);
  });
});

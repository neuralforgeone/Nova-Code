// Tests the project map on real folders with real git.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectMap, mapFor } from "./map.ts";
import { wordsOf } from "./mapfacts.ts";
import { fnv64, projectKey } from "./memfmt.ts";

/** Runs after git listed the files and before any file is read. */
const late = vi.hoisted(() => ({ run: null as (() => void) | null }));
vi.mock("./tools.ts", async (original) => {
  const real = await original<typeof import("./tools.ts")>();
  const listFiles: typeof real.listFiles = async (...a) => {
    const list = await real.listFiles(...a);
    if (late.run) {
      await new Promise((r) => setTimeout(r, 400));
      late.run();
    }
    return list;
  };
  return { ...real, listFiles };
});

const dirs: string[] = [];
afterEach(() => {
  late.run = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), "nova-map-"));
  dirs.push(d);
  return d;
};

/** The saved map file of a test. */
const mapFile = () => path.join(tmp(), "map", "p.json");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });

function write(d: string, files: Record<string, string | Buffer>) {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), body);
  }
}

/** A git repo with `files` committed. */
function repo(files: Record<string, string | Buffer> = {}): string {
  const d = tmp();
  git(d, "init", "-q");
  git(d, "config", "user.email", "t@example.com");
  git(d, "config", "user.name", "t");
  git(d, "config", "core.autocrlf", "false");
  git(d, "config", "commit.gpgsign", "false");
  write(d, files);
  if (Object.keys(files).length) {
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "init");
  }
  return d;
}

const savedFile = (file: string) => JSON.parse(readFileSync(file, "utf8")) as { v: number; facts: Record<string, [number, unknown]> };
const today = () => Math.floor(Date.now() / 864e5);
const three = () => repo({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n", "c.md": "# Notes\n\nA plain note.\n" });

describe("reading only what changed", () => {
  it("reads every file once, then nothing", async () => {
    const d = three();
    const m = new ProjectMap(mapFile());
    expect((await m.at(d)).read).toBe(3);
    expect((await m.at(d)).read).toBe(0);
  });

  it("reads again only the file that changed", async () => {
    const d = three();
    const m = new ProjectMap(mapFile());
    await m.at(d);
    write(d, { "a.ts": "export const renamed = 111;\n" });
    const v = await m.at(d);
    expect(v.read).toBe(1);
    expect(v.files.get("a.ts")?.names).toEqual([["renamed", 1]]);
  });

  it("reads nothing after git mv", async () => {
    const d = three();
    const m = new ProjectMap(mapFile());
    await m.at(d);
    git(d, "mv", "a.ts", "moved.ts");
    const v = await m.at(d);
    expect(v.read).toBe(0);
    expect(v.files.has("moved.ts")).toBe(true);
  });

  it("reads nothing in a second worktree of the same repo", async () => {
    const d = three();
    const file = mapFile();
    await new ProjectMap(file).at(d);
    const wt = path.join(tmp(), "wt");
    git(d, "worktree", "add", "-q", wt, "-b", "other");
    const v = await new ProjectMap(file).at(wt);
    expect(v.read).toBe(0);
    expect(v.files.size).toBe(3);
  });

  it("reads nothing with a new ProjectMap on the same saved file", async () => {
    const d = three();
    const file = mapFile();
    await new ProjectMap(file).at(d);
    expect((await new ProjectMap(file).at(d)).read).toBe(0);
  });
});

describe("ids", () => {
  it("are the ids git gives, for committed, changed and new files", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n" });
    write(d, { "b.ts": "export const b = 3;\n", "c.ts": "export const c = 4;\n" });
    const v = await new ProjectMap(mapFile()).at(d);
    for (const p of ["a.ts", "b.ts", "c.ts"]) expect(v.files.get(p)?.id).toBe(git(d, "hash-object", p).trim());
  });
});

describe("a file saved while the map is being read", () => {
  it("is taken as it is now, and its new text never passes for the committed one", async () => {
    const d = repo({ "a.ts": "export const before = 1;\n" });
    const m = new ProjectMap(mapFile());
    late.run = () => write(d, { "a.ts": "export const after = 1;\n" });
    let v = await m.at(d);
    expect(v.files.get("a.ts")?.names).toEqual([["after", 1]]);
    expect(v.files.get("a.ts")?.id).toBe(git(d, "hash-object", "a.ts").trim());
    late.run = null;
    git(d, "checkout", "-q", "--", "a.ts");
    v = await m.at(d);
    expect(v.files.get("a.ts")?.names).toEqual([["before", 1]]);
  });
});

describe("a file whose changes git was told not to report", () => {
  it.each(["--assume-unchanged", "--skip-worktree"])("is taken as it is on disk, and only there (%s)", async (flag) => {
    const d = repo({ "a.ts": "export const before = 1;\n" });
    git(d, "update-index", flag, "a.ts");
    write(d, { "a.ts": "export const after = 1;\n" });
    const m = new ProjectMap(mapFile());
    expect((await m.at(d)).files.get("a.ts")?.names).toEqual([["after", 1]]);
    expect((await m.at(d)).read).toBe(0);
    const wt = path.join(tmp(), "wt");
    git(d, "worktree", "add", "-q", wt, "-b", "other");
    expect((await m.at(wt)).files.get("a.ts")?.names).toEqual([["before", 1]]);
  });
});

describe("links", () => {
  it("follow imports both ways, and come and go with the linked file", async () => {
    const d = repo({ "a.ts": 'import { b } from "./b";\n', "b.ts": "export const b = 1;\n" });
    const m = new ProjectMap(mapFile());
    let v = await m.at(d);
    expect(v.files.get("a.ts")?.uses).toEqual(["b.ts"]);
    expect(v.files.get("b.ts")?.usedBy).toEqual(["a.ts"]);

    rmSync(path.join(d, "b.ts"));
    v = await m.at(d);
    expect(v.files.has("b.ts")).toBe(false);
    expect(v.files.get("a.ts")?.uses).toEqual([]);

    write(d, { "b.ts": "export const b = 1;\n" });
    v = await m.at(d);
    expect(v.files.get("a.ts")?.uses).toEqual(["b.ts"]);
    expect(v.files.get("b.ts")?.usedBy).toEqual(["a.ts"]);
  });
});

describe("what earlier commits say", () => {
  const commit = (d: string, title: string, files: Record<string, string> = {}) => {
    write(d, files);
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", title);
  };

  it("is the words of each title with the files it changed, newest first", async () => {
    const d = repo({ "a.ts": "1\n", "b.ts": "1\n" });
    commit(d, "fix(login): keep the user signed in", { "a.ts": "2\n" });
    commit(d, "Sepet eklendi: ödeme sayfası", { "a.ts": "3\n", "b.ts": "2\n" });
    expect((await new ProjectMap(mapFile()).at(d)).commits).toEqual([
      { words: wordsOf("Sepet eklendi ödeme sayfası"), files: ["a.ts", "b.ts"] },
      { words: wordsOf("login keep user signed"), files: ["a.ts"] },
      { words: ["init"], files: ["a.ts", "b.ts"] },
    ]);
  });

  it("goes with a file when it is renamed, twice too", async () => {
    const d = repo({ "a.ts": "export const basket = 1;\nexport const more = 2;\n" });
    mkdirSync(path.join(d, "shop"));
    git(d, "mv", "a.ts", "shop/b.ts");
    commit(d, "move the shop");
    git(d, "mv", "shop/b.ts", "shop/basket.ts");
    commit(d, "name it");
    const { commits } = await new ProjectMap(mapFile()).at(d);
    expect(commits.map((c) => c.files)).toEqual([["shop/basket.ts"], ["shop/basket.ts"], ["shop/basket.ts"]]);
  });

  it("leaves out a commit that changes more than 25 files, but follows its renames", async () => {
    const many = (dir: string) => Object.fromEntries(Array.from({ length: 27 }, (_, i) => [`${dir}/f${i}.ts`, `export const only${i} = ${i};\n`]));
    const d = repo({ "x.ts": "1\n" });
    commit(d, "start with one", { "old/f3.ts": "export const only3 = 3;\n" });
    commit(d, "add the rest", many("old"));
    git(d, "mv", "old", "new");
    commit(d, "move all of it");
    const { commits } = await new ProjectMap(mapFile()).at(d);
    expect(commits.map((c) => c.files)).toEqual([["new/f3.ts"], ["x.ts"]]);
  });

  it("is read again only after a new commit", async () => {
    const d = three();
    const m = new ProjectMap(mapFile());
    const first = (await m.at(d)).commits;
    expect((await m.at(d)).commits).toBe(first);
    commit(d, "more notes", { "c.md": "# More\n" });
    expect((await m.at(d)).commits.map((c) => c.files)).toEqual([["c.md"], ["a.ts", "b.ts", "c.md"]]);
  });

  it("has paths from the session's folder when that is inside a repo", async () => {
    const d = repo({ "app/a.ts": "1\n", "site/b.ts": "1\n" });
    commit(d, "only the site", { "site/b.ts": "2\n" });
    commit(d, "only the app", { "app/a.ts": "2\n" });
    expect((await new ProjectMap(mapFile()).at(path.join(d, "app"))).commits.filter((c) => c.files.length)).toEqual([
      { words: ["app"], files: ["a.ts"] },
      { words: ["init"], files: ["a.ts"] },
    ]);
  });

  it("is empty without git and without a commit", async () => {
    const d = tmp();
    write(d, { "a.ts": "1\n" });
    expect((await new ProjectMap(mapFile()).at(d)).commits).toEqual([]);
    const r = repo();
    write(r, { "a.ts": "1\n" });
    expect((await new ProjectMap(mapFile()).at(r)).commits).toEqual([]);
  });
});

describe("endings", () => {
  it("give the same text under two endings its own facts", async () => {
    const d = repo({ "a.py": "def foo(): pass\n", "a.md": "def foo(): pass\n" });
    const file = mapFile();
    const v = await new ProjectMap(file).at(d);
    expect(v.files.get("a.py")?.names).toEqual([["foo", 1]]);
    expect(v.files.get("a.md")?.names).toEqual([]);
    const id = git(d, "hash-object", "a.py").trim();
    expect(Object.keys(savedFile(file).facts).sort()).toEqual([`${id}.md`, `${id}.py`]);
  });
});

describe("what is left out", () => {
  it("secrets, lock files, pictures, binaries and ignored files", async () => {
    const d = repo({
      "a.ts": "export const a = 1;\n",
      ".gitignore": "ignored.txt\n",
      ".env": "TOPSECRETTOKEN=1\n",
      ".env.local": "LOCALSECRET=1\n",
      "server.pem": "-----BEGIN KEY\n",
      "pnpm-lock.yaml": "lockfile\n",
      "logo.png": "not really a picture\n",
      "mixed.txt": Buffer.from("text\0with nul bytes"),
    });
    write(d, { "ignored.txt": "IGNOREDWORD\n" });
    const file = mapFile();
    const v = await new ProjectMap(file).at(d);
    expect([...v.files.keys()].sort()).toEqual([".gitignore", "a.ts"]);
    expect(readFileSync(file, "utf8").toLowerCase()).not.toMatch(/topsecrettoken|localsecret|ignoredword/);
  });

  it("files that hold secrets by their name, but not the code about them", async () => {
    const secret = ["credentials.json", "Credentials.yml", "secrets.yaml", "config/secrets.toml", ".git-credentials", ".aws/credentials", "prod.tfstate", "prod.tfstate.backup", "prod.tfvars", "id_rsa", ".env.production"];
    const code = ["secrets.ts", "src/credentials.rs", "docs/secrets.md"];
    const d = repo(Object.fromEntries([...secret, ...code].map((f) => [f, "// Keep OPENSESAME safe.\n"])));
    const v = await new ProjectMap(mapFile()).at(d);
    expect([...v.files.keys()].sort()).toEqual([...code].sort());
  });

  it("leaves out untracked files in node_modules, even without a .gitignore", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    write(d, { "node_modules/x/index.js": "export const NODEMODWORD = 1;\n" });
    const file = mapFile();
    const v = await new ProjectMap(file).at(d);
    expect([...v.files.keys()]).toEqual(["a.ts"]);
    expect(readFileSync(file, "utf8").toLowerCase()).not.toContain("nodemodword");
  });

  it("leaves out a file over 2 MB without reading it, new ones too", async () => {
    const big = Buffer.alloc(2 * 1024 * 1024 + 1, "a");
    const d = repo({ "a.ts": "export const a = 1;\n", "big.txt": big });
    write(d, { "new.txt": big });
    const v = await new ProjectMap(mapFile()).at(d);
    expect([...v.files.keys()]).toEqual(["a.ts"]);
    expect(v.read).toBe(1);
  });

  it("leaves out a symlink: the file it points to is there already", async (ctx) => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    try {
      symlinkSync("a.ts", path.join(d, "b.ts"));
    } catch {
      return ctx.skip(); // Windows allows symlinks only in developer mode.
    }
    expect([...(await new ProjectMap(mapFile()).at(d)).files.keys()]).toEqual(["a.ts"]);
  });

  it("leaves out a tracked symlink that Windows holds as a text file with the path in it", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    git(d, "config", "core.symlinks", "false");
    write(d, { "b.ts": "a.ts" });
    git(d, "update-index", "--add", "--cacheinfo", `120000,${git(d, "hash-object", "-w", "b.ts").trim()},b.ts`);
    expect([...(await new ProjectMap(mapFile()).at(d)).files.keys()]).toEqual(["a.ts"]);
  });
});

describe("names and bytes", () => {
  it("keep names with spaces, quotes and non-ASCII letters", async () => {
    const names = ["dir with space/it's ş.ts", "dir with space/plain.ts"];
    const d = repo(Object.fromEntries(names.map((n) => [n, "export const x = 1;\n"])));
    const v = await new ProjectMap(mapFile()).at(d);
    expect([...v.files.keys()].sort()).toEqual([...names].sort());
  });

  it("keep files with invalid UTF-8 and empty files, without an error", async () => {
    const d = repo({ "bad.txt": Buffer.from([0x63, 0x61, 0x66, 0xff, 0xfe, 0x0a]), "empty.ts": "" });
    const v = await new ProjectMap(mapFile()).at(d);
    expect(v.files.has("bad.txt")).toBe(true);
    expect(v.files.has("empty.ts")).toBe(true);
  });
});

describe("without git", () => {
  it("works, reads nothing the second time, and reads a changed file again", async () => {
    const d = tmp();
    write(d, { "a.ts": "export const a = 1;\n", "b.md": "# B\n" });
    const m = new ProjectMap(mapFile());
    expect((await m.at(d)).read).toBe(2);
    expect((await m.at(d)).read).toBe(0);
    write(d, { "a.ts": "export const changed = 2;\n" });
    const v = await m.at(d);
    expect(v.read).toBe(1);
    expect(v.files.get("a.ts")?.names).toEqual([["changed", 1]]);
  });

  it("works in a repo without any commit", async () => {
    const d = repo();
    write(d, { "a.ts": "export const a = 1;\n" });
    const v = await new ProjectMap(mapFile()).at(d);
    expect(v.files.has("a.ts")).toBe(true);
    expect(v.read).toBe(1);
  });
});

describe("calls and the saved file", () => {
  it("read each file once when two calls run at once", async () => {
    const d = three();
    const m = new ProjectMap(mapFile());
    const [a, b] = await Promise.all([m.at(d), m.at(d)]);
    expect(a.read + b.read).toBe(3);
  });

  it("do not break the next call when a folder does not exist", async () => {
    const d = three();
    const m = new ProjectMap(mapFile());
    await m.at(path.join(tmp(), "gone")).catch(() => {});
    expect((await m.at(d)).read).toBe(3);
  });

  it("still answer when the saved file cannot be written", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    const dir = tmp();
    writeFileSync(path.join(dir, "map"), "a file, not a folder");
    const v = await new ProjectMap(path.join(dir, "map", "p.json")).at(d);
    expect(v.files.has("a.ts")).toBe(true);
  });

  it("are rebuilt when broken, another version or another shape", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    for (const body of ["{ broken", JSON.stringify({ v: 2, facts: {} }), JSON.stringify({ v: 1, facts: { ["a".repeat(40)]: "x" } })]) {
      const file = mapFile();
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, body);
      expect((await new ProjectMap(file).at(d)).read).toBe(1);
      expect(savedFile(file).v).toBe(1);
    }
  });

  it("drop an entry not used for more than 30 days", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    const file = mapFile();
    mkdirSync(path.dirname(file), { recursive: true });
    const old = `${"0".repeat(40)}.ts`;
    const recent = `${"1".repeat(40)}.ts`;
    writeFileSync(file, JSON.stringify({ v: 1, facts: { [old]: [today() - 31, null], [recent]: [today() - 29, null] } }));
    await new ProjectMap(file).at(d);
    const keys = Object.keys(savedFile(file).facts);
    expect(keys).not.toContain(old);
    expect(keys).toContain(recent);
  });

  it("move the day of every fact used to today", async () => {
    const d = repo({ "a.ts": "export const a = 1;\n" });
    const file = mapFile();
    await new ProjectMap(file).at(d);
    const j = savedFile(file);
    for (const e of Object.values(j.facts)) e[0] = today() - 5;
    writeFileSync(file, JSON.stringify(j));
    expect((await new ProjectMap(file).at(d)).read).toBe(0);
    expect(Object.values(savedFile(file).facts).map((e) => e[0])).toEqual([today()]);
  });
});

describe("mapFor", () => {
  it("gives one map per project and folder, saved under its project key", async () => {
    const dir = tmp();
    const d = repo({ "a.ts": "export const a = 1;\n" });
    const m = mapFor(d, dir);
    expect(mapFor(d, dir)).toBe(m);
    expect(mapFor(d, tmp())).not.toBe(m);
    await m.at(d);
    expect(savedFile(path.join(dir, "map", `${fnv64(projectKey(d))}.json`)).v).toBe(1);
  });
});

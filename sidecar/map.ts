// The project map: files, what they say about themselves and how they link. Saved in app data.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fnv64, projectKey } from "./memfmt.ts";
import { dataDir } from "./memory.ts";
import { factsOf, resolveLink, wordsOf, type Facts } from "./mapfacts.ts";
import { LIST_CAP, inSkipDir, listFiles } from "./tools.ts";

export interface MapFile extends Facts {
  /** Path from the session's folder, with forward slashes. */
  path: string;
  /** Git's id for this content. */
  id: string;
  /** Files it links to, and files that link to it. */
  uses: string[];
  usedBy: string[];
}

/** An earlier commit. Its words help to find files. */
export interface Commit {
  words: string[];
  files: string[];
}

export interface MapView {
  files: Map<string, MapFile>;
  /** Latest commits, newest first, with today's file names. */
  commits: Commit[];
  /** How many files were read this time. */
  read: number;
  /** The project has more files than the map holds. */
  cut: boolean;
}

/** Raise this when mapfacts.ts reads files in a new way. */
const VERSION = 1;
const MAX_FILE = 2 * 1024 * 1024;
const KEEP_DAYS = 30;
const BATCH = 32;
const COMMITS = 1000;
/** Bigger commits say little about one file. */
const BULK = 25;
const DAY_MS = 86_400_000;

/** [day last used, facts], null for a file the map leaves out. */
type Entry = [day: number, facts: Facts | null];
type Store = Record<string, Entry>;
interface Found {
  path: string;
  id: string;
  facts: Facts;
}
/** Files and links of the last call, to reuse `uses`. */
interface Prev {
  paths: Set<string>;
  uses: Map<string, { id: string; uses: string[] }>;
}

/** Files that hold secrets. They are never opened. */
const SECRET = /^(?:\.env|(?:\.npmrc|\.pypirc|\.netrc|\.git-credentials)$|id_rsa|id_ed25519)|\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|tfvars)$|\.tfstate(?:\.|$)|^(?:credentials?|secrets?)(?:\.(?:json|ya?ml|toml|ini|env|properties|xml|txt|cfg|conf))?$/;
/** Lock files, minified code and source maps. */
const NOISE = /^(?:package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json|go\.sum)$|\.(?:lockb?|map|min\.js|min\.css)$/;
/** Pictures, fonts, media, archives, binaries and office files. */
const BINARY = /\.(?:png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|svg|woff2?|ttf|otf|eot|mp3|wav|ogg|flac|mp4|mov|webm|mkv|avi|zip|gz|tgz|bz2|xz|7z|rar|exe|dll|so|dylib|a|lib|o|obj|pdb|wasm|class|jar|pyc|node|bin|dat|db|sqlite|pdf|docx?|xlsx?|pptx?|psd|ai|sketch|fig)$/;

/** Left out by name, ending or a control character in the path. */
const skipped = (p: string) => {
  const name = path.posix.basename(p.toLowerCase());
  return SECRET.test(name) || NOISE.test(name) || BINARY.test(name) || /\p{Cc}/u.test(p);
};

const dayNow = () => Math.floor(Date.now() / DAY_MS);

const git = (root: string, args: string[]) =>
  new Promise<string | null>((res) =>
    execFile("git", ["-c", "core.quotepath=off", "--no-optional-locks", ...args], { cwd: root, windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }, (err, out) => res(err ? null : out)),
  );

/** Ids of unchanged files from git, plus the symlinks and submodules. */
async function gitIds(root: string): Promise<{ tracked: Set<string>; links: Set<string>; ids: Map<string, string> }> {
  const [index, dirty] = await Promise.all([git(root, ["ls-files", "-s", "-v", "-z"]), git(root, ["ls-files", "-m", "-o", "--exclude-standard", "-z"])]);
  const tracked = new Set<string>();
  const links = new Set<string>();
  const ids = new Map<string, string>();
  if (index === null || dirty === null) return { tracked, links, ids };
  const changed = new Set(dirty.split("\0"));
  for (const e of index.split("\0")) {
    const tab = e.indexOf("\t");
    if (tab < 0) continue;
    const [tag, mode, id, stage] = e.slice(0, tab).split(" ");
    const p = e.slice(tab + 1);
    tracked.add(p);
    if (mode === "120000" || mode === "160000") links.add(p);
    // Only stage 0 with tag H is trusted. Other files are read from disk.
    else if (stage === "0" && tag === "H" && !changed.has(p)) ids.set(p, id);
  }
  return { tracked, links, ids };
}

/** Latest commits of the folder. Empty when git fails. */
async function commitsOf(root: string): Promise<Commit[]> {
  const log = await git(root, ["-c", "log.showSignature=false", "log", "-n", String(COMMITS), "--no-merges", "--no-color", "--relative", "-M", "--name-status", "--format=%x01%s"]);
  /** Where a file from an older commit is today. */
  const today = new Map<string, string>();
  const out: Commit[] = [];
  for (const c of (log ?? "").split("\x01").slice(1)) {
    const [title, ...rows] = c.trimEnd().split("\n");
    const files = rows.filter(Boolean).map((row) => {
      const [, from, to] = row.split("\t");
      const p = today.get(to ?? from) ?? to ?? from;
      if (to) today.set(from, p);
      return p;
    });
    // Cuts "fix(login): " down to "login".
    if (files.length && files.length <= BULK) out.push({ words: [...new Set(wordsOf(title.replace(/^\w+(?:\(([^)]*)\))?!?: /, "$1 ")))], files });
  }
  return out;
}

/** The id git gives these bytes. */
const blobId = (bytes: Buffer) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

const validEntry = (k: string, e: unknown): e is Entry =>
  /^[0-9a-f]{40}/.test(k) && Array.isArray(e) && e.length === 2 && Number.isInteger(e[0]) && (e[1] === null || (typeof e[1] === "object" && Array.isArray((e[1] as Facts).links)));

/** The saved facts, or none when the file is missing or broken. */
async function load(file: string): Promise<Store> {
  try {
    const j = JSON.parse(await readFile(file, "utf8"));
    const facts = j?.v === VERSION ? j.facts : null;
    if (!facts || typeof facts !== "object" || Array.isArray(facts)) return {};
    const out: Store = {};
    for (const [k, e] of Object.entries<unknown>(facts)) {
      if (!validEntry(k, e)) return {};
      if (dayNow() - e[0] <= KEEP_DAYS) out[k] = e;
    }
    return out;
  } catch {
    return {};
  }
}

let seq = 0;
/** Written to a temp file, then renamed. Errors are ignored: it is only a cache. */
async function save(file: string, facts: Store): Promise<void> {
  const tmp = `${file}.${process.pid}-${++seq}.tmp`;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(tmp, JSON.stringify({ v: VERSION, facts }), "utf8");
    await rename(tmp, file);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

/** The project files a file links to, each once. */
const targets = (f: MapFile, files: Map<string, MapFile>) =>
  [...new Set(f.links.map((l) => resolveLink(f.path, l, (p) => files.has(p))))].filter((p): p is string => p !== null);

const utf8 = new TextDecoder("utf-8");

/** A cut string keeps the whole text in memory in V8. This makes a real copy. */
const detached = (f: Facts): Facts => JSON.parse(JSON.stringify(f));

export class ProjectMap {
  private file: string;
  /** Calls run one after another. */
  private queue: Promise<unknown> = Promise.resolve();
  private store: Store | null = null;
  /** Size and times of a changed file, with its id. */
  private stamps = new Map<string, { stamp: string; id: string }>();
  private prev = new Map<string, Prev>();
  /** Commits per folder, and the commit they were read at. */
  private logs = new Map<string, { head: string; commits: Commit[] }>();
  /** `file` is where the facts are saved. */
  constructor(file: string) {
    this.file = file;
  }

  /** The map of `root` as it is on disk now. */
  at(root: string): Promise<MapView> {
    const run = this.queue.then(() => this.build(root));
    this.queue = run.catch(() => {});
    return run;
  }

  private async commits(root: string): Promise<Commit[]> {
    const head = await git(root, ["rev-parse", "HEAD"]);
    if (!head) return [];
    const known = this.logs.get(root);
    if (known?.head === head) return known.commits;
    const commits = await commitsOf(root);
    this.logs.set(root, { head, commits });
    return commits;
  }

  private async build(root: string): Promise<MapView> {
    const store = (this.store ??= await load(this.file));
    const today = dayNow();
    const began = Date.now();
    const [list, { tracked, links, ids }, commits] = await Promise.all([listFiles(root), gitIds(root), this.commits(root)]);
    const paths = list.filter((p) => !skipped(p) && !links.has(p) && (!inSkipDir(p) || tracked.has(p)));
    let read = 0;
    let dirty = false;

    /** Id and facts of one file. Reads it only when it is new. */
    const one = async (rel: string): Promise<Found | null> => {
      // The ending is part of the key: same text, other language.
      const keyOf = (id: string) => id + path.posix.extname(rel).toLowerCase();
      let id = ids.get(rel);
      if (id === undefined || !store[keyOf(id)]) {
        const abs = path.join(root, rel);
        const st = await lstat(abs);
        if (!st.isFile() || st.size > MAX_FILE) return null;
        const stamp = `${st.size} ${st.mtimeMs} ${st.ctimeMs}`;
        const seen = this.stamps.get(abs);
        if (seen?.stamp === stamp) id = seen.id;
        if (id === undefined || !store[keyOf(id)]) {
          const bytes = await readFile(abs);
          read++;
          // Changed after git looked, so git's id is old.
          if (id === undefined || (await lstat(abs)).mtimeMs >= began) {
            id = blobId(bytes);
            this.stamps.set(abs, { stamp, id });
          }
          // A NUL byte means a binary file.
          store[keyOf(id)] ??= [today, bytes.subarray(0, 8192).includes(0) ? null : detached(factsOf(rel, utf8.decode(bytes)))];
          dirty = true;
        }
      }
      const entry = store[keyOf(id)];
      if (entry[0] !== today) {
        entry[0] = today;
        dirty = true;
      }
      return entry[1] && { path: rel, id, facts: entry[1] };
    };

    const found: Found[] = [];
    for (let i = 0; i < paths.length; i += BATCH) {
      // Skips a file that is gone or cannot be read.
      const part = await Promise.all(paths.slice(i, i + BATCH).map((p) => one(p).catch(() => null)));
      for (const f of part) if (f) found.push(f);
    }

    const files = new Map<string, MapFile>();
    for (const f of found) files.set(f.path, { ...f.facts, path: f.path, id: f.id, uses: [], usedBy: [] });
    const prev = this.prev.get(root);
    // Links change only when the file changes or files come and go.
    const same = !!prev && prev.paths.size === files.size && [...files.keys()].every((p) => prev.paths.has(p));
    const uses = new Map<string, { id: string; uses: string[] }>();
    for (const f of files.values()) {
      const old = same ? prev?.uses.get(f.path) : undefined;
      f.uses = old && old.id === f.id ? old.uses : targets(f, files);
      uses.set(f.path, { id: f.id, uses: f.uses });
    }
    for (const f of files.values()) for (const u of f.uses) files.get(u)?.usedBy.push(f.path);
    for (const f of files.values()) f.usedBy.sort();
    this.prev.set(root, { paths: new Set(files.keys()), uses });

    if (dirty) await save(this.file, store);
    return { files, commits, read, cut: list.length >= LIST_CAP };
  }
}

const maps = new Map<string, ProjectMap>();

/** One map per project, shared by its sessions. */
export function mapFor(project: string, dir = dataDir()): ProjectMap {
  const file = path.join(dir, "map", `${fnv64(projectKey(project))}.json`);
  let m = maps.get(file);
  if (!m) {
    m = new ProjectMap(file);
    maps.set(file, m);
  }
  return m;
}

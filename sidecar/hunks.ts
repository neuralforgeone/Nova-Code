// Unified diffs as files and hunks: hunk staging builds one-hunk patches for
// `git apply`, the walkthrough checks the agent's steps against real hunks,
// and drafts number the hunks so a model can point at them.
// Pure, shared by the sidecar and the UI.

export interface Hunk {
  /** The `@@ -a,b +c,d @@ ...` line. */
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Body lines with their " ", "+", "-" or "\" prefix; a CR the file had is kept. */
  lines: string[];
}

export interface FileDiff {
  path: string;
  /** Header lines from `diff --git` up to the first hunk. */
  head: string[];
  hunks: Hunk[];
  /** True when every body line ended in CRLF. */
  crlf: boolean;
  isNew: boolean;
  isDeleted: boolean;
  binary: boolean;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function pathOf(head: string[]): string {
  for (const l of head) {
    if (l.startsWith("+++ ") && l.slice(4).trim() !== "/dev/null") return l.slice(4).trim().replace(/^b\//, "");
  }
  for (const l of head) {
    if (l.startsWith("--- ") && l.slice(4).trim() !== "/dev/null") return l.slice(4).trim().replace(/^a\//, "");
  }
  const m = /^diff --git a\/(.+) b\/(.+)$/.exec(head[0] ?? "");
  return m ? m[2] : "";
}

export function parseDiff(text: string): FileDiff[] {
  const out: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let crlfAll = true;
  let bodyLines = 0;
  const finish = () => {
    if (!cur) return;
    cur.path = pathOf(cur.head);
    cur.crlf = bodyLines > 0 && crlfAll;
    out.push(cur);
  };
  const raw = text.split("\n");
  if (raw.length && raw[raw.length - 1] === "") raw.pop();
  for (const r of raw) {
    const cr = r.endsWith("\r");
    const line = cr ? r.slice(0, -1) : r;
    if (line.startsWith("diff --git ")) {
      finish();
      cur = { path: "", head: [line], hunks: [], crlf: false, isNew: false, isDeleted: false, binary: false };
      crlfAll = true;
      bodyLines = 0;
      continue;
    }
    if (!cur) continue;
    const m = HUNK.exec(line);
    if (m) {
      cur.hunks.push({
        header: line,
        oldStart: +m[1],
        oldLines: m[2] === undefined ? 1 : +m[2],
        newStart: +m[3],
        newLines: m[4] === undefined ? 1 : +m[4],
        lines: [],
      });
      continue;
    }
    const h = cur.hunks[cur.hunks.length - 1];
    if (!h) {
      cur.head.push(line);
      if (line.startsWith("new file mode")) cur.isNew = true;
      if (line.startsWith("deleted file mode")) cur.isDeleted = true;
      if (line.startsWith("Binary files ")) cur.binary = true;
      continue;
    }
    h.lines.push(r);
    if (!line.startsWith("\\")) {
      bodyLines++;
      if (!cr) crlfAll = false;
    }
  }
  finish();
  return out;
}

/** A patch with the file's header and only the chosen hunks, for `git apply`. */
export function hunkPatch(f: FileDiff, pick: number[]): string {
  // Body lines keep their own CR, so CRLF and mixed files apply as they are.
  const hunks = pick
    .map((i) => f.hunks[i])
    .filter(Boolean)
    .map((h) => h.header + "\n" + h.lines.map((l) => l + "\n").join(""))
    .join("");
  return f.head.join("\n") + "\n" + hunks;
}

/** The new-file line range a hunk covers, at least one line. */
export function newRange(h: Hunk): [number, number] {
  return [h.newStart, h.newStart + Math.max(1, h.newLines) - 1];
}

/** Added and removed lines in a diff. */
export function countLines(files: FileDiff[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const f of files)
    for (const h of f.hunks)
      for (const l of h.lines) {
        if (l.startsWith("+")) added++;
        else if (l.startsWith("-")) removed++;
      }
  return { added, removed };
}

/** The diff as text for a model, each hunk labeled with its file and new line range, capped. */
export function promptDiff(files: FileDiff[], cap = 48_000): string {
  let out = "";
  for (const f of files) {
    if (f.binary) {
      out += `### ${f.path} (binary)\n`;
      continue;
    }
    for (const h of f.hunks) {
      const [a, b] = newRange(h);
      const block = `### ${f.path} lines ${a}-${b}${f.isNew ? " (new file)" : f.isDeleted ? " (deleted)" : ""}\n${h.lines.map((l) => l.replace(/\r$/, "")).join("\n")}\n`;
      if (out.length + block.length > cap) return out + "\n[diff cut here: too long]\n";
      out += block;
    }
  }
  return out;
}

export interface WalkStep {
  file: string;
  start: number;
  end: number;
  reason: string;
}

/**
 * Keeps the steps that point at a real hunk, clamped to it, in the agent's
 * order. Steps on files or lines the diff does not have are dropped.
 */
export function checkSteps(raw: unknown, files: FileDiff[]): WalkStep[] {
  if (!Array.isArray(raw)) return [];
  const out: WalkStep[] = [];
  for (const s of raw.slice(0, 30)) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const file = String(r.file ?? "").replace(/^[ab]\//, "").trim();
    const start = Math.floor(Number(r.start));
    const end = Math.floor(Number(r.end ?? r.start));
    const reason = String(r.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
    const f = files.find((x) => x.path === file);
    if (!f || !reason || !Number.isFinite(start)) continue;
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    const hit = f.hunks.map(newRange).find(([a, b]) => lo <= b && hi >= a);
    if (!hit) continue;
    out.push({ file, start: Math.max(lo, hit[0]), end: Math.min(hi, hit[1]), reason });
  }
  return out;
}

/** The first JSON array in a model's answer (it may wrap it in prose or a code fence). */
export function jsonArray(text: string): unknown {
  const i = text.indexOf("[");
  const j = text.lastIndexOf("]");
  if (i < 0 || j <= i) return null;
  try {
    return JSON.parse(text.slice(i, j + 1));
  } catch {
    return null;
  }
}

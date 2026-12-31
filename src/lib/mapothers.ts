// Files changed by other open sessions, and where they meet this one.

import { hasChanges } from "./review";
import type { ReviewChanges } from "./reviewapi";
import { sessionFiles } from "./mapsession";
import { titleText, type SessionMeta } from "./sessions";
import type { Item } from "./thread";

/** Another open session with changes. */
export interface Other {
  id: string;
  /** Letter on the map, "A" to "H". */
  letter: string;
  title: string;
  running: boolean;
  /** Project paths, sorted. */
  files: string[];
}
/** Changes of all sessions. `mine` null: read them from the chat. */
export interface Changed {
  mine: string[] | null;
  others: Other[];
}

export interface OthersDeps {
  list: () => SessionMeta[];
  currentId: () => string | null;
  running: (id: string) => boolean;
  /** A session's chat, if loaded. */
  items: (id: string) => readonly Item[] | undefined;
  /** `reviewApi.changes`. */
  changes: (folder: string, base: string) => Promise<ReviewChanges>;
}

/** Where a changed file meets another session. */
export interface Meeting {
  other: Other;
  /** The file changed here. */
  mine: number;
  /** Both changed it, it uses their file, or their file uses it. */
  how: "same" | "uses" | "used";
  /** The other session's files. For "same" the file itself. */
  theirs: number[];
}

/** Most sessions git is asked about. */
const MAX = 8;
const LETTERS = "ABCDEFGH";

/** Changes here ask git again. */
const sigOf = (m: SessionMeta) =>
  [m.id, m.folder, m.base, m.updatedAt, m.merged ? 1 : 0, m.changes.added, m.changes.removed, m.changes.uncommitted?.added ?? 0, m.changes.uncommitted?.removed ?? 0].join(":");

/** Has its own branch, so git knows its files. */
const hasTree = (m: SessionMeta): m is SessionMeta & { base: string } => m.worktree && !!m.branch && !!m.base;

/** Open sessions of the project, without archived, merged and multi-run ones. */
const isOpen = (m: SessionMeta, project: string) => m.project === project && !m.archived && !m.merged && m.pr?.state !== "merged" && !m.runOf && !(m.multi && !m.multi.picked);

/** Paths with "/", sorted, each once. */
const norm = (files: string[]) => [...new Set(files.map((f) => f.replace(/\\/g, "/")))].sort();

/** Reads what the sessions changed. Asks git only when something is new. */
export function createOthers(d: OthersDeps): () => Promise<Changed> {
  const known = new Map<string, { sig: string; ask: Promise<ReviewChanges | null> }>();

  // Reads of one session share one git call. Failed calls are not kept.
  const askGit = (m: SessionMeta, base: string): Promise<ReviewChanges | null> => {
    const sig = sigOf(m);
    const hit = known.get(m.id);
    if (hit?.sig === sig) return hit.ask;
    const ask: Promise<ReviewChanges | null> = Promise.resolve()
      .then(() => d.changes(m.folder, base))
      .catch(() => {
        if (known.get(m.id)?.ask === ask) known.delete(m.id);
        return null;
      });
    known.set(m.id, { sig, ask });
    return ask;
  };

  /** Files another session changed. New edits come from its chat. */
  const filesOf = async (m: SessionMeta): Promise<string[]> => {
    const live = d.running(m.id) ? [...sessionFiles(d.items(m.id) ?? [], m.folder).changed.keys()] : [];
    const c = hasTree(m) ? await askGit(m, m.base) : null;
    return norm([...(c?.files ?? []), ...live]);
  };

  return async () => {
    const list = d.list();
    const ids = new Set(list.map((m) => m.id));
    for (const id of known.keys()) if (!ids.has(id)) known.delete(id);

    const cur = list.find((m) => m.id === d.currentId());
    if (!cur) return { mine: null, others: [] };

    // Running sessions first, then the newest.
    const running = (m: SessionMeta) => d.running(m.id);
    const chosen = list
      .filter((m) => m.id !== cur.id && isOpen(m, cur.project) && (hasTree(m) ? hasChanges(m) || running(m) : running(m) && m.envType !== "ssh"))
      .sort((a, b) => Number(running(b)) - Number(running(a)) || b.updatedAt - a.updatedAt)
      .slice(0, MAX);
    if (!chosen.length) return { mine: null, others: [] };
    const mine = hasTree(cur) ? askGit(cur, cur.base).then((c) => (c ? norm(c.files) : null)) : null;

    // By creation time, so letters stay the same.
    const byAge = [...chosen].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    const files = await Promise.all(byAge.map((m) => filesOf(m)));
    const others: Other[] = [];
    byAge.forEach((m, i) => {
      if (files[i].length) others.push({ id: m.id, letter: LETTERS[i], title: titleText(m.title), running: running(m), files: files[i] });
    });
    return { mine: await mine, others };
  };
}

/** Changes when there may be something new to read. */
export function othersKey(list: SessionMeta[], currentId: string | null, running: (id: string) => boolean): string {
  return JSON.stringify([
    currentId,
    ...list.map((m) => [sigOf(m), m.project, m.title, m.createdAt, m.archived, m.runOf ?? null, m.pr?.state ?? null, !!(m.multi && !m.multi.picked), m.envType, m.worktree, m.branch, running(m.id)]),
  ]);
}

/** Places where this session's files meet other sessions. */
export function meetings(files: readonly { path: string; uses: readonly number[] }[], mine: Iterable<string>, others: readonly Other[]): Meeting[] {
  const index = new Map<string, number>();
  files.forEach((f, i) => index.set(f.path, i));

  // Lookup: which files use a file.
  const usedBy = new Map<number, number[]>();
  files.forEach((f, i) => {
    for (const j of f.uses) {
      const list = usedBy.get(j);
      if (list) list.push(i);
      else usedBy.set(j, [i]);
    }
  });

  const mineIdx = new Set<number>();
  for (const p of mine) {
    const i = index.get(p);
    if (i !== undefined) mineIdx.add(i);
  }
  const sets = others.map((o) => new Set(o.files.map((p) => index.get(p)).filter((i): i is number => i !== undefined)));

  // Keep the strongest one per file and session.
  const out: Meeting[] = [];
  for (const i of mineIdx) {
    for (const [k, other] of others.entries()) {
      const set = sets[k];
      if (set.has(i)) {
        out.push({ other, mine: i, how: "same", theirs: [i] });
        continue;
      }
      const uses = sorted(files[i].uses.filter((j) => set.has(j)));
      if (uses.length) {
        out.push({ other, mine: i, how: "uses", theirs: uses });
        continue;
      }
      const used = sorted((usedBy.get(i) ?? []).filter((j) => set.has(j)));
      if (used.length) out.push({ other, mine: i, how: "used", theirs: used });
    }
  }

  const rank = { same: 0, uses: 1, used: 2 };
  return out.sort((a, b) => {
    const pa = files[a.mine].path;
    const pb = files[b.mine].path;
    return rank[a.how] - rank[b.how] || Number(b.other.running) - Number(a.other.running) || b.theirs.length - a.theirs.length || (pa < pb ? -1 : pa > pb ? 1 : 0);
  });
}

/** Sorted numbers, each once. */
const sorted = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);

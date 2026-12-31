import { describe, expect, it } from "vitest";
import { createOthers, meetings, othersKey, type Other, type OthersDeps } from "./mapothers";
import type { ReviewChanges } from "./reviewapi";
import type { SessionMeta } from "./sessions";
import type { Item } from "./thread";

function meta(over: Partial<SessionMeta> & { id: string }): SessionMeta {
  return {
    project: "/repo",
    title: over.id,
    createdAt: 0,
    updatedAt: 0,
    envId: "wt",
    envType: "worktree",
    envName: "Worktree",
    folder: `/wt/${over.id}`,
    branch: `nova/${over.id}`,
    base: "main",
    worktree: true,
    setupDone: true,
    archived: false,
    noMemory: false,
    last: "done",
    note: "",
    changes: { added: 3, removed: 1 },
    ...over,
  } as SessionMeta;
}

const answer = (files: string[], over: Partial<ReviewChanges> = {}): ReviewChanges => ({ files, added: 1, removed: 0, merged: false, ...over });

/** A chat with one edit of `path`. */
const editOf = (path: string): Item => ({ k: "step", id: `e-${path}`, kind: "edit", target: path, state: "ok", meta: "+2 −1" });

/** Uses a fake git and counts its calls. */
function setup(
  list: SessionMeta[],
  opts: { current?: string | null; running?: string[]; items?: Record<string, Item[]>; git?: (folder: string) => Promise<ReviewChanges> } = {},
) {
  const calls: string[] = [];
  const d: OthersDeps = {
    list: () => list,
    currentId: () => (opts.current === undefined ? "me" : opts.current),
    running: (id) => (opts.running ?? []).includes(id),
    items: (id) => opts.items?.[id],
    changes: async (folder) => {
      calls.push(folder);
      return opts.git ? opts.git(folder) : answer([]);
    },
  };
  return { read: createOthers(d), calls };
}

const ids = (others: Other[]) => others.map((o) => o.id);
/** Folders asked for, without the current one (`/wt/me`). */
const forOthers = (calls: string[]) => calls.filter((f) => f !== "/wt/me");

describe("the other sessions", () => {
  it("lists the open sessions of the project that changed files, not the current one", async () => {
    const list = [
      meta({ id: "me", updatedAt: 99 }),
      meta({ id: "a" }),
      meta({ id: "elsewhere", project: "/other" }),
      meta({ id: "archived", archived: true }),
      meta({ id: "merged", merged: true }),
      meta({ id: "prmerged", pr: { state: "merged" } as SessionMeta["pr"] }),
      meta({ id: "run", runOf: "a" }),
      meta({ id: "pick", multi: { text: "", slug: "", runs: [], startedAt: 0 } }),
    ];
    const { read, calls } = setup(list, { git: async (f) => answer([`${f}/x.ts`]) });
    const out = await read();
    expect(ids(out.others)).toEqual(["a"]);
    expect(forOthers(calls)).toEqual(["/wt/a"]);
  });

  it("asks git only for sessions that changed or run, at most 8, running ones first and then the newest", async () => {
    const list = [meta({ id: "me" })];
    for (let i = 0; i < 10; i++) list.push(meta({ id: `s${i}`, createdAt: i, updatedAt: i }));
    list.push(meta({ id: "idle", updatedAt: 50, changes: { added: 0, removed: 0 } }));
    const { read, calls } = setup(list, { running: ["s0", "s1"], git: async (f) => answer([`${f}/a.ts`]) });
    const out = await read();
    expect(forOthers(calls)).toHaveLength(8);
    expect(calls).not.toContain("/wt/idle");
    expect(calls).not.toContain("/wt/s2");
    expect(calls).not.toContain("/wt/s3");
    expect(ids(out.others).sort()).toEqual(["s0", "s1", "s4", "s5", "s6", "s7", "s8", "s9"]);
  });

  it("reads a session without a worktree only while it runs, from its chat, and not over ssh", async () => {
    const list = [
      meta({ id: "me" }),
      meta({ id: "x", worktree: false, branch: null, base: null, envType: "local", changes: { added: 0, removed: 0 } }),
      meta({ id: "idle", worktree: false, branch: null, base: null, envType: "local", changes: { added: 0, removed: 0 } }),
      meta({ id: "remote", worktree: false, branch: null, base: null, envType: "ssh", changes: { added: 0, removed: 0 } }),
    ];
    const items = {
      x: [editOf("/wt/x/src/a.ts"), { k: "step", id: "r", kind: "read", target: "/wt/x/src/r.ts", state: "ok", meta: "" } as Item],
      idle: [editOf("/wt/idle/src/b.ts")],
      remote: [editOf("/wt/remote/src/c.ts")],
    } as Record<string, Item[]>;
    const { read, calls } = setup(list, { running: ["x", "remote"], items });
    const out = await read();
    expect(forOthers(calls)).toEqual([]);
    expect(out.others).toEqual([{ id: "x", letter: "A", title: "x", running: true, files: ["src/a.ts"] }]);
  });

  it("leaves out a session with nothing of its own left, merged or not", async () => {
    const list = [meta({ id: "me" }), meta({ id: "gone" }), meta({ id: "empty" }), meta({ id: "kept" })];
    const { read } = setup(list, {
      git: async (f) => (f === "/wt/gone" ? answer([], { merged: true }) : f === "/wt/empty" ? answer([]) : answer(["b.ts"])),
    });
    expect(ids((await read()).others)).toEqual(["kept"]);
  });

  it("adds what a running session has changed since git was asked, from its chat", async () => {
    const list = [meta({ id: "me" }), meta({ id: "busy" }), meta({ id: "idle" })];
    const items = { busy: [editOf("src/new.ts"), editOf("src/a.ts")], idle: [editOf("src/long-ago.ts")] };
    const { read } = setup(list, { running: ["busy"], items, git: async (f) => (f === "/wt/me" ? answer([]) : answer(["src/a.ts"])) });
    const { others } = await read();
    expect(others.map((o) => [o.id, o.files])).toEqual([
      ["busy", ["src/a.ts", "src/new.ts"]],
      ["idle", ["src/a.ts"]],
    ]);
  });

  it("leaves a failed session out this time and asks again the next time", async () => {
    const list = [meta({ id: "me" }), meta({ id: "a" })];
    let fail = true;
    const { read, calls } = setup(list, {
      git: async () => {
        if (fail) throw new Error("git is busy");
        return answer(["x.ts"]);
      },
    });
    expect((await read()).others).toEqual([]);
    fail = false;
    expect(ids((await read()).others)).toEqual(["a"]);
    expect(forOthers(calls)).toHaveLength(2);
  });

  it("keeps git's answer until the session's signature changes", async () => {
    const list = [meta({ id: "me" }), meta({ id: "a", updatedAt: 5 })];
    const { read, calls } = setup(list, { git: async () => answer(["x.ts"]) });
    await read();
    await read();
    expect(forOthers(calls)).toHaveLength(1);
    list[1] = meta({ id: "a", updatedAt: 6 });
    await read();
    expect(forOthers(calls)).toHaveLength(2);
  });

  it("shares one ask when two reads come at the same time", async () => {
    const list = [meta({ id: "me" }), meta({ id: "a" })];
    const { read, calls } = setup(list, { git: async () => answer(["x.ts"]) });
    const [one, two] = await Promise.all([read(), read()]);
    expect(forOthers(calls)).toHaveLength(1);
    expect(one.others).toEqual(two.others);
  });

  it("gives letters by creation, oldest first, and keeps them while the others change", async () => {
    const list = [meta({ id: "me" }), meta({ id: "a", createdAt: 30 }), meta({ id: "b", createdAt: 10 }), meta({ id: "c", createdAt: 20 })];
    const { read } = setup(list, { running: ["a"], git: async () => answer(["x.ts"]) });
    const first = (await read()).others.map((o) => [o.id, o.letter]);
    expect(first).toEqual([
      ["b", "A"],
      ["c", "B"],
      ["a", "C"],
    ]);
    list[1] = meta({ id: "a", createdAt: 30, updatedAt: 40 });
    const second = (await read()).others.map((o) => [o.id, o.letter]);
    expect(second).toEqual(first);
  });

  it("makes git's paths with slashes and sorted", async () => {
    const list = [meta({ id: "me" }), meta({ id: "a" })];
    const { read } = setup(list, { git: async () => answer(["src\\b.ts", "src/a.ts"]) });
    expect((await read()).others[0].files).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("names this session's own changed files, or null without a branch or when git fails", async () => {
    const list = [meta({ id: "me" }), meta({ id: "a" })];
    const ok = setup(list, { git: async () => answer(["src\\b.ts", "src/a.ts"]) });
    expect((await ok.read()).mine).toEqual(["src/a.ts", "src/b.ts"]);
    expect(ok.calls.sort()).toEqual(["/wt/a", "/wt/me"]);

    const plain = setup([meta({ id: "me", worktree: false, branch: null, base: null }), meta({ id: "a" })]);
    expect((await plain.read()).mine).toBeNull();
    expect(plain.calls).toEqual(["/wt/a"]);

    const broken = setup(list, { git: async () => Promise.reject(new Error("no")) });
    expect((await broken.read()).mine).toBeNull();
  });

  it("does not ask git at all while there is no other session to meet", async () => {
    const { read, calls } = setup([meta({ id: "me" }), meta({ id: "old", archived: true })]);
    expect(await read()).toEqual({ mine: null, others: [] });
    expect(calls).toEqual([]);
  });

  it("answers nothing when the current session is not in the list", async () => {
    const { read, calls } = setup([meta({ id: "a" })], { current: "nope" });
    expect(await read()).toEqual({ mine: null, others: [] });
    expect(calls).toEqual([]);
  });
});

describe("the key of the others", () => {
  const running = (id: string) => id === "a";

  it("is the same while nothing moves and changes when a session moves on or starts running", () => {
    const list = [meta({ id: "me" }), meta({ id: "a", updatedAt: 1 })];
    const key = othersKey(list, "me", running);
    expect(othersKey([...list], "me", running)).toBe(key);
    expect(othersKey([meta({ id: "me" }), meta({ id: "a", updatedAt: 2 })], "me", running)).not.toBe(key);
    expect(othersKey(list, "me", () => false)).not.toBe(key);
    expect(othersKey(list, "a", running)).not.toBe(key);
  });
});

describe("where the sessions meet", () => {
  // 0 a.ts uses nothing, 1 b.ts uses a, 2 c.ts, 3 d.ts uses a and c.
  const files = [
    { path: "src/a.ts", uses: [] },
    { path: "src/b.ts", uses: [0] },
    { path: "src/c.ts", uses: [] },
    { path: "src/d.ts", uses: [0, 2] },
  ];
  const other = (over: Partial<Other> & { id: string }): Other => ({ letter: "A", title: over.id, running: false, files: [], ...over });

  it("gives one entry per file and session, the strongest: same, then uses, then used", () => {
    const x = other({ id: "x", files: ["src/a.ts", "src/c.ts"] });
    const y = other({ id: "y", running: true, files: ["src/b.ts"] });
    const out = meetings(files, ["src/a.ts", "src/b.ts", "src/d.ts"], [x, y]).map((m) => [m.other.id, m.mine, m.how, m.theirs]);
    expect(out).toEqual([
      ["y", 1, "same", [1]],
      ["x", 0, "same", [0]],
      ["x", 3, "uses", [0, 2]],
      ["x", 1, "uses", [0]],
      ["y", 0, "used", [1]],
    ]);
  });

  it("puts running sessions first, then more files met, then by path", () => {
    const d = [...files, { path: "src/e.ts", uses: [0, 2] }];
    const mine = ["src/d.ts", "src/e.ts"];
    const x = other({ id: "x", files: ["src/a.ts"] });
    const w = other({ id: "w", files: ["src/a.ts", "src/c.ts"] });
    const z = other({ id: "z", running: true, files: ["src/a.ts"] });
    const out = meetings(d, mine, [x, w, z]).map((m) => [m.other.id, d[m.mine].path, m.how]);
    expect(out).toEqual([
      ["z", "src/d.ts", "uses"],
      ["z", "src/e.ts", "uses"],
      ["w", "src/d.ts", "uses"],
      ["w", "src/e.ts", "uses"],
      ["x", "src/d.ts", "uses"],
      ["x", "src/e.ts", "uses"],
    ]);
  });

  it("counts paths outside the files for nothing", () => {
    const x = other({ id: "x", files: ["src/gone.ts"] });
    expect(meetings(files, ["src/nope.ts"], [x])).toEqual([]);
  });

  it("handles 5,000 files, 300 of mine and 8 sessions of 300 files in under 50 ms", () => {
    let seed = 1;
    const rnd = (n: number) => {
      seed = (seed * 16807) % 2147483647;
      return seed % n;
    };
    const big = Array.from({ length: 5000 }, (_, i) => ({ path: `src/f${i}.ts`, uses: Array.from({ length: 6 }, () => rnd(5000)) }));
    const mine = big.slice(0, 300).map((f) => f.path);
    const others = Array.from({ length: 8 }, (_, k) => ({
      id: `s${k}`,
      letter: "ABCDEFGH"[k],
      title: `s${k}`,
      running: k < 2,
      files: Array.from({ length: 300 }, () => big[rnd(5000)].path),
    }));
    const t0 = performance.now();
    meetings(big, mine, others);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

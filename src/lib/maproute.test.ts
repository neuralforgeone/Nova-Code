import { describe, expect, it } from "vitest";
import type { StepDetail, SubLine } from "../../sidecar/protocol.ts";
import type { Item } from "./thread";
import { sessionFiles } from "./mapsession";
import { filesAfter, routeOf, walked, type Stop } from "./maproute";

const ROOT = "/home/ada/proj";

type StepItem = Extract<Item, { k: "step" }>;
const step = (id: string, kind: StepItem["kind"], state: StepItem["state"], extra: Partial<StepItem> = {}): Item => ({ k: "step", id, kind, target: "src/a.ts", state, meta: "", ...extra });
const user = (id: string, atts: string[] = [], extra: { steered?: boolean } = {}): Item => ({ k: "user", id, text: id, atts, ...extra });
const ids = (s: Set<string>) => [...s].sort();
const entries = (m: Map<string, [number, number]>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
const shape = (s: Stop) => [s.kind, s.target, s.path, s.state, s.times, s.lines];
const stop = (over: Partial<Stop>): Stop => ({ kind: "read", target: "", path: null, state: "ok", times: 1, lines: [0, 0], ...over });

// Three turns. Turn 2 is the last one that touched project files.
const DIFF: StepDetail = { kind: "diff", path: "src/b.ts", lines: [], added: 4, removed: 1, created: false };
const CHAT: Item[] = [
  user("fix it", ["src/a.ts"]),
  step("r1", "read", "ok", { target: "src/a.ts" }),
  step("e1", "edit", "ok", { target: "src/a.ts", meta: "+2 −1" }),
  step("r2", "read", "ok", { target: "/elsewhere/x.ts" }),
  user("more"),
  step("m1", "map", "ok", { target: "1 file", detail: { kind: "text", text: "src/d.ts (3 lines)\nMore files that may fit, best first: src/z.ts (2 lines)" } }),
  user("also", [], { steered: true }),
  step("t1", "run", "ok", { target: "pnpm test", meta: "1 passed" }),
  step("t2", "run", "ok", { target: "pnpm lint", meta: "ok" }),
  step("e2", "edit", "ok", { target: "src/b.ts", detail: DIFF, meta: "+4 −1" }),
  step("e3", "edit", "ok", { target: "src/b.ts", meta: "+2" }),
  step("r3", "read", "ok", { target: "src/b.ts" }),
  step("r4", "read", "ok", { target: "/elsewhere/y.ts" }),
  step("ag", "agent", "ok", {
    target: "explore",
    log: [
      { id: "l1", k: "step", kind: "read", target: "src/c.ts", state: "ok", meta: "" },
      { id: "l2", k: "text", text: "looking" },
      { id: "l3", k: "step", kind: "grep", target: "x", state: "ok", meta: "2 matches" },
      { id: "l4", k: "step", kind: "glob", target: "*.ts", state: "ok", meta: "4 files" },
      { id: "l5", k: "step", kind: "edit", target: "src/a.ts", state: "ok", meta: "+3" },
    ] satisfies SubLine[],
  }),
  step("b1", "browse", "ok", { target: "example.com" }),
  step("x1", "edit", "fail", { target: "src/x.ts", meta: "+5" }),
  { k: "goalturn", id: "g1", text: "keep going" },
  step("t3", "run", "ok", { target: "pnpm test", meta: "1 passed" }),
  step("r5", "read", "ok", { target: "/elsewhere/z.ts" }),
];
const TURN2_END = CHAT.findIndex((i) => i.k === "goalturn");

describe("the agent's route through the files", () => {
  const route = routeOf(CHAT, ROOT);

  it("is the last turn with a file of the project, its steps as stops, in a row merged", () => {
    expect(route.stops.map(shape)).toEqual([
      ["run", "pnpm lint", null, "ok", 2, [0, 0]],
      ["edit", "src/b.ts", "src/b.ts", "ok", 2, [6, 1]],
      ["read", "src/b.ts", "src/b.ts", "ok", 1, [0, 0]],
      ["read", "/elsewhere/y.ts", null, "ok", 1, [0, 0]],
      ["read", "src/c.ts", "src/c.ts", "ok", 1, [0, 0]],
      ["glob", "*.ts", null, "ok", 2, [0, 0]],
      ["edit", "src/a.ts", "src/a.ts", "ok", 1, [3, 0]],
      ["edit", "src/x.ts", "src/x.ts", "fail", 1, [0, 0]],
    ]);
  });

  it("knows what the agent had done before the route: the told files of the turn too", () => {
    expect(ids(route.before.told)).toEqual(["src/a.ts", "src/d.ts"]);
    expect(ids(route.before.opened)).toEqual(["src/a.ts"]);
    expect(entries(route.before.changed)).toEqual([["src/a.ts", [2, 1]]]);
    expect(route.before.last).toBe("src/a.ts");
  });

  it("has after its last stop the same as sessionFiles of all items up to the end of that turn", () => {
    const all = filesAfter(route, route.stops.length);
    const want = sessionFiles(CHAT.slice(0, TURN2_END), ROOT);
    expect(ids(all.told)).toEqual(ids(want.told));
    expect(ids(all.opened)).toEqual(ids(want.opened));
    expect(entries(all.changed)).toEqual(entries(want.changed));
    expect(all.last).toBe(want.last);
    expect(ids(all.opened)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(entries(all.changed)).toEqual([
      ["src/a.ts", [5, 1]],
      ["src/b.ts", [6, 1]],
    ]);
  });

  it("knows whether it is the chat's newest turn", () => {
    expect(route.newest).toBe(false);
    expect(routeOf(CHAT.slice(0, TURN2_END), ROOT).newest).toBe(true);
    expect(routeOf([user("hi")], ROOT).newest).toBe(false);
  });

  it("has at the start only what was before the route", () => {
    const at0 = filesAfter(route, 0);
    expect(ids(at0.told)).toEqual(["src/a.ts", "src/d.ts"]);
    expect(ids(at0.opened)).toEqual(["src/a.ts"]);
    expect(entries(at0.changed)).toEqual([["src/a.ts", [2, 1]]]);
    expect(at0.last).toBe("src/a.ts");
  });

  it("counts a failed edit as neither opened nor changed, but its file is the last", () => {
    const all = filesAfter(route, route.stops.length);
    expect(all.opened.has("src/x.ts")).toBe(false);
    expect(all.changed.has("src/x.ts")).toBe(false);
    expect(all.last).toBe("src/x.ts");
  });

  it("has the files at a stop in the middle of the route", () => {
    const mid = filesAfter(route, 2);
    expect(ids(mid.opened)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(entries(mid.changed)).toEqual([
      ["src/a.ts", [2, 1]],
      ["src/b.ts", [6, 1]],
    ]);
    expect(mid.last).toBe("src/b.ts");
  });

  it("does not change the route when it is read again", () => {
    filesAfter(route, route.stops.length);
    expect(ids(filesAfter(route, route.stops.length).opened)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(route.before.opened.size).toBe(1);
  });

  it("walks the files in order, each one once in a row", () => {
    expect(walked(route.stops)).toEqual(["src/b.ts", "src/c.ts", "src/a.ts", "src/x.ts"]);
    const reads = [stop({ target: "src/a.ts", path: "src/a.ts" }), stop({ kind: "grep", target: "x" }), stop({ target: "src/a.ts", path: "src/a.ts" }), stop({ target: "src/b.ts", path: "src/b.ts" })];
    expect(walked(reads)).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("the route's turn", () => {
  it("is not split by a steered message, and a turn with only files outside the project is no route", () => {
    const r = routeOf([user("one", ["src/a.ts"]), step("r", "read", "ok", { target: "src/a.ts" }), user("two", [], { steered: true }), step("e", "edit", "ok", { target: "src/a.ts", meta: "+1" })], ROOT);
    expect(r.stops.map((s) => s.kind)).toEqual(["read", "edit"]);
    expect(r.before.opened.size).toBe(0);
    const back = routeOf([user("one"), step("r", "read", "ok", { target: "src/a.ts" }), user("two"), step("y", "read", "ok", { target: "/elsewhere/y.ts" })], ROOT);
    expect(back.stops.map((s) => s.target)).toEqual(["src/a.ts"]);
  });

  it("begins with the first items of a restored chat, which have no message before them", () => {
    const r = routeOf([step("r", "read", "ok", { target: "src/a.ts" }), user("next"), step("t", "run", "ok", { target: "pnpm test" })], ROOT);
    expect(r.stops.map((s) => s.target)).toEqual(["src/a.ts"]);
    expect(r.before.opened.size).toBe(0);
  });

  it("is none when no turn touches a project file: no stops, and before holds everything", () => {
    const items: Item[] = [user("hi", ["src/a.ts"]), step("t", "run", "ok", { target: "pnpm test" })];
    const r = routeOf(items, ROOT);
    expect(r.stops).toEqual([]);
    expect(ids(r.before.told)).toEqual(["src/a.ts"]);
    expect(r.before.opened.size).toBe(0);
    expect(routeOf([], ROOT).stops).toEqual([]);
  });

  it("keeps a failed step apart from an ok one on the same file, so its sign shows", () => {
    const r = routeOf([user("x"), step("e1", "edit", "ok", { target: "src/a.ts", meta: "+1" }), step("e2", "edit", "fail", { target: "src/a.ts", meta: "+4" })], ROOT);
    expect(r.stops.map(shape)).toEqual([
      ["edit", "src/a.ts", "src/a.ts", "ok", 1, [1, 0]],
      ["edit", "src/a.ts", "src/a.ts", "fail", 1, [0, 0]],
    ]);
  });

  it("looks only at the last turns of a long chat", () => {
    let reads = 0;
    const step = (i: number) =>
      ({
        k: "step",
        id: `s${i}`,
        kind: "read",
        get target() {
          reads++;
          return `src/f${i}.ts`;
        },
        state: "ok",
        meta: "",
      }) as unknown as Item;
    const user = (i: number) => ({ k: "user", id: `u${i}`, text: "go", atts: [] }) as Item;
    const items = Array.from({ length: 2000 }, (_, i) => (i % 100 ? step(i) : user(i)));
    routeOf(items, "C:/keep2");
    reads = 0;
    expect(routeOf([...items, step(2000)], "C:/keep2").stops).toHaveLength(100);
    expect(reads).toBeLessThan(400);
  });
});

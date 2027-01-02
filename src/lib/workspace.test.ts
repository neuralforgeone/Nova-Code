import { describe, expect, it, vi } from "vitest";
import { redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { barField } from "../editor/changeBars";
import { jumpField } from "../editor/jump";
import { createEditorState } from "../editor/setup";
import { browserApi, type FsChanges, type WorkspaceApi } from "./ipc";
import { createWorkspace, minimalChange, type Clash } from "./workspace";

const FILES: Record<string, string> = {
  "src/main.rs": "fn main() {\r\n    println!(\"hi\");\r\n}\r\n",
  "src/lib.rs": Array.from({ length: 50 }, (_, i) => `// line ${i + 1}`).join("\n"),
  "notes.md": "# notes\n",
};
const HEAD: Record<string, string> = { "src/main.rs": "fn main() {\n}\n", "src/lib.rs": FILES["src/lib.rs"] };

function fakeApi(): WorkspaceApi & { disk: Record<string, string>; emit: (c: FsChanges) => void } {
  const disk = { ...FILES };
  let cb: (c: FsChanges) => void = () => {};
  return {
    ...browserApi,
    disk,
    emit: (c) => cb(c),
    openProject: async (root) => ({ root, name: "proj", repo: true, branch: "main", watching: true }),
    listDir: async (rel) =>
      rel === ""
        ? [
            { name: "src", path: "src", dir: true },
            { name: "notes.md", path: "notes.md", dir: false },
          ]
        : [],
    readFile: async (rel) => {
      if (!(rel in disk)) throw new Error(`could not read ${rel}: no such file (os error 2)`);
      return { text: disk[rel], eol: disk[rel].includes("\r\n") ? "\r\n" : "\n", bom: false };
    },
    writeFile: async (rel, text, eol) => {
      disk[rel] = eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
    },
    headText: async (rel) => HEAD[rel] ?? null,
    status: async () => ({ repo: true, branch: "main", files: [] }),
    onChanged: async (f) => {
      cb = f;
      return () => {};
    },
  };
}

async function setup() {
  const api = fakeApi();
  const errors: string[] = [];
  /** Answers to "both changed the same lines", and the files it was asked for. */
  const answers: Clash[] = [];
  const asked: string[] = [];
  const ws = createWorkspace({ api, makeState: createEditorState, onError: (m) => errors.push(m), onClash: async (p) => (asked.push(p), answers.shift() ?? "cancel") });
  await ws.openProject("/proj");
  await ws.listen();
  return { api, ws, errors, answers, asked };
}

describe("workspace openAt", () => {
  it("opens the file in a tab, selects the line and marks it for the flash", async () => {
    const { ws } = await setup();
    expect(await ws.openAt("src/lib.rs", 30)).toBe(true);
    expect(ws.tabs().active).toBe("file:src/lib.rs");
    const st = ws.doc("src/lib.rs")!.state;
    expect(st.doc.lineAt(st.selection.main.head).number).toBe(30);
    expect(st.field(jumpField).line).toBe(30);
    expect(ws.reveal()).toBeNull();
  });

  it("clamps the line and reuses the open tab", async () => {
    const { ws } = await setup();
    await ws.openAt("src/lib.rs", 2);
    await ws.openFile("notes.md");
    await ws.openAt("src/lib.rs", 999);
    expect(ws.tabs().tabs.filter((t) => t.path === "src/lib.rs")).toHaveLength(1);
    expect(ws.doc("src/lib.rs")!.state.field(jumpField).line).toBe(50);
  });

  it("reports files that cannot be opened instead of throwing", async () => {
    const { ws, errors } = await setup();
    expect(await ws.openAt("missing.rs", 1)).toBe(false);
    expect(errors[0]).toMatch(/no such file/);
    expect(ws.tabs().tabs).toHaveLength(0);
  });

  it("waits for a view to show the file before consuming the reveal", async () => {
    const { ws } = await setup();
    const dispatched: unknown[] = [];
    // A stand-in view that currently shows another document.
    const view = { dispatch: (s: unknown) => dispatched.push(s), focus: vi.fn() } as never;
    await ws.openFile("notes.md");
    ws.attachView(view, "notes.md");
    await ws.openAt("src/lib.rs", 10);
    expect(ws.reveal()?.line).toBe(10);
    expect(dispatched).toHaveLength(0);
    // The editor switches to the file and announces it: the reveal goes through the view.
    ws.attachView(view, "src/lib.rs");
    expect(dispatched).toHaveLength(1);
    expect(ws.reveal()).toBeNull();
  });
});

describe("workspace map tab", () => {
  it("opens one map tab and focuses it when it is opened again", async () => {
    const { ws } = await setup();
    await ws.openFile("notes.md");
    ws.openMap();
    ws.openMap();
    expect(ws.tabs().tabs.map((t) => t.id)).toEqual(["file:notes.md", "map:map"]);
    expect(ws.tabs().active).toBe("map:map");
  });
});

describe("workspace tab restore", () => {
  it("reopens saved tabs in order, skips missing files, restores cursor and active tab", async () => {
    const { ws } = await setup();
    const n = await ws.restoreSession({
      tabs: [
        { kind: "file", path: "src/lib.rs" },
        { kind: "file", path: "deleted.rs" },
        { kind: "diff", path: "src/main.rs" },
        { kind: "diff", path: "gone-and-clean.rs" },
        { kind: "file", path: "notes.md" },
      ],
      active: 2,
      lines: { "src/lib.rs": 33, "deleted.rs": 5 },
    });
    expect(n).toBe(3);
    expect(ws.tabs().tabs.map((t) => t.id)).toEqual(["file:src/lib.rs", "diff:src/main.rs", "file:notes.md"]);
    expect(ws.tabs().active).toBe("diff:src/main.rs");
    expect(ws.cursorLine("src/lib.rs")).toBe(33);
    expect(ws.cursorLine("notes.md")).toBe(1);
  });

  it("clamps a saved line past the end of a file that got shorter", async () => {
    const { ws } = await setup();
    await ws.restoreSession({ tabs: [{ kind: "file", path: "notes.md" }], active: 0, lines: { "notes.md": 500 } });
    expect(ws.cursorLine("notes.md")).toBe(2);
    expect(ws.tabs().active).toBe("file:notes.md");
  });
});

describe("workspace documents", () => {
  it("compares against HEAD with line endings normalized and saves with the file's EOL", async () => {
    const { ws, api } = await setup();
    await ws.openFile("src/main.rs");
    const d = ws.doc("src/main.rs")!;
    // Only the println line is new relative to HEAD.
    expect([...d.state.field(barField).marks.added]).toEqual([2]);
    const st = d.state.update({ changes: { from: 0, insert: "// x\n" } }).state;
    ws.viewUpdated("src/main.rs", st, true);
    expect(ws.isDirty("src/main.rs")).toBe(true);
    expect(await ws.save("src/main.rs")).toBe(true);
    expect(ws.isDirty("src/main.rs")).toBe(false);
    expect(api.disk["src/main.rs"]).toBe("// x\r\nfn main() {\r\n    println!(\"hi\");\r\n}\r\n");
  });

  it("reloads a clean file changed on disk and leaves unsaved edits alone", async () => {
    const { ws, api } = await setup();
    await ws.openFile("notes.md");
    api.disk["notes.md"] = "# notes\nmore\n";
    api.emit({ root: "/proj", paths: ["notes.md"], git: false, rescan: false });
    await vi.waitFor(() => expect(ws.docText("notes.md")).toBe("# notes\nmore\n"));
    expect(ws.isDirty("notes.md")).toBe(false);

    const st = ws.doc("notes.md")!.state;
    ws.viewUpdated("notes.md", st.update({ changes: { from: 0, insert: "!" } }).state, true);
    api.disk["notes.md"] = "changed elsewhere\n";
    await ws.onChanged({ root: "/proj", paths: ["notes.md"], git: false, rescan: false });
    expect(ws.docText("notes.md")).toBe("!# notes\nmore\n");
  });

  const LINES = "src/lib.rs";
  const lines = (edit: Record<number, string>) => Array.from({ length: 50 }, (_, i) => edit[i + 1] ?? `// line ${i + 1}`).join("\n");
  /** Types `text` in place of line `n`. */
  const type = (ws: Awaited<ReturnType<typeof setup>>["ws"], n: number, text: string) => {
    const st = ws.doc(LINES)!.state;
    const l = st.doc.line(n);
    ws.viewUpdated(LINES, st.update({ changes: { from: l.from, to: l.to, insert: text } }).state, true);
  };
  const textOf = (ws: Awaited<ReturnType<typeof setup>>["ws"]) => ws.doc(LINES)!.state.doc.toString();

  it("brings an agent's change into a file with unsaved edits, and saves both", async () => {
    const { api, ws, asked } = await setup();
    await ws.openFile(LINES);
    type(ws, 5, "mine\nand more");
    api.disk[LINES] = lines({ 2: "", 40: "agent", 50: "last, by the agent" });
    api.emit({ root: "/proj", paths: [LINES], git: false, rescan: false });
    await vi.waitFor(() => expect(textOf(ws)).toBe(lines({ 2: "", 5: "mine\nand more", 40: "agent", 50: "last, by the agent" })));
    expect(ws.tabs().tabs[0].dirty).toBe(true);
    // Undo takes back the user's own typing and nothing of the agent's.
    const d = ws.doc(LINES)!;
    undo({ state: d.state, dispatch: (tr) => void (d.state = tr.state) });
    expect(textOf(ws)).toBe(api.disk[LINES]);
    redo({ state: d.state, dispatch: (tr) => void (d.state = tr.state) });
    expect(await ws.save(LINES)).toBe(true);
    expect(api.disk[LINES]).toBe(lines({ 2: "", 5: "mine\nand more", 40: "agent", 50: "last, by the agent" }));
    expect(ws.tabs().tabs[0].dirty).toBe(false);
    expect(asked).toEqual([]);
  });

  it("looks at the disk again when saving: the watcher can be late or off", async () => {
    const { api, ws } = await setup();
    await ws.openFile(LINES);
    type(ws, 5, "mine");
    api.disk[LINES] = lines({ 30: "agent" });
    expect(await ws.save(LINES)).toBe(true);
    expect(api.disk[LINES]).toBe(lines({ 5: "mine", 30: "agent" }));
  });

  it("asks before saving over a change in the same lines", async () => {
    const { api, ws, answers, asked } = await setup();
    await ws.openFile(LINES);
    type(ws, 5, "mine");
    const agents = lines({ 5: "agent" });
    api.disk[LINES] = agents;
    api.emit({ root: "/proj", paths: [LINES], git: false, rescan: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(textOf(ws)).toBe(lines({ 5: "mine" }));
    expect(await ws.save(LINES)).toBe(false);
    expect(asked).toEqual([LINES]);
    expect(api.disk[LINES]).toBe(agents);
    answers.push("disk");
    expect(await ws.save(LINES)).toBe(true);
    expect(textOf(ws)).toBe(agents);
    expect(ws.tabs().tabs[0].dirty).toBe(false);
    type(ws, 5, "mine");
    api.disk[LINES] = lines({ 5: "agent again" });
    answers.push("mine");
    expect(await ws.save(LINES)).toBe(true);
    expect(api.disk[LINES]).toBe(lines({ 5: "mine" }));
    // Nothing is asked when the file is gone, or already holds the same text.
    type(ws, 6, "six");
    delete api.disk[LINES];
    expect(await ws.save(LINES)).toBe(true);
    type(ws, 7, "seven");
    api.disk[LINES] = lines({ 5: "mine", 6: "six", 7: "seven" });
    expect(await ws.save(LINES)).toBe(true);
    expect(asked).toHaveLength(3);
  });

  it("ignores watcher batches from a previous project", async () => {
    const { ws, api } = await setup();
    await ws.openFile("notes.md");
    api.disk["notes.md"] = "x\n";
    await ws.onChanged({ root: "/other", paths: ["notes.md"], git: false, rescan: false });
    expect(ws.docText("notes.md")).toBe("# notes\n");
  });

  it("minimalChange keeps the shared start and end", () => {
    expect(minimalChange("abcXdef", "abcYYdef")).toEqual({ from: 3, to: 4, insert: "YY" });
    expect(minimalChange("same", "same")).toEqual({ from: 4, to: 4, insert: "" });
    const s = EditorState.create({ doc: "hello world" });
    expect(s.update({ changes: minimalChange("hello world", "hello brave world") }).state.doc.toString()).toBe("hello brave world");
  });
});

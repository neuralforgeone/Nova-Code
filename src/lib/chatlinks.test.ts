// Tests where clicks in a reply go.

import { afterEach, describe, expect, it, vi } from "vitest";
import { linkHost } from "../components/chat/links";
import type { AppState } from "../state";
import { knownName, whereTo } from "./chatlinks";
import type { Target } from "./linktext";
import { pathApi } from "./pathmenu";
import { toastState } from "./toast";

const ROOT = "C:\\work\\nova";
const FILES = ["src/state.ts", "src/lib/chat.ts", "docs/chat.ts", "src/lib/deep/chat.ts", "src/components/map/MapView.tsx", "public/logo.png", "package.json"];
const to = (kind: Target["kind"], value: string, root: string | null = ROOT) => whereTo({ kind, value }, root, FILES);

describe("a click on a path", () => {
  it("opens a project file in the editor, at its line", () => {
    expect(to("path", "src/state.ts")).toEqual({ do: "edit", path: "src/state.ts", line: 1 });
    expect(to("path", "src/state.ts:40")).toEqual({ do: "edit", path: "src/state.ts", line: 40 });
    expect(to("path", "src/state.ts:40-52")).toEqual({ do: "edit", path: "src/state.ts", line: 40 });
    expect(to("path", "src/state.ts:40:7")).toEqual({ do: "edit", path: "src/state.ts", line: 40 });
    expect(to("abs", "C:/Work/nova/src/state.ts:3")).toEqual({ do: "edit", path: "src/state.ts", line: 3 });
  });

  it("finds a file by the end of its path", () => {
    expect(to("path", "map/MapView.tsx:774")).toEqual({ do: "edit", path: "src/components/map/MapView.tsx", line: 774 });
    // Several fit: take the one closest to the top.
    expect(to("path", "lib/chat.ts")).toMatchObject({ path: "src/lib/chat.ts" });
  });

  it("tries a file the list does not have yet: the agent may just have made it", () => {
    expect(to("path", "src/brand/new-file.ts")).toEqual({ do: "edit", path: "src/brand/new-file.ts", line: 1 });
  });

  it("knows a file attached with @, and git's a/ and b/", () => {
    expect(to("path", "@src/state.ts")).toEqual({ do: "edit", path: "src/state.ts", line: 1 });
    expect(to("path", "b/src/state.ts:3")).toEqual({ do: "edit", path: "src/state.ts", line: 3 });
    expect(to("path", "@scope/pkg/index.js")).toMatchObject({ path: "@scope/pkg/index.js" });
  });

  it("shows a picture, and a folder or a file elsewhere in its folder", () => {
    expect(to("path", "public/logo.png")).toEqual({ do: "picture", path: "C:\\work\\nova\\public\\logo.png" });
    expect(to("abs", "C:\\Users\\ada\\shot 1.PNG")).toEqual({ do: "picture", path: "C:\\Users\\ada\\shot 1.PNG" });
    expect(to("path", "src/lib/")).toEqual({ do: "reveal", path: "C:\\work\\nova\\src\\lib" });
    expect(to("path", "src/lib")).toEqual({ do: "reveal", path: "C:\\work\\nova\\src\\lib" });
    expect(to("abs", "C:\\Users\\ada\\Desktop\\setup.exe")).toEqual({ do: "reveal", path: "C:\\Users\\ada\\Desktop\\setup.exe" });
    expect(to("abs", "C:\\work\\nova")).toEqual({ do: "reveal", path: "C:\\work\\nova" });
  });

  it("does nothing with a project path when there is no project", () => {
    expect(to("path", "src/state.ts", null)).toBeNull();
    expect(to("abs", "C:\\x\\a.txt", null)).toEqual({ do: "reveal", path: "C:\\x\\a.txt" });
  });
});

describe("a project file in the editor", () => {
  afterEach(() => vi.restoreAllMocks());
  const click = async (refusal?: string, open = ROOT) => {
    const did: string[] = [];
    vi.spyOn(pathApi, "reveal").mockImplementation(async (p) => void did.push(`folder ${p}`));
    const ws = {
      project: () => ({ root: open }),
      openFile: async () => {
        if (refusal) throw new Error(refusal);
      },
      openAt: async (p: string, line: number) => void did.push(`${p}:${line}`),
    };
    const app = { ws, chatFocus: () => true, setChatFocus: () => did.push("chat back to its size") };
    linkHost(app as unknown as AppState, () => ROOT, () => FILES).edit("docs/report.pdf", 4);
    await new Promise((r) => setTimeout(r));
    return did;
  };

  it("opens, with an expanded chat out of the way", async () => {
    expect(await click()).toEqual(["chat back to its size", "docs/report.pdf:4"]);
  });

  it("is the file of its own folder, whatever project is open: a run in the compare view has another one", async () => {
    expect(await click(undefined, "D:\\else")).toEqual(["folder C:\\work\\nova\\docs\\report.pdf"]);
    expect(await click(undefined, "C:/work")).toEqual(["chat back to its size", "nova/docs/report.pdf:4"]);
  });

  it("is shown in its folder when the editor cannot show it", async () => {
    for (const why of ["binary file", "not a UTF-8 text file", "file is too large to edit (12 MB)"]) expect(await click(why), why).toEqual(["folder C:\\work\\nova\\docs\\report.pdf"]);
  });

  it("is said to be missing when it is, and the chat stays as it is", async () => {
    expect(await click("could not read docs/report.pdf: x (os error 2)")).toEqual([]);
    expect(toastState.message()).toBe("That file or folder does not exist.");
  });
});

describe("a click on an address", () => {
  it("opens this computer's pages in NovaCode and all others in the user's own browser", () => {
    expect(to("href", "http://localhost:5173/login")).toEqual({ do: "page", url: "http://localhost:5173/login", inside: true });
    expect(to("href", "http://127.0.0.1:3000")).toMatchObject({ inside: true });
    expect(to("href", "https://github.com/a/b")).toEqual({ do: "page", url: "https://github.com/a/b", inside: false });
  });
});

describe("a file named without its folder", () => {
  it("is found when the project has one of that name", () => {
    expect(knownName("MapView.tsx", FILES)).toBe("src/components/map/MapView.tsx");
    expect(knownName("MapView.tsx:774", FILES)).toBe("src/components/map/MapView.tsx:774");
    expect(knownName("package.json", FILES)).toBe("package.json");
    expect(knownName("state.ts", FILES)).toBe("src/state.ts");
  });

  it("is left alone when it is something else", () => {
    for (const s of ["Math.max", "e.target", "pnpm test", "chat", "app.state", "", "a/b.ts"]) expect(knownName(s, FILES), s).toBeNull();
    // Three files have this name, so do not guess.
    expect(knownName("chat.ts", FILES)).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTextAction, type TextMenuState } from "./textmenu";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: (...a: unknown[]) => invoke(...a) }));

describe("Paste in the right-click menu", () => {
  const readText = vi.fn(async () => "from the clipboard");
  const execCommand = vi.fn();
  const focus = vi.fn();
  const field = { x: 0, y: 0, kind: "field", el: { focus }, canCut: false, canCopy: false } as unknown as TextMenuState;
  const on = (platform: string) => {
    vi.stubGlobal("navigator", { platform, userAgent: "", clipboard: { readText } });
    vi.stubGlobal("document", { execCommand });
    vi.stubGlobal("HTMLInputElement", class {});
    vi.stubGlobal("HTMLTextAreaElement", class {});
  };
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("lets macOS paste, so the page never reads the clipboard", async () => {
    on("MacIntel");
    invoke.mockResolvedValue(true);
    await runTextAction(field, "paste");
    expect(focus).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("paste_native");
    expect(readText).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("pastes from the page when macOS did not, and on other systems", async () => {
    on("MacIntel");
    invoke.mockResolvedValue(false);
    await runTextAction(field, "paste");
    expect(execCommand).toHaveBeenLastCalledWith("insertText", false, "from the clipboard");
    invoke.mockClear();
    on("Win32");
    await runTextAction(field, "paste");
    expect(invoke).not.toHaveBeenCalled();
    expect(execCommand).toHaveBeenCalledTimes(2);
  });

  it("copies and selects in a terminal through its host element", async () => {
    on("Win32");
    const seen: string[] = [];
    const el = { dispatchEvent: (e: Event) => void seen.push(e.type), querySelector: () => null };
    for (const a of ["copy", "selectAll", "paste"] as const) await runTextAction({ ...field, kind: "terminal", el } as unknown as TextMenuState, a);
    expect(seen).toEqual(["nova-copy", "nova-selectall", "nova-paste"]);
  });

  it("gives a terminal's paste to its text area", async () => {
    on("MacIntel");
    invoke.mockResolvedValue(true);
    const querySelector = vi.fn(() => ({ focus }));
    await runTextAction({ ...field, kind: "terminal", el: { querySelector } } as unknown as TextMenuState, "paste");
    expect(querySelector).toHaveBeenCalledWith(".xterm-helper-textarea");
    expect(focus).toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });
});

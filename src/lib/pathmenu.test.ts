// Paths in the chat: which inline code is a full path, and how project paths map to full ones.

import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";
import { absOf, isAbsPath, relOf, splitLine } from "./pathmenu";

describe("paths in the chat", () => {
  it("knows a full path from a command or a project path", () => {
    expect(isAbsPath("C:\\Users\\ada\\Downloads\\NovaCode_0.1.2_x64-setup.exe")).toBe(true);
    expect(isAbsPath("C:/Users/ada/My Files/a.txt")).toBe(true);
    expect(isAbsPath("\\\\server\\share\\a.txt")).toBe(true);
    expect(isAbsPath("/home/ada/project/a.ts")).toBe(true);
    expect(isAbsPath("~/notes/todo.md")).toBe(true);
    // A slash command, a project path, a command and a URL path are not.
    expect(isAbsPath("/compact")).toBe(false);
    expect(isAbsPath("src/lib/a.ts")).toBe(false);
    expect(isAbsPath("git push --force")).toBe(false);
    expect(isAbsPath("C:\\a|b")).toBe(false);
  });

  it("takes spaces in a Unix path, but not a command that starts with one", () => {
    // Every session's folder on a Mac is under "Application Support".
    expect(isAbsPath("/Users/ada/Library/Application Support/dev.novacode.app/wt/c9/build/tab-dark.png")).toBe(true);
    expect(isAbsPath("~/Library/Application Support/x.json")).toBe(true);
    expect(isAbsPath("~/My Files/a.txt")).toBe(true);
    expect(isAbsPath("/Users/ada/Foo - Bar/a.txt")).toBe(true);
    // macOS puts a narrow no-break space before AM/PM in a screenshot's name.
    expect(isAbsPath("/Users/ada/Desktop/Screenshot 2026-12-27 at 3.32.11\u202fPM.png")).toBe(true);
    expect(isAbsPath("/plugin install a/b")).toBe(false);
    expect(isAbsPath("/usr/bin/git push --force")).toBe(false);
    expect(isAbsPath("/bin/ls -la /tmp")).toBe(false);
    expect(renderMarkdown("- `/Users/ada/Application Support/a.png`")).toContain('data-abs="/Users/ada/Application Support/a.png"');
  });

  it("marks full paths in replies so they can be clicked", () => {
    const html = renderMarkdown("Installer: `C:\\Users\\ada\\Desktop\\x.exe` and `src/a.ts:12` and `pnpm test`");
    expect(html).toContain('<code class="path" data-abs="C:\\Users\\ada\\Desktop\\x.exe">');
    expect(html).toContain('<code class="path" data-path="src/a.ts:12">');
    expect(html).toContain("<code>pnpm test</code>");
  });

  it("turns project paths into full ones and back, Windows paths without case", () => {
    expect(absOf("C:\\work\\nova", "src/lib/a.ts")).toBe("C:\\work\\nova\\src\\lib\\a.ts");
    expect(absOf("/home/ada/nova/", "src/a.ts")).toBe("/home/ada/nova/src/a.ts");
    expect(relOf("C:\\Work\\Nova", "c:/work/nova/src/a.ts")).toBe("src/a.ts");
    expect(relOf("C:\\work\\nova", "C:\\work\\novacode\\a.ts")).toBeNull();
    expect(relOf("/home/ada/nova", "/home/ada/Nova/a.ts")).toBeNull();
    expect(relOf(null, "C:\\a.ts")).toBeNull();
  });

  it("takes a line number off the end, never a drive letter", () => {
    expect(splitLine("src/a.ts:12")).toEqual({ path: "src/a.ts", line: 12 });
    expect(splitLine("C:\\x\\a.ts:7")).toEqual({ path: "C:\\x\\a.ts", line: 7 });
    expect(splitLine("C:\\x\\a.ts")).toEqual({ path: "C:\\x\\a.ts", line: 1 });
  });
});

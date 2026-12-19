import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "./i18n";
import { commands, programs, runLabel, shortCommand, testCounts } from "./runlabel";

afterEach(() => setLang("en"));

describe("command lines", () => {
  it("split at chains and drop leading NAME=value pairs", () => {
    expect(commands("FOO=1 node server.js && echo ok")).toEqual([["node", "server.js"], ["echo", "ok"]]);
    expect(commands("a | b || c; d\ne")).toEqual([["a"], ["b"], ["c"], ["d"], ["e"]]);
  });

  it("name the programs of a chain once each", () => {
    expect(programs("cat .gitignore; echo ---; cat README.md")).toBe("cat, echo");
    expect(programs("/usr/bin/git status && C:\\tools\\rg.exe foo")).toBe("git, rg");
    expect(programs("")).toBe("");
  });
});

describe("short form of a running command", () => {
  it("is the program and its first argument", () => {
    expect(shortCommand("git ls-files")).toBe("git ls-files");
    expect(shortCommand("git ls-files && cat package.json")).toBe("git ls-files");
    expect(shortCommand("npm test")).toBe("npm test");
    expect(shortCommand("cat .gitignore")).toBe("cat .gitignore");
  });

  it("drops a flag or a long argument, keeping only the program", () => {
    expect(shortCommand("git -C repo status")).toBe("git");
    expect(shortCommand("cat src/components/chat/deeply/nested/Thread.tsx")).toBe("cat");
    expect(shortCommand("cat README.md")).toBe("cat README.md");
  });

  it("drops folders, .exe and NAME=value pairs", () => {
    expect(shortCommand("/usr/bin/git status")).toBe("git status");
    expect(shortCommand("C:\\tools\\rg.exe foo")).toBe("rg foo");
    expect(shortCommand("FOO=1 node server.js")).toBe("node server.js");
  });

  it("is empty for an empty command", () => {
    expect(shortCommand("")).toBe("");
    expect(shortCommand("   ")).toBe("");
  });
});

describe("tool row label", () => {
  it("names the programs of a plain or chained command", () => {
    expect(runLabel("cat .gitignore; echo ---; cat README.md")).toBe("cat, echo");
    expect(runLabel("cat vitest.config.ts")).toBe("cat");
  });

  it("is empty for an empty command", () => {
    expect(runLabel("")).toBe("");
    expect(runLabel("  ")).toBe("");
  });

  it("says ran tests, with the result the output prints", () => {
    expect(runLabel("npx vitest run", "\n Tests  24 passed (24)\n")).toBe("ran tests · 24 passed");
    expect(runLabel("npm test", "Tests  2 failed | 22 passed (24)")).toBe("ran tests · 22 passed · 2 failed");
    expect(runLabel("pnpm test", "Tests:       1 failed, 23 passed, 24 total")).toBe("ran tests · 23 passed · 1 failed");
    expect(runLabel("python -m pytest -q", "=== 21 passed, 3 failed in 2.10s ===")).toBe("ran tests · 21 passed · 3 failed");
    expect(runLabel("cargo test", "test result: ok. 24 passed; 0 failed\ntest result: FAILED. 1 passed; 2 failed")).toBe("ran tests · 25 passed · 2 failed");
    expect(runLabel("yarn test", "Tests  2 failed")).toBe("ran tests · 2 failed");
    expect(runLabel("go test ./...", "ok  \texample/pkg\t0.4s")).toBe("ran tests");
  });

  it("says ran tests alone while the output has no counts yet", () => {
    expect(runLabel("npm test")).toBe("ran tests");
    expect(runLabel("bun test", "")).toBe("ran tests");
  });

  it("reads counts past terminal colors", () => {
    expect(testCounts("\x1b[32m✓\x1b[39m\n Tests  \x1b[32m24 passed\x1b[39m (24)")).toEqual({ passed: 24, failed: 0 });
    expect(testCounts("Test Files  1 passed (1)")).toBeNull();
  });

  it("translates the label and the counts", () => {
    setLang("tr");
    expect(runLabel("npm test", "Tests  2 failed | 22 passed (24)")).toBe("testleri çalıştırdı · 22 geçti · 2 başarısız");
    expect(runLabel("cat .gitignore; echo ---")).toBe("cat, echo");
  });
});

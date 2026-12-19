import { describe, expect, it } from "vitest";
import { commands, programs, shortCommand } from "./runlabel";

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

import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, filterCommands, fuzzyScore, type Command } from "./commands";

const c = (title: string, keywords?: string): Command => ({ id: title, title, keywords, run: () => {} });
const CMDS = [
  c("Look: soft", "theme"),
  c("Look: paper", "theme light"),
  c("Accent: mint", "color"),
  c("Toggle left sidebar"),
  c("Toggle bottom panel"),
  c("Reset panel sizes"),
  c("Open settings"),
];

describe("fuzzy", () => {
  it("matches subsequences and rejects the rest", () => {
    expect(fuzzyScore("lp", "Look: paper")).not.toBeNull();
    expect(fuzzyScore("zz", "Look: paper")).toBeNull();
    expect(fuzzyScore("", "anything")).toBe(0);
  });

  it("ranks word-start and consecutive hits first", () => {
    expect(filterCommands("paper", CMDS)[0].title).toBe("Look: paper");
    expect(filterCommands("tbp", CMDS)[0].title).toBe("Toggle bottom panel");
    expect(filterCommands("reset", CMDS)[0].title).toBe("Reset panel sizes");
  });

  it("matches keywords too", () => {
    expect(filterCommands("theme", CMDS).map((x) => x.title)).toEqual(["Look: soft", "Look: paper"]);
  });

  it("returns everything for an empty query", () => {
    expect(filterCommands("  ", CMDS)).toHaveLength(CMDS.length);
  });
});

describe("registry", () => {
  it("runs commands by id", () => {
    const r = new CommandRegistry();
    const run = vi.fn();
    r.register({ id: "x", title: "X", run });
    expect(r.run("x")).toBe(true);
    expect(r.run("missing")).toBe(false);
    expect(run).toHaveBeenCalledOnce();
  });
});

// Tests what the map reads from one file.

import { describe, expect, it } from "vitest";
import { factsOf, ownNames, pairs, resolveLink, wordsOf } from "./mapfacts.ts";

const names = (path: string, text: string) => factsOf(path, text).names;
const links = (path: string, text: string) => factsOf(path, text).links;

describe("words", () => {
  it("splits names the way code writes them and leaves out common words", () => {
    expect(wordsOf("the browserTools of HTMLParser and session_list")).toEqual(["browser", "tool", "html", "parser", "session", "list"]);
  });
  it.each([
    ["files", "file"],
    ["names", "named"],
    ["copies", "copy"],
    ["running", "run"],
    ["stopped", "stops"],
    ["classes", "class"],
    ["releases", "releasing"],
    ["settings", "setting"],
  ])("treats %s and %s as one word", (a, b) => {
    expect(wordsOf(a)).toEqual(wordsOf(b));
    expect(wordsOf(a)).toHaveLength(1);
  });
  it("leaves out what people say in any chat", () => {
    expect(wordsOf("ok thanks, looks good to me, please go ahead and do the same for the other things")).toEqual(["look"]);
  });
  it("keeps words of other languages whole", () => {
    expect(wordsOf("İptal düğmesi, şifre değiş")).toEqual(["iptal", "düğmesi", "şifre", "değiş"].flatMap(wordsOf));
    expect(wordsOf("değiştir")).toEqual(["değiştir"]);
  });
  it("counts the words of a file, however they are written", () => {
    const f = factsOf("a.ts", "browserTools(browser); // Tools of the BROWSER, not tooling");
    expect([pairs(f.words), f.total]).toEqual([[["browser", 3], ["tool", 3]], 6]);
  });
  it("counts words that are also names of object methods", () => {
    const n = new Map(pairs(factsOf("a.ts", "constructor constructor toString").words));
    expect([n.get(wordsOf("constructor")[0]), n.get(wordsOf("toString").at(-1)!)]).toEqual([2, 1]);
  });
  it("weighs a word of the summary as two, and each name that has it as one", () => {
    const f = factsOf("a.ts", "// Browser tools.\nexport function openBrowser() {}\nfunction pinBrowser() {}\n");
    expect(pairs(f.head)).toEqual([["browser", 4], ["tool", 2], ["open", 1], ["pin", 1]]);
  });
  it("does not weigh names twice when they are the summary", () => {
    expect(pairs(factsOf("a.ts", "export function openBrowser() {}\n").head)).toEqual([["open", 1], ["browser", 1]]);
  });
  it("reads no words from a file over 200 KB, but still counts its lines", () => {
    const f = factsOf("data.json", '"abc"\n'.repeat(40_000));
    expect([f.words, f.total, f.lines]).toEqual(["", 0, 40_000]);
  });
});

// Files in a cloned project can hold anything.
describe("files that are slow to match", () => {
  const n = 120_000;
  it.each([
    ["import and spaces.ts", "import" + " ".repeat(n)],
    ["blank lines.rs", "\n".repeat(n) + "x"],
    ["open groups.rs", "crate::{a ".repeat(n / 10)],
    ["open titles.html", "<title".repeat(n / 6)],
    ["open lists.py", "from a import (\n".repeat(n / 16)],
    ["open comments.ts", "/* ".repeat(n / 3)],
    ["brackets.ts", ("const a" + "(".repeat(390) + "\n").repeat(n / 400)],
  ])("%s takes no longer than others", (path, text) => {
    const start = performance.now();
    factsOf(path, text);
    expect(performance.now() - start).toBeLessThan(400);
  });
});

describe("summary", () => {
  it.each([
    ["line comments", "a.ts", "// Left sidebar: New session and the\n// bottom links. Explorer shows files.\n\nimport x from 'y';\n", "Left sidebar: New session and the bottom links"],
    ["a block comment", "a.css", "/* Design tokens, from the mockup.\n   data-look is a look. */\n:root{}", "Design tokens, from the mockup"],
    ["a doc block after a shebang", "a.mjs", "#!/usr/bin/env node\n/**\n * Runs the release.\n * More.\n */\n", "Runs the release"],
    ["Rust module docs", "a.rs", "//! One watch on the project root.\n//! Ignored paths are dropped.\nuse std::fs;", "One watch on the project root"],
    ["a Python docstring", "a.py", '"""Reads the config.\n\nMore."""\nimport os\n', "Reads the config"],
    ["a comment in another language", "a.lua", "-- Moves the player. Jumps too.\nlocal x = 1\n", "Moves the player"],
    ["a comment after Luau's own lines", "a.luau", "--!strict\n--!native\n-- Saves player data. Loads it too.\nlocal x = 1\n", "Saves player data"],
    ["a comment after PHP's opening tag", "a.php", "<?php\n/** Loads a user. */\nclass User {}\n", "Loads a user"],
    ["a Markdown title and its first paragraph", "a.md", "# Agent core\n\nHow NovaCode runs agents: where\nthe code lives. More.\n", "Agent core: How NovaCode runs agents: where the code lives"],
    ["an HTML title", "a.html", "<!doctype html><title>Pricing</title>", "Pricing"],
  ])("comes from %s", (_what, path, text, say) => {
    expect(factsOf(path, text).say).toBe(say);
  });
  it.each([
    ["a license", "a.ts", "/* Copyright 2026 Acme. All rights reserved. */\n\n// Parses dates.\nexport {};"],
    ["a line for a tool", "a.d.ts", '/// <reference types="vite/client" />\n\n// Parses dates.\n'],
    ["a build tag", "a.go", "//go:build linux\n\n// Parses dates.\npackage dates\n"],
  ])("skips %s", (_what, path, text) => {
    expect(factsOf(path, text).say).toBe("Parses dates");
  });
  it("cuts a long sentence at a word, at 120 characters", () => {
    const { say } = factsOf("a.ts", `// ${"word ".repeat(60)}\n`);
    expect(say.length).toBeLessThanOrEqual(120);
    expect(say).toMatch(/word…$/);
  });
  it("falls back to what the file defines, exported names first", () => {
    expect(factsOf("a.ts", "function hidden() {}\nexport const one = 1;\nexport function two() {}\n").say).toBe("Defines one, two");
    expect(factsOf("a.ts", ["a", "b", "c", "d", "e", "f"].map((n) => `export const ${n}1 = 1;`).join("\n")).say).toBe("Defines a1, b1, c1, d1 and 2 more");
  });
  it("is empty when there is nothing to say", () => {
    expect(factsOf("a.json", "{}").say).toBe("");
  });
  it("never repeats what looks like a secret", () => {
    const f = factsOf("a.yml", "# Test login, password: hunter2-hunter2\nx: 1\n");
    expect([f.say, f.head]).toEqual(["", ""]);
  });
  it("is one line, whatever the comment holds", () => {
    expect(factsOf("a.ts", "// One\t two\r\n//   three.\r\n").say).toBe("One two three");
  });
});

describe("names", () => {
  it("come with their line, exported ones first, functions inside functions too", () => {
    const f = factsOf("a.ts", "export function make() {\n  function pin(id: string) {}\n  const drop = async (id: string) => {};\n}\nexport type Kind = 1;\nconst plain = 3;\n");
    expect(f.names).toEqual([["make", 1], ["Kind", 5], ["pin", 2], ["drop", 3]]);
    expect(f.exported).toBe(2);
  });
  it("take in methods, but not if, for or while", () => {
    expect(names("a.ts", "class A {\n  async steer(id: string): boolean {\n    if (id) {\n    }\n    for (const x of y) {\n    }\n  }\n}\n")).toEqual([["A", 1], ["steer", 2]]);
  });
  it("cover Rust and Python", () => {
    expect(names("a.rs", "fn inner() {}\npub(crate) async fn list() {}\npub struct Row;\n")).toEqual([["list", 2], ["Row", 3], ["inner", 1]]);
    expect(names("a.py", "class Shop:\n    def buy(self):\n        pass\ndef _hidden(): pass\n")).toEqual([["Shop", 1], ["buy", 2], ["_hidden", 4]]);
  });
  it("know where a Rust file's own tests begin", () => {
    const f = factsOf("a.rs", "#[cfg(test)]\nuse std::fs;\npub fn list() {}\nfn inner() {}\n\n#[cfg(all(test, windows))]\n#[allow(dead_code)]\nmod tests {\n    #[test]\n    fn it_lists() {}\n}\n");
    expect(f.tests).toBe(6);
    expect(f.names).toEqual([["list", 3], ["inner", 4], ["it_lists", 10]]);
    expect(ownNames(f)).toEqual([["list", 3], ["inner", 4]]);
    const plain = factsOf("b.rs", "pub fn list() {}\nmod tests;\n");
    expect(plain).not.toHaveProperty("tests");
    expect(ownNames(plain)).toEqual([["list", 1]]);
    expect(factsOf("c.rs", "fn main() {}\n#[cfg(test)]\nmod tests {\n    fn a_case() {}\n}\n").say).toBe("Defines main");
  });
  it("cover other languages by their usual words", () => {
    expect(names("a.go", "func (s *Server) Start() {\n}\n")).toEqual([["Start", 1]]);
    expect(names("player.gd", "func _ready():\n\tpass\n")).toEqual([["_ready", 1]]);
    expect(names("api.go", "type Server struct {\n}\n")).toEqual([["Server", 1]]);
  });
  it("are the function's own when it belongs to something", () => {
    expect(names("a.luau", "function Data.Save(p)\nend\nfunction Data:Load(p)\nend\nlocal function clamp() end\nexport type Row = {}\n")).toEqual([["Save", 1], ["Load", 3], ["clamp", 5], ["Row", 6]]);
    expect(names("a.rb", "class Shop\n  def self.open\n  end\nend\n")).toEqual([["Shop", 1], ["open", 2]]);
    expect(names("a.kt", "fun String.shout() = this\n")).toEqual([["shout", 1]]);
  });
  it("are left out of prose and data", () => {
    expect(names("a.md", "function foo is great\nclass Bar\n")).toEqual([]);
  });
});

describe("links", () => {
  it("reads every way JavaScript and TypeScript import", () => {
    expect(
      links("a.ts", `import a from "./a";\nimport type { B } from '../b.ts';\nimport "./side.css";\nexport * from "./c";\nconst d = await import("./d");\nconst e = require("./e");\nimport x from "solid-js";\nimport y from "@/lib/y";\nimport z from "./raw.txt?raw";\n`),
    ).toEqual(["./a", "../b.ts", "./side.css", "./c", "./d", "./e", "@/lib/y", "./raw.txt"]);
  });
  it("reads CSS and HTML, where a bare name is a file next to it", () => {
    expect(links("a.css", '@import "base.css";\n@import url("./b.css");')).toEqual(["./base.css", "./b.css"]);
    expect(links("a.html", '<link href="style.css"><script src="/src/main.tsx"></script><a href="https://x.dev">x</a><a href="#top">t</a>')).toEqual(["./style.css", "/src/main.tsx"]);
  });
  it("reads Rust modules and nested use groups", () => {
    expect(links("lib.rs", "mod tree;\npub mod git;\nuse crate::{util::{quiet, blocking}, search};\nfn a() { crate::chats::fnv(1) }\nmod tests {\n}\n")).toEqual(["mod tree", "mod git", "crate util", "crate search", "crate chats"]);
  });
  it("reads Python imports, with the names that may be modules", () => {
    expect(links("a.py", "import os, shop.cart as c\nfrom .models import User, Item\nfrom shop import db\n")).toEqual(["py os", "py shop.cart", "py .models", "py .models.User", "py .models.Item", "py shop", "py shop.db"]);
  });
  it("lists each link once", () => {
    expect(links("a.ts", 'import a from "./a";\nimport b from "./a";')).toEqual(["./a"]);
  });
});

describe("resolving links", () => {
  const all = new Set(["src/a.ts", "src/lib/b.tsx", "src/lib/index.ts", "src/x.css", "app/src/lib.rs", "app/src/tree.rs", "app/src/browser.rs", "app/src/browser/mac.rs", "app/src/ship/mod.rs", "shop/__init__.py", "shop/cart.py", "shop/db.py", "src/pkg/util.py", "main.py"]);
  const to = (from: string, link: string) => resolveLink(from, link, (p) => all.has(p));
  it.each([
    ["src/main.ts", "./a", "src/a.ts"],
    ["src/main.ts", "./a.ts", "src/a.ts"],
    ["src/main.ts", "./a.js", "src/a.ts"],
    ["src/main.ts", "./lib", "src/lib/index.ts"],
    ["src/lib/b.tsx", "../x.css", "src/x.css"],
    ["src/deep/c.ts", "@/lib/b", "src/lib/b.tsx"],
    ["index.html", "/src/a.ts", "src/a.ts"],
    ["app/src/lib.rs", "mod tree", "app/src/tree.rs"],
    ["app/src/lib.rs", "mod ship", "app/src/ship/mod.rs"],
    ["app/src/browser.rs", "mod mac", "app/src/browser/mac.rs"],
    ["app/src/browser/mac.rs", "crate tree", "app/src/tree.rs"],
    ["main.py", "py shop.cart", "shop/cart.py"],
    ["main.py", "py shop", "shop/__init__.py"],
    ["shop/cart.py", "py .db", "shop/db.py"],
    ["main.py", "py pkg.util", "src/pkg/util.py"],
  ])("%s: %s is %s", (from, link, want) => {
    expect(to(from, link)).toBe(want);
  });
  it.each([
    ["src/main.ts", "./gone"],
    ["src/main.ts", "../../outside"],
    ["app/src/lib.rs", "crate Missing"],
    ["main.py", "py os"],
    ["src/a.ts", "./a"],
  ])("%s: %s leads nowhere", (from, link) => {
    expect(to(from, link)).toBeNull();
  });
});

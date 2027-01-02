// Find in this conversation: matching items, moving between them, the count.

import { describe, expect, it } from "vitest";
import { createFinder, findCount, stepMatch, textSpans } from "./findchat";
import type { Item } from "./thread";

const say = (text: string) => ({ k: "text", id: text, text, narration: false, open: false }) as Item;
const ITEMS = ["add rate limiting to login", "Reading src/login.rs", "Wrote src/limiter.rs", "All tests pass.\nLogin   is limited."].map(say);
const find = (items: Item[], q: string, open = false) => createFinder(() => open)(items, q);

describe("find in this conversation", () => {
  it("matches items regardless of case and spacing", () => {
    expect(find(ITEMS, "login")).toEqual([0, 1, 3]);
    expect(find(ITEMS, "LOGIN IS")).toEqual([3]);
    expect(find(ITEMS, "  ")).toEqual([]);
    expect(find(ITEMS, "nothing here")).toEqual([]);
  });
  it("reads Markdown as it shows, and as it was written", () => {
    const md = say("# A big title\n- use **the *new* way** of `snake_case`\n> see [the docs](https://x.dev/a)\n\nplain_name and 2*3*4");
    for (const q of ["a big title use", "the new way of snake_case", "see the docs plain_name", "2*3*4", "**the", "x.dev/a"]) expect(find([md], q), q).toEqual([0]);
    expect(find([md], "docs](")).toEqual([0]);
    expect(find([md], "old way")).toEqual([]);
  });
  it("finds a step by its line, and by its card only while that is open", () => {
    const run = { k: "step", id: "s", kind: "run", target: "pnpm test", state: "ok", meta: "3 passed", detail: { kind: "run", command: "pnpm test", output: "all green", code: 0 } } as Item;
    const edit = { k: "step", id: "e", kind: "edit", target: "src/a.ts", state: "ok", meta: "+1 −0", detail: { kind: "diff", path: "src/a.ts", lines: [["+", null, 1, "const answer = 42;"]], added: 1, removed: 0, created: false } } as Item;
    expect(find([run, edit], "pnpm test")).toEqual([0]);
    expect(find([run, edit], "3 passed")).toEqual([0]);
    expect(find([run, edit], "all green")).toEqual([]);
    expect(find([run, edit], "all green", true)).toEqual([0]);
    expect(find([run, edit], "answer = 42", true)).toEqual([1]);
  });
  it("finds cards, questions, notes and comments", () => {
    const items = [
      { k: "user", id: "u", text: "look at", atts: ["src/login.rs"] },
      { k: "question", id: "q", question: "Which **color**?", options: [{ label: "Blue", description: "like ice" }], done: false },
      { k: "question", id: "q2", question: "Which size?", options: [{ label: "Large" }], done: true, answer: "Small" },
      { k: "comment", id: "c", path: "src/b.ts", line: 7, body: "too `slow`" },
      { k: "shot", id: "h", file: "x.png", caption: "the new page" },
    ] as Item[];
    const at = (q: string) => find(items, q);
    expect([at("@src/login"), at("which color"), at("like ice"), at("small"), at("large"), at("b.ts:7"), at("too slow"), at("new page")]).toEqual([[0], [1], [1], [2], [], [3], [3], [4]]);
  });
  it("is fast on a long chat", () => {
    const many = Array.from({ length: 6000 }, (_, i) => say(`reply ${i} with **words** and \`code\` `.repeat(40)));
    const search = createFinder(() => true);
    expect(search(many, "reply 5999")).toEqual([5999]);
    const t0 = performance.now();
    for (const q of ["w", "wo", "wor", "word", "words"]) expect(search(many, q)).toHaveLength(6000);
    expect(performance.now() - t0).toBeLessThan(300);
  });
  it("moves with wrap-round both ways (enter, shift enter, the arrows)", () => {
    expect(stepMatch(0, 3, 1)).toBe(1);
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(0);
  });
  it("shows 1 of N, no matches, or nothing for an empty box", () => {
    expect(findCount(0, 3, "login")).toEqual({ key: "{i} of {n}", vars: { i: 1, n: 3 } });
    expect(findCount(0, 0, "zzz")).toEqual({ key: "no matches" });
    expect(findCount(0, 0, " ")).toBeNull();
  });
  it("finds the words inside a text for the highlight", () => {
    expect(textSpans("Login and login", "login")).toEqual([
      [0, 5],
      [10, 15],
    ]);
    expect(textSpans("aaaa", "aa")).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(textSpans("x", "")).toEqual([]);
  });
});

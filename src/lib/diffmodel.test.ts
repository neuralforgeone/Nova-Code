import { describe, expect, it } from "vitest";
import { chunks, lineCounts, lineMarks, oldLineNumbers, textOf } from "./diffmodel";

const t = (...lines: string[]) => textOf(lines.join("\n"));
const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);

describe("diff model", () => {
  it("marks nothing for equal texts, even when line endings differ", () => {
    const m = lineMarks(textOf("a\nb\nc\n"), textOf("a\r\nb\r\nc\r\n"));
    expect(m.added.size + m.removed.size).toBe(0);
    expect(lineCounts(textOf("a\nb\n"), textOf("a\r\nb\r\n"))).toEqual({ added: 0, removed: 0 });
  });

  it("marks added lines in the new text", () => {
    const a = t("one", "two", "three");
    const b = t("one", "new 1", "new 2", "two", "three");
    expect(sorted(lineMarks(a, b).added)).toEqual([2, 3]);
    expect(lineCounts(a, b)).toEqual({ added: 2, removed: 0 });
  });

  it("marks a changed line as added and counts it both ways", () => {
    const a = t("fn main() {", "    old();", "}");
    const b = t("fn main() {", "    new_call();", "}");
    const m = lineMarks(a, b);
    expect(sorted(m.added)).toEqual([2]);
    expect(m.removed.size).toBe(0);
    expect(lineCounts(a, b)).toEqual({ added: 1, removed: 1 });
  });

  it("marks the line after a pure deletion", () => {
    const a = t("one", "two", "three", "four");
    const b = t("one", "four");
    const m = lineMarks(a, b);
    expect(m.added.size).toBe(0);
    expect(sorted(m.removed)).toEqual([2]);
    expect(lineCounts(a, b)).toEqual({ added: 0, removed: 2 });
  });

  it("marks the new last line when lines were removed at the end", () => {
    // "one" lost its newline, so the diff covers it: it shows as changed.
    const m = lineMarks(t("one", "two", "three"), t("one"));
    expect(sorted(m.added)).toEqual([1]);
    expect(lineCounts(t("one", "two", "three"), t("one"))).toEqual({ added: 1, removed: 3 });
    // With trailing newlines kept, it is a pure deletion marked on the empty last line.
    const k = lineMarks(textOf("one\ntwo\n"), textOf("one\n"));
    expect(k.added.size).toBe(0);
    expect(sorted(k.removed)).toEqual([2]);
  });

  it("maps new lines to old line numbers for the unified view", () => {
    const a = t("1", "2", "3", "4", "5", "6");
    const b = t("1", "X", "3", "new", "5", "6");
    const o = oldLineNumbers(a, b, chunks(a, b));
    // Line 2 changed, line 4 replaced: no old number there; the rest keep theirs.
    expect(o.byLine.slice(1)).toEqual([1, null, 3, null, 5, 6]);
    expect([...o.deleted.values()]).toEqual([[2], [4]]);
  });

  it("keeps old numbers consistent across adds and removes", () => {
    const base = Array.from({ length: 40 }, (_, i) => `line ${i + 1}: ${"x".repeat(i % 7)}`);
    const cases: string[][] = [
      [...base.slice(0, 5), "added A", "added B", ...base.slice(5)],
      [...base.slice(0, 10), ...base.slice(14)],
      [...base.slice(0, 3), "changed", ...base.slice(4, 30), "tail add"],
      ["head add", ...base.slice(2, 20), ...base.slice(25, 39)],
    ];
    const a = textOf(base.join("\n"));
    for (const lines of cases) {
      const b = textOf(lines.join("\n"));
      const o = oldLineNumbers(a, b, chunks(a, b));
      const seen: number[] = [];
      for (let l = 1; l <= b.lines; l++) {
        const n = o.byLine[l];
        if (n === null) continue;
        // An unchanged line shows the old number of the same text.
        expect(a.line(n).text).toBe(b.line(l).text);
        seen.push(n);
      }
      for (const nums of o.deleted.values()) seen.push(...nums);
      // Every old line appears exactly once: as kept, or in a removed block.
      const sorted = [...seen].sort((x, y) => x - y);
      expect(sorted).toEqual(Array.from({ length: a.lines }, (_, i) => i + 1));
    }
    // A pure removal: lines 11-14 sit in one block before the old line 15.
    const b = textOf([...base.slice(0, 10), ...base.slice(14)].join("\n"));
    const o = oldLineNumbers(a, b, chunks(a, b));
    const [[pos, nums]] = [...o.deleted];
    expect(nums).toEqual([11, 12, 13, 14]);
    expect(o.byLine[b.lineAt(pos).number]).toBe(15);
  });

  it("gives no old numbers for a new file", () => {
    const b = t("x", "y");
    const o = oldLineNumbers(textOf(""), b, chunks(textOf(""), b));
    expect(o.byLine.slice(1)).toEqual([null, null]);
  });

  it("treats a missing HEAD (new file) as all lines added", () => {
    const b = t("a", "b", "c");
    expect(sorted(lineMarks(textOf(""), b).added)).toEqual([1, 2, 3]);
    expect(lineCounts(textOf(""), b).added).toBe(3);
  });
});

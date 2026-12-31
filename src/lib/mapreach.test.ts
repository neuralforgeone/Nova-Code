import { describe, expect, it } from "vitest";
import { breaksOf, isTest, reachOf, testsOf } from "./mapreach";

describe("which files are tests", () => {
  it("knows a test by its name or by its folder, not by a word that contains test", () => {
    expect(isTest("src/a.test.ts")).toBe(true);
    expect(isTest("src/a.spec.tsx")).toBe(true);
    expect(isTest("tests/a.ts")).toBe(true);
    expect(isTest("src/tests/a.ts")).toBe(true);
    expect(isTest("pkg/a_test.go")).toBe(true);
    expect(isTest("src/contest.ts")).toBe(false);
    expect(isTest("src/testing/a.ts")).toBe(false);
    expect(isTest("src/a.ts")).toBe(false);
  });
});

describe("how far a change reaches", () => {
  it("goes wave by wave: each file gets its shortest distance, the file itself is 0", () => {
    // 1 and 2 use 0, 3 uses 1 and 2, 4 uses 3.
    const usedBy = [[1, 2], [3], [3], [4], []];
    expect([...reachOf(usedBy, 0)]).toEqual([
      [0, 0],
      [1, 1],
      [2, 1],
      [3, 2],
      [4, 3],
    ]);
  });

  it("ends at rings of files that use each other", () => {
    const usedBy = [[1], [2], [0]];
    expect([...reachOf(usedBy, 0)]).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
  });

  it("reaches nothing from a file that nothing uses", () => {
    expect([...reachOf([[], [0]], 0)]).toEqual([[0, 0]]);
  });

  it("takes under 200 ms for 20,000 files in one chain", () => {
    const usedBy = Array.from({ length: 20000 }, (_, i) => (i < 19999 ? [i + 1] : []));
    const started = performance.now();
    const reach = reachOf(usedBy, 0);
    expect(performance.now() - started).toBeLessThan(200);
    expect(reach.size).toBe(20000);
    expect(reach.get(19999)).toBe(19999);
  });
});

describe("which tests a file has", () => {
  it("names the tests that use the file directly, in the order of its users", () => {
    const files = [{ path: "src/a.ts" }, { path: "src/a.test.ts" }, { path: "src/b.ts" }, { path: "tests/b.ts" }];
    const usedBy = [[1, 2, 3], [], [], []];
    expect(testsOf(files, usedBy, 0)).toEqual([1, 3]);
    expect(testsOf(files, usedBy, 1)).toEqual([]);
  });

  it("counts what a change can break without the tests, however far away", () => {
    // b uses a, c uses b. a and c have a test.
    const files = [{ path: "src/a.ts" }, { path: "src/a.test.ts" }, { path: "src/b.ts" }, { path: "src/c.ts" }, { path: "src/c.test.ts" }];
    expect(breaksOf(files, [[1, 2], [], [3], [4], []], 0)).toBe(2);
    expect(breaksOf(files, [[1, 2], [], [3], [4], []], 3)).toBe(0);
  });
});

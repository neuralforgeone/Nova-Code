// Tests links in a terminal, also wrapped ones.

import type { IBuffer } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { linksAt } from "./termlinks";

/** A buffer with `cols` columns. Long lines wrap. */
function buffer(cols: number, ...lines: string[]): Pick<IBuffer, "getLine"> {
  const rows: { cells: { chars: string; width: number }[]; wrapped: boolean }[] = [];
  for (const l of lines) {
    let row: { chars: string; width: number }[] = [];
    let wrapped = false;
    const push = () => {
      while (row.length < cols) row.push({ chars: "", width: 1 });
      rows.push({ cells: row, wrapped });
      row = [];
      wrapped = true;
    };
    for (const chars of l) {
      const width = /\p{Extended_Pictographic}|[\u3040-\u9fff]/u.test(chars) ? 2 : 1;
      if (row.length + width > cols) push();
      row.push({ chars, width });
      if (width === 2) row.push({ chars: "", width: 0 });
    }
    push();
  }
  return {
    getLine: (y) => rows[y] && ({ isWrapped: rows[y].wrapped, length: cols, getCell: (x: number) => ({ getChars: () => rows[y].cells[x].chars, getWidth: () => rows[y].cells[x].width }) }) as never,
  };
}
const at = (b: Pick<IBuffer, "getLine">, y: number) => linksAt(b, y).map((l) => ({ to: `${l.to.kind} ${l.to.value}`, from: [l.range.start.x, l.range.start.y], till: [l.range.end.x, l.range.end.y] }));

describe("links in a terminal", () => {
  it("stand where the address or the path stands, counted from 1", () => {
    const b = buffer(80, "PS C:\\work> pnpm dev", "  Local:   http://localhost:5173/", "src/a.ts(12,5): error TS2322");
    expect(at(b, 1)).toEqual([{ to: "href http://localhost:5173/", from: [12, 2], till: [33, 2] }]);
    expect(at(b, 2)).toEqual([{ to: "path src/a.ts:12", from: [1, 3], till: [14, 3] }]);
    expect(at(b, 9)).toEqual([]);
  });

  it("go on over a wrapped line, from whichever part the pointer is on", () => {
    const b = buffer(20, "see https://example.com/a/long/way/to/go now", "next");
    const link = { to: "href https://example.com/a/long/way/to/go", from: [5, 1], till: [20, 2] };
    expect(at(b, 0)).toEqual([link]);
    expect(at(b, 1)).toEqual([link]);
    // The third row holds only "now".
    expect(at(b, 2)).toEqual([]);
    expect(at(b, 3)).toEqual([]);
  });

  it("are not moved by signs that take two cells", () => {
    expect(at(buffer(60, "✅ 完了 dist/index.html"), 0)).toEqual([{ to: "path dist/index.html", from: [9, 1], till: [23, 1] }]);
  });
});

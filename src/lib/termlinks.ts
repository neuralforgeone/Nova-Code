// Links in a terminal. Found and opened like in the chat.

import type { IBuffer, ILink, Terminal } from "@xterm/xterm";
import { follow, type LinkHost } from "./chatlinks";
import type { Target } from "./linktext";
import { placesIn } from "./markdown";

/** Most wrapped rows to check. */
const ROWS = 12;

type Buffer = Pick<IBuffer, "getLine">;

/** Links that touch row `y` (from 0). */
export function linksAt(b: Buffer, y: number): { to: Target; text: string; range: ILink["range"] }[] {
  let top = y;
  while (top > 0 && y - top < ROWS && b.getLine(top)?.isWrapped) top--;
  let text = "";
  /** Cell of each character. Wide ones take two. */
  const cells: { x: number; y: number }[] = [];
  for (let r = top; r <= y + ROWS; r++) {
    const row = b.getLine(r);
    if (!row || (r > top && !row.isWrapped)) break;
    for (let x = 0; x < row.length; x++) {
      const cell = row.getCell(x);
      if (!cell?.getWidth()) continue;
      const chars = cell.getChars() || " ";
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: r + 1 });
      text += chars;
    }
  }
  return placesIn(text)
    .map((p) => ({ to: p.to, text: text.slice(p.at, p.end), range: { start: cells[p.at], end: cells[p.end - 1] } }))
    .filter((l) => l.range.start.y <= y + 1 && l.range.end.y > y);
}

/** Makes links in a terminal clickable. */
export function addLinks(term: Terminal, host: () => LinkHost | null) {
  term.registerLinkProvider({
    provideLinks(y, done) {
      const h = host();
      done(
        h
          ? linksAt(term.buffer.active, y - 1).map(({ to, text, range }) => ({
              text,
              range,
              // Selecting text is not a click.
              activate: (e) => void (term.hasSelection() || follow(to, h, e.ctrlKey || e.metaKey)),
            }))
          : undefined,
      );
    },
  });
}

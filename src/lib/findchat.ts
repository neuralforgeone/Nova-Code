// Find in this conversation (ctrl f in the chat): which thread items match,
// moving between them, and where the words are inside a piece of text.
// Pure, so it is tested without a page; the find bar does the DOM part.

/** Case and spacing do not matter. */
export const normFind = (s: string) => s.toLocaleLowerCase().replace(/\s+/g, " ");

/** Indexes of the items whose text has the query, in thread order. */
export function matchItems(texts: string[], query: string): number[] {
  const q = normFind(query).trim();
  if (!q) return [];
  const out: number[] = [];
  texts.forEach((x, i) => {
    if (normFind(x).includes(q)) out.push(i);
  });
  return out;
}

/** Next (1) or previous (-1) match, wrapping round. */
export const stepMatch = (i: number, n: number, dir: 1 | -1) => (n ? (((i + dir) % n) + n) % n : 0);

/** The count next to the box: nothing for an empty box, "no matches", or "2 of 5" (English key and values for t()). */
export function findCount(i: number, n: number, query: string): { key: string; vars?: Record<string, number> } | null {
  if (!query.trim()) return null;
  if (!n) return { key: "no matches" };
  return { key: "{i} of {n}", vars: { i: i + 1, n } };
}

/** Where the query's words sit in one text node: [start, end) pairs. */
export function textSpans(text: string, query: string): [number, number][] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  const low = text.toLocaleLowerCase();
  // Lowercasing changed the length (rare letters): no exact spans, the item still shows as a match.
  if (low.length !== text.length) return [];
  const out: [number, number][] = [];
  for (let at = low.indexOf(q); at >= 0; at = low.indexOf(q, at + q.length)) out.push([at, at + q.length]);
  return out;
}

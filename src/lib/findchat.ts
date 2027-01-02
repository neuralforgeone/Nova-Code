// Find in this conversation (ctrl f in the chat): which thread items match,
// moving between them, and where the words are inside a piece of text.
// It reads the items, not the page: only the rows near the view are on the page.

import type { StepDetail } from "../../sidecar/protocol.ts";
import { t } from "./i18n";
import { goalLabel, threadNote } from "./notes";
import { stepLabel, stepMeta } from "./stepmeta";
import type { Item } from "./thread";

/** Case and spacing do not matter. */
export const normFind = (s: string) => s.toLocaleLowerCase().replace(/\s+/g, " ");

/** Markdown as it reads on the page, and as it was written when that differs. */
function words(md: string): string {
  const plain = md
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|[^\w*])[*_](?=\w)|(\w)[*_](?![\w*])/gm, "$1$2");
  return plain === md ? md : `${plain}\n${md}`;
}

function cardText(d: StepDetail, kind: string): string {
  switch (d.kind) {
    case "diff":
      return [d.path, ...d.lines.map((l) => l[3])].join("\n");
    case "read":
      return [d.path, ...d.lines].join("\n");
    case "grep":
      return [d.pattern, ...d.matches.map((m) => `${m.path}:${m.line} ${m.text}`)].join("\n");
    case "glob":
      return [d.pattern, ...d.paths].join("\n");
    case "run":
      return `${d.command}\n${d.output}`;
    case "text":
      return kind === "agent" ? words(d.text) : d.text;
  }
}

/** What an item's row says. */
function rowText(it: Item): string {
  switch (it.k) {
    case "user":
      return [it.steered ? t("sent while working") : "", it.text, ...it.atts.map((a) => `@${a}`)].join("\n");
    case "text":
      return words(it.text);
    case "step":
      return [t(it.kind), stepLabel(it.kind, it.target, it.detail?.kind === "run" ? it.detail.output : ""), stepMeta(it.meta), it.target].join("\n");
    case "think":
      return t("thought for {n}s", { n: Math.max(1, Math.round(it.ms / 1000)) });
    case "approval":
      return `${it.title}\n${it.detail ? cardText(it.detail, it.tool) : ""}`;
    case "propose":
      return cardText(it.detail, "write");
    case "question":
      return [words(it.question), ...(it.done ? [] : it.options.map((o) => `${o.label} ${o.description ?? ""}`)), it.answer ?? ""].join("\n");
    case "divider":
      return t(it.auto ? "auto-compacted older turns · {before} → {after}" : "compacted older turns · {before} → {after}", { before: "", after: "" });
    case "error":
      return it.message;
    case "note":
      return words(threadNote(it.text));
    case "memory":
      return `${it.updated ? t("memory updated") : t("memory saved")} · ${it.name}`;
    case "shot":
      return `${it.caption}\n${it.url ?? ""}`;
    case "site":
      return it.origin;
    case "comment":
      return `${it.path}:${it.line}\n${words(it.body)}`;
    case "goalturn":
      return goalLabel(it.text);
  }
}

/** What an open row shows below its line. */
function openText(it: Item): string {
  if (it.k === "think") return words(it.summary);
  if (it.k !== "step") return "";
  const log = it.log?.map((l) => (l.k === "text" ? words(l.text) : `${t(l.kind)} ${l.target} ${stepMeta(l.meta)}`)) ?? [];
  return [...log, it.detail ? cardText(it.detail, it.kind) : ""].join("\n");
}

/** Finds the items with the query in them, in thread order. It keeps the texts it made, so each letter typed is cheap. */
export function createFinder(isOpen: (it: Item) => boolean) {
  const rows = new WeakMap<Item, string>();
  const cards = new WeakMap<Item, string>();
  const get = (m: WeakMap<Item, string>, it: Item, make: (it: Item) => string) => {
    let x = m.get(it);
    if (x === undefined) m.set(it, (x = normFind(make(it))));
    return x;
  };
  return (items: readonly Item[], query: string): number[] => {
    const q = normFind(query).trim();
    if (!q) return [];
    const out: number[] = [];
    items.forEach((it, i) => {
      if (get(rows, it, rowText).includes(q) || ((it.k === "step" || it.k === "think") && isOpen(it) && get(cards, it, openText).includes(q))) out.push(i);
    });
    return out;
  };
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

// Turns Markdown replies into safe HTML. Links have no href (see chatlinks.ts). Nothing loads from the web.

import { TreeFragment, type SyntaxNode, type Tree } from "@lezer/common";
import { GFM, parser as base, type InlineContext } from "@lezer/markdown";
import { t } from "./i18n";
import { codeTarget, linkTarget, localLength, pathLength, pathTarget, urlLength, type Target } from "./linktext";

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Fixed-width text. Frames and trees get lines that touch. */
export const fixed = (text: string, inner = esc(text)) => `<pre${/[\u2500-\u259f]/.test(text) ? ' class="draw"' : ""}>${inner}</pre>`;

/** A code block with its copy button (lib/copycode.ts copies the code element's text). */
export const codeBlock = (code: string, lang = "") =>
  `<div class="mdcode">${lang ? `<span class="lang">${esc(lang)}</span>` : ""}${copyButton()}${fixed(code, `<code>${esc(code)}</code>`)}</div>`;

const copyButton = () => `<button type="button" class="cpy" data-copy aria-label="${esc(t("Copy code"))}">${esc(t("copy"))}</button>`;

// Parsing

/** Longest path to look for. */
const AHEAD = 400;
/** A path cannot start after these. */
const INSIDE = /[\w/\\.:@#~$%&=+-]/;
/** A link whose path has spaces: `![a](C:\My Files\a.png)`. */
const SPACED = /^!?\[([^\]\n]*)\]\(((?:[A-Za-z]:[\\/]|~\/|\.{0,2}\/|[\w.-]+\/)[^()<>\n]*? [^()<>\n]*?\.[A-Za-z0-9]{1,8}(?:[:#][^\s)]*)?)\)/;

/** The address or path that starts here. `next`: first character, `text`: the next n. */
function placeAt(next: number, before: string, text: (n: number) => string): ["URL" | "Local" | "Path", number] | null {
  if ((next === 104 || next === 72) /* h, H */ && !/[A-Za-z0-9]/.test(before)) {
    const url = urlLength(text(2000));
    if (url) return ["URL", url];
  }
  if (INSIDE.test(before)) return null;
  const ahead = text(AHEAD);
  const local = localLength(ahead);
  if (local) return ["Local", local];
  const path = pathLength(ahead, before);
  return path ? ["Path", path] : null;
}

/** Runs first, because `\_` and `__tests__` mean something in Markdown. */
function places(cx: InlineContext, next: number, pos: number): number {
  if (next === 91 /* [ */ || next === 33 /* ! */) {
    const m = SPACED.exec(cx.slice(pos, Math.min(cx.end, pos + AHEAD)));
    if (!m) return -1;
    const url = pos + m[0].length - 1 - m[2].length;
    const mark = pos + (next === 33 ? 2 : 1);
    return cx.addElement(cx.elt(next === 33 ? "Image" : "Link", pos, pos + m[0].length, [cx.elt("LinkMark", pos, mark), cx.elt("LinkMark", mark + m[1].length, mark + m[1].length + 1), cx.elt("LinkMark", url - 1, url), cx.elt("URL", url, url + m[2].length), cx.elt("LinkMark", url + m[2].length, url + m[2].length + 1)]));
  }
  const hit = placeAt(next, pos > cx.offset ? String.fromCharCode(cx.char(pos - 1)) : "\n", (n) => cx.slice(pos, Math.min(cx.end, pos + n)));
  return hit ? cx.addElement(cx.elt(hit[0], pos, pos + hit[1])) : -1;
}

// No underlined headings: agents mean a rule.
const parser = base.configure([GFM, { remove: ["SetextHeading"] }, { defineNodes: ["Path", "Local"], parseInline: [{ name: "Path", parse: places, before: "Escape" }] }]);

// HTML

interface Doc {
  s: string;
  /** Addresses like "[d]: https://…". */
  defs: Map<string, string>;
}
const named = (label: string) => label.replace(/^\[|\]$/g, "").trim().toLowerCase();

const children = (n: SyntaxNode): SyntaxNode[] => {
  const out: SyntaxNode[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
};

const WRAPPED: Record<string, string> = { StrongEmphasis: "b", Emphasis: "i", Strikethrough: "s" };
/** Markdown signs, not text. */
const SIGNS = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark", "LinkMark", "HeaderMark", "QuoteMark", "ListMark", "LinkLabel", "LinkTitle", "Comment", "ProcessingInstruction"]);
/** Allowed tags, without attributes. */
const TAGS = /^<(?:br\s*\/?|\/?(?:kbd|sub|sup))>$/i;
const tag = (raw: string) => (TAGS.test(raw) ? raw.toLowerCase().replace(/\s*\/?>$/, ">") : esc(raw));

/** Shorter lines keep their line break. */
const WRAP = 60;
/** Plain text with its line breaks. */
const plain = (d: Doc, from: number, to: number) =>
  esc(d.s.slice(from, to)).replace(/[ \t]*\n[ \t]*/g, () => {
    const at = d.s.indexOf("\n", from);
    const start = d.s.lastIndexOf("\n", at - 1) + 1;
    from = at + 1;
    return at - start < WRAP ? "<br>" : " ";
  });

const attrs = (to: Target) => `data-${to.kind}="${esc(to.value)}"`;
/** `own`: the text is not the address, so show it as a hint. */
const link = (to: Target, html: string, own: boolean) => `<a class="mdlink${to.kind === "href" ? "" : " path"}" ${attrs(to)}${own ? ` data-tip="${esc(to.value)}"` : ""} role="link" tabindex="0">${html}</a>`;
const code = (text: string, to: Target | null) => (!to ? `<code>${esc(text)}</code>` : to.kind === "href" ? `<code class="mdlink" ${attrs(to)} role="link" tabindex="0">${esc(text)}</code>` : `<code class="path" ${attrs(to)}>${esc(text)}</code>`);

/** Text of a node. `inLink`: no links inside links. */
function inline(d: Doc, n: SyntaxNode, inLink = false, from = n.from, to = n.to): string {
  let out = "";
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.to <= from) continue;
    if (c.from >= to) break;
    out += plain(d, from, c.from) + span(d, c, inLink);
    from = c.to;
  }
  return out + plain(d, from, to);
}

function span(d: Doc, n: SyntaxNode, inLink: boolean): string {
  const raw = d.s.slice(n.from, n.to);
  if (WRAPPED[n.name]) return `<${WRAPPED[n.name]}>${inline(d, n, inLink)}</${WRAPPED[n.name]}>`;
  if (SIGNS.has(n.name)) return "";
  switch (n.name) {
    case "InlineCode": {
      const text = raw.replace(/^`+|`+$/g, "").replace(/\s*\n\s*/g, " ").replace(/^ (.*\S.*) $/, "$1");
      return code(text, inLink ? null : codeTarget(text));
    }
    case "Path":
      return code(raw, inLink ? null : pathTarget(raw));
    case "Local":
      return inLink ? esc(raw) : link({ kind: "href", value: `http://${raw}` }, esc(raw), false);
    case "URL":
    case "Autolink": {
      const text = raw.replace(/^<|>$/g, "");
      const to = inLink ? null : linkTarget(text);
      return to ? link(to, esc(text), false) : esc(text);
    }
    case "Link":
    case "Image":
      return linked(d, n, inLink);
    case "Escape":
      return esc(raw.slice(1));
    case "Entity":
      return /^&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});$/i.test(raw) ? raw : esc(raw);
    case "HardBreak":
      return "<br>";
    case "HTMLTag":
      return tag(raw);
    case "TaskMarker":
      return `<span class="mdbox${/x/i.test(raw) ? " on" : ""}">${esc(raw.toLowerCase())}</span>`;
    default:
      return inline(d, n, inLink);
  }
}

function linked(d: Doc, n: SyntaxNode, inLink: boolean): string {
  const [open, close] = children(n).filter((c) => c.name === "LinkMark");
  const url = n.getChild("URL");
  const label = n.getChild("LinkLabel");
  const dest = url ? d.s.slice(url.from, url.to) : d.defs.get(named(d.s.slice(label?.from ?? open.to, label?.to ?? close?.from ?? open.to)));
  // Brackets without a target stay text: "items[0]".
  if (dest === undefined || !close) return esc(d.s.slice(n.from, open.to)) + inline(d, n, inLink, open.to, close?.from ?? n.to) + esc(d.s.slice(close?.from ?? n.to, n.to));
  const to = linkTarget(dest);
  if (n.name === "Image") {
    const alt = d.s.slice(open.to, close.from).replace(/\s+/g, " ").trim();
    const words = alt || dest.split(/[\\/]/).pop() || dest;
    // Web pictures stay links: loading one could leak data.
    if (!to || to.kind === "href") return to ? link(to, esc(words), true) : `${esc(words)} (${esc(dest)})`;
    return `<span class="mdimg" data-img="${esc(to.value)}" data-alt="${esc(alt)}"><code class="path" ${attrs(to)}>${esc(words)}</code></span>`;
  }
  const words = inline(d, n, true, open.to, close.from);
  if (inLink) return words;
  return to ? link(to, words, d.s.slice(open.to, close.from) !== dest) : `${words} (${esc(dest)})`;
}

/** Code of a fence without its indent. */
function fenced(d: Doc, n: SyntaxNode): string {
  const text = children(n).filter((c) => c.name === "CodeText").map((c) => d.s.slice(c.from, c.to)).join("");
  const indent = n.from - (d.s.lastIndexOf("\n", n.from - 1) + 1);
  return n.parent?.name === "Document" && indent ? text.replace(new RegExp(`^[ \\t]{1,${indent}}`, "gm"), "") : text;
}

function item(d: Doc, n: SyntaxNode): string {
  const parts = children(n).filter((c) => c.name !== "ListMark" && c.name !== "QuoteMark");
  const task = parts[0]?.name === "Task";
  // First line in the item, the rest as blocks.
  return `<li${task ? ' class="task"' : ""}>${parts.map((c, i) => (!i && /^(?:Paragraph|Task)$/.test(c.name) ? inline(d, c) : block(d, c))).join("")}</li>`;
}

function table(d: Doc, n: SyntaxNode): string {
  const rows = children(n);
  const line = rows.find((r) => r.name === "TableDelimiter");
  const align = line ? d.s.slice(line.from, line.to).trim().replace(/^\||\|$/g, "").split("|").map((a) => (/:\s*$/.test(a) ? (/^\s*:/.test(a) ? "c" : "r") : "")) : [];
  /** Empty cells have no node, so count the pipes. */
  const cells = (r: SyntaxNode) => {
    const out: string[] = [];
    let cell: string | null = null;
    for (const c of children(r)) {
      if (c.name === "TableCell") cell = inline(d, c).trim();
      else if (c.name === "TableDelimiter") {
        if (c.from > r.from || cell !== null) out.push(cell ?? "");
        cell = null;
      }
    }
    if (cell !== null) out.push(cell);
    return out;
  };
  const row = (r: SyntaxNode, el: string) => {
    const got = cells(r);
    return `<tr>${align.map((a, i) => `<${el}${a ? ` class="${a}"` : ""}>${got[i] ?? ""}</${el}>`).join("")}</tr>`;
  };
  const head = rows.find((r) => r.name === "TableHeader");
  return `<div class="mdtab"><table><thead>${head ? row(head, "th") : ""}</thead><tbody>${rows.filter((r) => r.name === "TableRow").map((r) => row(r, "td")).join("")}</tbody></table></div>`;
}

function block(d: Doc, n: SyntaxNode): string {
  const level = /^ATXHeading(\d)$/.exec(n.name)?.[1];
  if (level) return `<p class="mdh h${level}" role="heading" aria-level="${level}">${inline(d, n).trim()}</p>`;
  switch (n.name) {
    case "Paragraph":
      return `<p>${inline(d, n)}</p>`;
    case "BulletList":
      return `<ul>${children(n).map((c) => item(d, c)).join("")}</ul>`;
    case "OrderedList": {
      const start = parseInt(d.s.slice(n.from, n.from + 9), 10);
      return `<ol${start > 1 ? ` start="${start}"` : ""}>${children(n).map((c) => item(d, c)).join("")}</ol>`;
    }
    case "Blockquote": {
      const parts = children(n).filter((c) => c.name !== "QuoteMark");
      return `<blockquote>${parts.length === 1 && parts[0].name === "Paragraph" ? inline(d, parts[0]) : parts.map((c) => block(d, c)).join("")}</blockquote>`;
    }
    case "FencedCode": {
      const info = n.getChild("CodeInfo");
      // The first word is the language.
      const lang = (info ? d.s.slice(info.from, info.to).trim().split(/\s+/)[0] : "").replace(/[^\w+#.-]/g, "").replace(/^\.+/, "");
      return codeBlock(fenced(d, n), lang);
    }
    case "CodeBlock": {
      const text = children(n).filter((c) => c.name === "CodeText").map((c) => d.s.slice(c.from, c.to)).join("");
      // A fence that is indented too far is still code.
      return /^(?:`{3,}|~{3,})/.test(text) ? renderMarkdown(text) : codeBlock(text);
    }
    case "HorizontalRule":
      return "<hr>";
    case "Table":
      return table(d, n);
    case "HTMLBlock":
      return `<p>${d.s.slice(n.from, n.to).split(/(<[^>]*>)/).map((x, i) => (i % 2 ? tag(x) : esc(x))).join("").replace(/\n/g, "<br>")}</p>`;
    default:
      return "";
  }
}

/** Renders a streaming reply. Only new text is parsed. */
export function createRenderer(): (src: string) => string[] {
  let text = "";
  let tree: Tree | null = null;
  let done = new WeakMap<Tree, string>();
  return (src) => {
    const s = src.replace(/\r\n/g, "\n");
    const grown = tree !== null && s.startsWith(text);
    tree = parser.parse(s, grown ? TreeFragment.applyChanges(TreeFragment.addTree(tree!), [{ fromA: text.length, toA: text.length, fromB: text.length, toB: s.length }]) : undefined);
    text = s;
    if (!grown) done = new WeakMap();
    const blocks = children(tree.topNode);
    const d: Doc = { s, defs: new Map() };
    for (const n of blocks) {
      const [label, url] = n.name === "LinkReference" ? [n.getChild("LinkLabel"), n.getChild("URL")] : [];
      if (label && url) d.defs.set(named(s.slice(label.from, label.to)), s.slice(url.from, url.to));
    }
    return blocks.flatMap((n) => {
      // A later address can change older blocks.
      const known = d.defs.size || !n.tree ? undefined : done.get(n.tree);
      const html = known ?? block(d, n);
      if (n.tree && known === undefined && !d.defs.size) done.set(n.tree, html);
      return html || [];
    });
  };
}

/** Markdown to HTML, one string per block. */
export const renderBlocks = (src: string): string[] => createRenderer()(src);

/** Markdown to HTML. Open fences run to the end. */
export const renderMarkdown = (src: string): string => renderBlocks(src).join("");

/** Addresses and paths in plain text, with their places. */
export function placesIn(s: string): { at: number; end: number; to: Target }[] {
  const out: { at: number; end: number; to: Target }[] = [];
  for (let i = 0; i < s.length; i++) {
    const hit = placeAt(s.charCodeAt(i), i ? s[i - 1] : "\n", (n) => s.slice(i, i + n));
    if (!hit) continue;
    let end = i + hit[1];
    const raw = s.slice(i, end);
    // Some compilers write "a.ts(12,5)".
    const line = hit[0] === "Path" && /^\((\d+)(?:,\d+)*\)/.exec(s.slice(end, end + 24));
    if (line) end += line[0].length;
    out.push({ at: i, end, to: hit[0] === "Path" ? pathTarget(line ? `${raw}:${line[1]}` : raw) : { kind: "href", value: hit[0] === "URL" ? raw : `http://${raw}` } });
    i = end - 1;
  }
  return out;
}

/** Plain text with links. */
export function withLinks(s: string): string {
  let out = "";
  let from = 0;
  for (const { at, end, to } of placesIn(s)) {
    const text = esc(s.slice(at, end));
    out += esc(s.slice(from, at)) + (to.kind === "href" ? link(to, text, false) : `<span class="path" ${attrs(to)}>${text}</span>`);
    from = end;
  }
  return out + esc(s.slice(from));
}

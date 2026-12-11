// A small, safe Markdown renderer for agent replies. Everything is escaped
// first; only the constructs below become markup. No raw HTML, no images,
// links shown as text with their address (nothing in the chat navigates).

import { t } from "./i18n";
import { isAbsPath } from "./pathmenu";

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Looks like a project file path, so inline code can jump to it. */
const PATHISH = /^[\w.-]+(\/[\w.-]+)*\.[a-z0-9]{1,8}(:\d+)?$/i;

function inline(s: string): string {
  // Split out code spans first so nothing inside them is formatted.
  const parts = s.split(/(`[^`\n]+`)/g);
  return parts
    .map((p) => {
      if (p.length > 1 && p.startsWith("`") && p.endsWith("`")) {
        const c = p.slice(1, -1);
        if (PATHISH.test(c) && c.includes("/")) return `<code class="path" data-path="${esc(c)}">${esc(c)}</code>`;
        // A full path: a click shows it in its folder (lib/pathmenu.ts).
        if (isAbsPath(c)) return `<code class="path" data-abs="${esc(c)}">${esc(c)}</code>`;
        return `<code>${esc(c)}</code>`;
      }
      return esc(p)
        .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
        .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, "$1<i>$2</i>")
        .replace(/(^|[^\w_])_([^_\n]+)_(?!\w)/g, "$1<i>$2</i>")
        .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '$1 <span class="url">($2)</span>');
    })
    .join("");
}

/** A code block with its copy button (lib/copycode.ts copies the code element's text). */
export const codeBlock = (code: string, lang = "") =>
  `<div class="mdcode">${lang ? `<span class="lang">${esc(lang)}</span>` : ""}${copyButton()}<pre><code>${esc(code)}</code></pre></div>`;

export const copyButton = () => `<button type="button" class="cpy" data-copy aria-label="${esc(t("Copy code"))}">${esc(t("copy"))}</button>`;

/**
 * An opening code fence: three or more backticks or tildes, then an info string whose first
 * word is the language (```js title=x, ```{.python}). A backtick fence takes no backtick in it.
 */
function openFence(l: string): { indent: number; fence: string; lang: string } | null {
  const m = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(l);
  if (!m || (m[2][0] === "`" && m[3].includes("`"))) return null;
  return { indent: m[1].length, fence: m[2], lang: (m[3].trim().split(/\s+/)[0] ?? "").replace(/[^\w+#.-]/g, "").replace(/^\.+/, "") };
}

/** Markdown to HTML. `open` keeps an unclosed code fence open (while streaming). */
export const renderMarkdown = (src: string): string => renderBlocks(src).join("");

/** Markdown to HTML, one string per top-level block (paragraph, list, code block…). */
export function renderBlocks(src: string): string[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  while (i < lines.length) {
    const l = lines[i];
    // The closing fence is the same character, at least as long, so a ``` block inside a
    // ```` block stays inside it. The opening fence's indent comes off every line of the code.
    const fence = openFence(l);
    if (fence) {
      flush();
      const close = new RegExp(`^[ \\t]*${fence.fence[0] === "`" ? "`" : "~"}{${fence.fence.length},}\\s*$`);
      const dedent = new RegExp(`^[ \\t]{0,${fence.indent}}`);
      const body: string[] = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++].replace(dedent, ""));
      i++;
      out.push(codeBlock(body.join("\n"), fence.lang));
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) {
      flush();
      out.push(`<p class="mdh">${inline(h[2])}</p>`);
      i++;
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      flush();
      const ordered = /^\s*\d+[.)]\s+/.test(l);
      const start = Number(/^\s*(\d+)/.exec(l)?.[1] ?? 1);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let t = lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        i++;
        // A fence under an item ends the list here: it renders as a code block, and the list goes on after it.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) && !openFence(lines[i])) t += " " + lines[i++].trim();
        items.push(`<li>${inline(t)}</li>`);
      }
      out.push(ordered ? `<ol${start > 1 ? ` start="${start}"` : ""}>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*>\s?/.test(l)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      // A quote with a code fence in it renders its blocks; a plain quote stays one line of text.
      out.push(`<blockquote>${q.some((x) => openFence(x)) ? renderMarkdown(q.join("\n")) : inline(q.join(" "))}</blockquote>`);
      continue;
    }
    if (!l.trim()) {
      flush();
      i++;
      continue;
    }
    para.push(l.trim());
    i++;
  }
  flush();
  return out;
}

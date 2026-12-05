// A small, safe Markdown renderer for agent replies. Everything is escaped
// first; only the constructs below become markup. No raw HTML, no images,
// links shown as text with their address (nothing in the chat navigates).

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

/** Markdown to HTML. `open` keeps an unclosed code fence open (while streaming). */
export function renderMarkdown(src: string): string {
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
    const fence = /^\s*```\s*([\w+#.-]*)\s*$/.exec(l);
    if (fence) {
      flush();
      const lang = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<div class="mdcode">${lang ? `<span class="lang">${esc(lang)}</span>` : ""}<pre><code>${esc(body.join("\n"))}</code></pre></div>`);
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
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let t = lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) t += " " + lines[i++].trim();
        items.push(`<li>${inline(t)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*>\s?/.test(l)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${inline(q.join(" "))}</blockquote>`);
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
  return out.join("");
}

// Code blocks in replies: ``` and ~~~ fences of any length (the closing fence matches the
// opening one), and a copy button that copies the code exactly as written.
import { describe, expect, it, vi } from "vitest";
import { codeBlock, renderMarkdown } from "./markdown";
import { blockCode, copyFrom, onCopyClick } from "./copycode";

const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** The code of every block, as the page's text would read it. */
const codes = (html: string) => [...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)].map((m) => unesc(m[1]));
const md = (...lines: string[]) => renderMarkdown(lines.join("\n"));

describe("code fences", () => {
  it("renders three backticks, four backticks and tildes as code blocks", () => {
    for (const f of ["```", "````", "~~~", "~~~~~"]) {
      const html = md("before", `${f}ps1`, "Get-ChildItem", f, "after");
      expect(codes(html), f).toEqual(["Get-ChildItem"]);
      expect(html, f).toContain('<span class="lang">ps1</span>');
      expect(html, f).toContain("<p>after</p>");
    }
  });

  it("keeps a ``` block inside a ```` block", () => {
    expect(codes(md("````md", "Use this:", "```ts", "const a = 1;", "```", "Done.", "````", "after"))).toEqual(["Use this:\n```ts\nconst a = 1;\n```\nDone."]);
  });

  it("closes only on the same character, at least as long", () => {
    expect(codes(md("~~~", "a", "```", "b", "~~~"))).toEqual(["a\n```\nb"]);
    expect(codes(md("````", "a", "```", "b", "`````"))).toEqual(["a\n```\nb"]);
  });

  it("takes an info string after the language, and ignores what it cannot use", () => {
    const html = md("```js title=x", "const a = 1;", "```", "after text");
    expect(codes(html)).toEqual(["const a = 1;"]);
    expect(html).toContain('<span class="lang">js</span>');
    expect(html).toContain("<p>after text</p>");
    expect(codes(md("```{.python}", "x = 1", "```"))).toEqual(["x = 1"]);
    expect(md("```{.python}", "x", "```")).toContain('<span class="lang">python</span>');
    // A tilde fence may have a backtick in its info string; a backtick fence may not.
    expect(codes(md("~~~ a`b", "ok", "~~~"))).toEqual(["ok"]);
  });

  it("keeps a fence under a list item in that item, and the list goes on after it", () => {
    const html = md("1. Run:", "   ```sh", "   npm i", "   ```", "2. Then start it");
    expect(codes(html)).toEqual(["npm i"]);
    expect(html).toMatch(/^<ol><li>Run:<div class="mdcode">.*<\/div><\/li><li>Then start it<\/li><\/ol>$/s);
  });

  it("renders a fence inside a quote", () => {
    expect(codes(md("> ```", "> q", "> ```"))).toEqual(["q"]);
  });

  it("takes the opening fence's indent off the code", () => {
    expect(codes(md("  ```", "  if (x) {", "      y();", "  }", "  ```"))).toEqual(["if (x) {\n    y();\n}"]);
  });

  it("takes tab-indented fences too", () => {
    expect(codes(md("\t```js", "\tx", "\t```"))).toEqual(["x"]);
  });

  it("an unclosed fence (a reply still streaming) stays a code block", () => {
    expect(codes(md("```sh", "npm run"))).toEqual(["npm run"]);
  });

  it("every block has a labelled copy button", () => {
    expect(md("```", "x", "```")).toMatch(/<button type="button" class="cpy" data-copy aria-label="Copy code">copy<\/button>/);
  });
});

describe("copy", () => {
  const code = 'Get-ChildItem -Path "C:\\Program Files" | Where-Object { $_.Length -gt 1kb }\n<a href="x">&amp;</a>\n\ttab\tline  ';

  /** A rendered block's button, its code element holding what the page shows. */
  function rendered(src: string) {
    const shown = codes(codeBlock(src))[0];
    const codeEl = { textContent: shown };
    const block = { querySelector: (s: string) => (s === "pre > code" ? codeEl : null) };
    const attrs: Record<string, string> = { "aria-label": "Copy code" };
    const btn = {
      textContent: "copy",
      classList: new Set<string>(),
      getAttribute: (k: string) => attrs[k] ?? null,
      setAttribute: (k: string, v: string) => void (attrs[k] = v),
      closest: (s: string) => (s === ".mdcode" ? block : s === "button[data-copy]" ? btn : null),
    };
    (btn.classList as unknown as { remove: (c: string) => void }).remove = (c: string) => void btn.classList.delete(c);
    return btn as unknown as HTMLElement & { textContent: string };
  }

  it("copies a multi-line block with special characters exactly, with no label or added newline", async () => {
    const writes: string[] = [];
    vi.stubGlobal("navigator", { clipboard: { writeText: async (s: string) => void writes.push(s) } });
    const btn = rendered(code);
    expect(blockCode(btn)).toBe(code);
    expect(onCopyClick({ target: btn, stopPropagation: () => {} } as unknown as MouseEvent)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(writes).toEqual([code]);
    expect(btn.textContent).toBe("copied");
    // Screen readers read the label, so it says it too.
    expect(btn.getAttribute("aria-label")).toBe("Copied");
    vi.unstubAllGlobals();
  });

  it("a second click while it says copied still puts the label back", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => {} } });
    const btn = rendered("x");
    await copyFrom(btn, "x");
    await copyFrom(btn, "x");
    vi.advanceTimersByTime(2000);
    expect(btn.getAttribute("aria-label")).toBe("Copy code");
    expect(btn.textContent).toBe("copy");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("says when the clipboard refused", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => Promise.reject(new Error("denied")) } });
    const btn = rendered("x");
    expect(await copyFrom(btn, "x")).toBe(false);
    expect(btn.textContent).toBe("failed");
    vi.unstubAllGlobals();
  });
});

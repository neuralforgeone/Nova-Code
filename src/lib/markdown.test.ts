// Tests how replies look: links, tables, lists and pictures.

import { describe, expect, it } from "vitest";
import { createRenderer, renderBlocks, renderMarkdown, withLinks } from "./markdown";

const md = (...lines: string[]) => renderMarkdown(lines.join("\n"));
/** Link targets in order: "href …", "path …" or "abs …". */
const targets = (html: string) => [...html.matchAll(/ data-(href|path|abs)="([^"]*)"/g)].map((m) => `${m[1]} ${m[2].replace(/&amp;/g, "&").replace(/&quot;/g, '"')}`);
/** Text without markup. */
const words = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("addresses in a reply", () => {
  it("are links however the agent writes them", () => {
    expect(targets(md("See [the pull request](https://github.com/a/b/pull/12)."))).toEqual(["href https://github.com/a/b/pull/12"]);
    expect(targets(md("See https://example.com/docs."))).toEqual(["href https://example.com/docs"]);
    expect(targets(md("See <https://example.com/new>, or www.example.com!"))).toEqual(["href https://example.com/new", "href https://www.example.com"]);
    expect(targets(md("It runs on `http://localhost:5173/login`."))).toEqual(["href http://localhost:5173/login"]);
    expect(targets(md("Open localhost:5173/login or 127.0.0.1:3000."))).toEqual(["href http://localhost:5173/login", "href http://127.0.0.1:3000"]);
    expect(targets(md("https://example.com/a_(b)?x=1&y=2"))).toEqual(["href https://example.com/a_(b)?x=1&y=2"]);
  });

  it("are whole: with their port, their query and their brackets, but without the sentence around them", () => {
    const one = (s: string) => targets(md(s)).map((x) => x.replace("href ", ""));
    expect(one("The dev server runs on http://localhost:5173/login.")).toEqual(["http://localhost:5173/login"]);
    expect(one("See https://example.com:8080/x?y=1&z=2#top, or http://192.168.1.4:3000!")).toEqual(["https://example.com:8080/x?y=1&z=2#top", "http://192.168.1.4:3000"]);
    expect(one("https://example.com?x=1")).toEqual(["https://example.com?x=1"]);
    expect(one("(https://en.wikipedia.org/wiki/Map_(disambiguation))")).toEqual(["https://en.wikipedia.org/wiki/Map_(disambiguation)"]);
    expect(one("**https://a.dev/b** and _https://a.dev/c_ and url=https://a.dev/d;")).toEqual(["https://a.dev/b", "https://a.dev/c", "https://a.dev/d"]);
    expect(one("| a |\n|---|\n| https://a.dev/b | https://")).toEqual(["https://a.dev/b"]);
  });

  it("say where they go when their words do not, and never move the window itself", () => {
    const html = md("[docs](https://example.com/x)");
    expect(html).toContain('data-tip="https://example.com/x"');
    expect(words(html)).toBe("docs");
    expect(html).not.toMatch(/ href=/);
    expect(md("https://example.com/x")).not.toContain("data-tip");
  });

  it("take no other kind of address", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "mailto:a@b.c"]) {
      const html = md(`[x](${bad})`);
      expect(targets(html), bad).toEqual([]);
      expect(words(html), bad).toContain(bad);
    }
    expect(targets(md("Write to ada@example.com about localhost or version 1.2.3"))).toEqual([]);
  });
});

describe("paths in a reply", () => {
  it("can be clicked in the text itself, not only in backticks", () => {
    expect(targets(md("C:\\Users\\ada\\Desktop\\NovaCode_0.1.17-map.5_x64-setup.exe"))).toEqual(["abs C:\\Users\\ada\\Desktop\\NovaCode_0.1.17-map.5_x64-setup.exe"]);
    expect(targets(md("Look at src/lib/chat.ts:373, then at .github/workflows/build.yml."))).toEqual(["path src/lib/chat.ts:373", "path .github/workflows/build.yml"]);
    expect(targets(md("It is in C:/Users/ada/a.md and ~/notes/todo.md (new)."))).toEqual(["abs C:/Users/ada/a.md", "abs ~/notes/todo.md"]);
    expect(targets(md("`src\\lib\\chat.ts:12`"))).toEqual(["path src/lib/chat.ts:12"]);
    expect(targets(md("`src/lib/`"))).toEqual(["path src/lib/"]);
  });

  it("keep their backslashes and underscores, which mean something else in Markdown", () => {
    expect(targets(md("C:\\Users\\ada\\_notes\\HANDOFF.md"))).toEqual(["abs C:\\Users\\ada\\_notes\\HANDOFF.md"]);
    expect(words(md("src/__tests__/a_b_c.ts"))).toBe("src/__tests__/a_b_c.ts");
  });

  it("may have spaces, on a line of their own or in a folder's name", () => {
    expect(targets(md("The app:", "", "C:\\Program Files\\Nova Code\\my app.exe"))).toEqual(["abs C:\\Program Files\\Nova Code\\my app.exe"]);
    expect(targets(md("Start C:\\Program Files\\NovaCode\\novacode.exe, then src/a.ts opens."))).toEqual(["abs C:\\Program Files\\NovaCode\\novacode.exe", "path src/a.ts"]);
    expect(targets(md("Copy C:\\a\\b.txt to D:\\x\\c.txt."))).toEqual(["abs C:\\a\\b.txt", "abs D:\\x\\c.txt"]);
  });

  it("are not found where there are none", () => {
    const none = "This and/or that, 24/7, TCP/IP, HTTP/1.1, 1/2.5, km/h, see github.com/a/b.ts and example.com/index.html, .json/.txt, e.g. a/b or x/y.";
    expect(targets(md(none))).toEqual([]);
    expect(targets(md("`pnpm test` and `a.b.c` and `Math.max`"))).toEqual([]);
  });

  it("are links with words of their own too", () => {
    expect(targets(md("[the state](src/state.ts#L40), [chat](./src/lib/chat.ts#L3-L9), [design](docs/design/DESIGN.md)"))).toEqual(["path src/state.ts:40", "path src/lib/chat.ts:3", "path docs/design/DESIGN.md"]);
    expect(targets(md("[a](C:\\Users\\ada\\a.md) [b](file:///C:/Users/ada/My%20Files/b.md) [c](<C:\\My Files\\c.md>) [d](C:\\My Files\\d.md)"))).toEqual(["abs C:\\Users\\ada\\a.md", "abs C:/Users/ada/My Files/b.md", "abs C:\\My Files\\c.md", "abs C:\\My Files\\d.md"]);
    expect(words(md("[the state](src/state.ts#L40)"))).toBe("the state");
  });
});

describe("pictures in a reply", () => {
  it("are shown from this computer, with their words, and can be clicked until they are there", () => {
    const html = md("Before.", "", "![the map with a card](C:\\Users\\ada\\My Pictures\\map.png)");
    expect(html).toContain('<span class="mdimg" data-img="C:\\Users\\ada\\My Pictures\\map.png" data-alt="the map with a card">');
    expect(targets(html)).toEqual(["abs C:\\Users\\ada\\My Pictures\\map.png"]);
    expect(md("![chart](out/chart.svg)")).toContain('data-img="out/chart.svg"');
  });

  it("are never fetched from the web: the address could carry what the agent read", () => {
    const html = md("![logo](https://example.com/logo.png?d=secret)");
    expect(html).not.toMatch(/<img|data-img/);
    expect(targets(html)).toEqual(["href https://example.com/logo.png?d=secret"]);
    expect(words(html)).toBe("logo");
  });
});

describe("tables in a reply", () => {
  it("are tables, with their alignment", () => {
    const html = md("| file | before | after |", "|---|---:|:---:|", "| `src/a.ts` | 155 | **322** |", "| b | 1 | 2 |");
    expect(html).toContain('<table><thead><tr><th>file</th><th class="r">before</th><th class="c">after</th></tr></thead><tbody>');
    expect(html).toContain('<td class="r">155</td><td class="c"><b>322</b></td></tr>');
    expect(targets(html)).toEqual(["path src/a.ts"]);
    expect(html).not.toContain("|");
  });

  it("keep their columns when a cell is empty or missing", () => {
    const html = md("| | before | after |", "|---|---|---|", "| a | | 2 |", "| b |", "| c | 1 | 2 | 3 |");
    const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map((c) => c[1]));
    expect(rows).toEqual([["", "before", "after"], ["a", "", "2"], ["b", "", ""], ["c", "1", "2"]]);
  });

  it("need no pipes at the ends, and take a line break and a pipe in a cell", () => {
    const html = md("a | b", "--- | ---", "one<br>two | x \\| y");
    expect(html).toContain("<td>one<br>two</td><td>x | y</td>");
  });
});

describe("lists in a reply", () => {
  it("lie in each other", () => {
    expect(md("- a", "  - b", "    - c", "- d")).toBe("<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>");
  });

  it("keep their numbers when an item has points or code of its own", () => {
    const html = md("1. first", "2. second", "   - under it", "3. third", "", "   ```sh", "   npm i", "   ```", "4. fourth");
    expect([...html.matchAll(/<ol/g)]).toHaveLength(1);
    expect(html).toContain("<li>second<ul><li>under it</li></ul></li>");
    expect(html).toMatch(/<li>third<div class="mdcode">.*npm i.*<\/div><\/li><li>fourth<\/li><\/ol>$/);
    expect(md("4. d", "5. e")).toBe('<ol start="4"><li>d</li><li>e</li></ol>');
  });

  it("show what is done and what is open", () => {
    const html = md("- [x] links", "- [ ] pictures");
    expect(html).toBe('<ul><li class="task"><span class="mdbox on">[x]</span> links</li><li class="task"><span class="mdbox">[ ]</span> pictures</li></ul>');
  });
});

describe("the rest of Markdown", () => {
  it("knows rules, struck words, headings of every size and quotes", () => {
    expect(md("a", "", "---", "", "b")).toBe("<p>a</p><hr><p>b</p>");
    // Under a line it is a rule, not a heading.
    expect(md("a", "---")).toBe("<p>a</p><hr>");
    expect(md("~~old~~ new")).toBe("<p><s>old</s> new</p>");
    for (const n of [1, 2, 3, 4, 5, 6]) expect(md("#".repeat(n) + " Title")).toBe(`<p class="mdh h${n}" role="heading" aria-level="${n}">Title</p>`);
    expect(md("> said **so**")).toBe("<blockquote>said <b>so</b></blockquote>");
  });

  it("keeps the lines an agent broke on purpose, and joins the ones it only wrapped", () => {
    expect(md("Zoom: 3", "Pan: 4")).toBe("<p>Zoom: 3<br>Pan: 4</p>");
    expect(md("one  ", "two")).toBe("<p>one<br>two</p>");
    const long = "This line is long enough that somebody wrapped it at the width of a page";
    expect(md(long, "and went on here.")).toBe(`<p>${long} and went on here.</p>`);
  });

  it("shows brackets that are no link as they are", () => {
    expect(words(md("Take items[0] and [this] and [x] too, see [1]."))).toBe("Take items[0] and [this] and [x] too, see [1].");
  });

  it("follows links that name their address further down", () => {
    expect(targets(md("See [the docs][d].", "", "[d]: https://example.com/d"))).toEqual(["href https://example.com/d"]);
    expect(words(md("See [the docs][d].", "", "[d]: https://example.com/d"))).toBe("See the docs.");
  });
});

describe("text that wants to be more than text", () => {
  const TAGS = /<\/?(?:p|b|i|s|code|pre|span|button|div|ul|ol|li|table|thead|tbody|tr|th|td|blockquote|hr|br|a|kbd|sub|sup)(?: (?:class|start|role|aria-level|aria-label|tabindex|type|data-copy|data-href|data-path|data-abs|data-img|data-alt|data-tip)(?:="[^"<>]*")?)*>/g;
  it("never becomes markup", () => {
    const hostile = [
      "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", '[a](https://x.com/" onmouseover="alert(1))', '![a" onerror="x](C:\\a"b.png)', '`C:\\x" onclick="alert(1)`', '<https://x.com/"onclick="x>',
      "| <svg onload=alert(1)> | b |\n|---|---|\n| <b onclick=x>c</b> | `<i>` |", "- <a href=javascript:x>y</a>", "> <iframe src=x>", "# <h1>x", "```js\"><script>\nx\n```", '[x]: https://a.b/"><script>\n\n[x]', "<div>\n<p onclick=x>block</p>\n</div>",
      "&lt;script&gt; &#60;b&#62;", 'C:\\a\\"><img src=x>', 'src/a.ts"><b>', "<br onclick=x>", "<kbd onclick=x>k</kbd>",
    ];
    for (const s of hostile) {
      const html = renderMarkdown(s);
      const left = html.replace(TAGS, "");
      expect(left, s).not.toMatch(/[<>"]/);
    }
  });

  it("keeps the few harmless tags agents use", () => {
    expect(md("a<br>b <kbd>Ctrl</kbd> x<sup>2</sup>")).toBe("<p>a<br>b <kbd>Ctrl</kbd> x<sup>2</sup></p>");
    expect(md("a <!-- not said --> b")).toBe("<p>a  b</p>");
  });
});

describe("a reply that streams in", () => {
  const reply = [
    "## What changed", "", "The docs are at https://example.com/docs, see `src/state.ts:12` and C:\\Users\\ada\\_notes\\a.md.", "", "| file | after |", "|---|---:|", "| `src/a.ts` | **322** |", "", "1. first", "2. second", "   - under it", "", "   ```sh", "   npm i", "   ```", "3. third", "", "- [x] done", "- [ ] open", "", "> quote", "", "![map](C:\\a b\\map.png)", "", "---", "", "Zoom: 3", "Pan: 4", "",
  ].join("\n");

  it("looks at every moment as if it had come at once", () => {
    const grow = createRenderer();
    for (let n = 1; n <= reply.length; n++) expect(grow(reply.slice(0, n)), JSON.stringify(reply.slice(Math.max(0, n - 30), n))).toEqual(renderBlocks(reply.slice(0, n)));
    // Other text starts over.
    expect(grow("new")).toEqual(["<p>new</p>"]);
  });

  it("stays quick when it gets long: only what is new is read", () => {
    const long = (reply + "\n").repeat(110);
    const grow = createRenderer();
    grow(long);
    const time = (run: () => void) => {
      const t = performance.now();
      run();
      return performance.now() - t;
    };
    // Compared with a full render, so a busy computer does not matter.
    let more = 0;
    let all = 0;
    for (let n = 1; n <= 12; n++) {
      const now = long + "word ".repeat(n);
      more += time(() => grow(now));
      all += time(() => createRenderer()(now));
    }
    expect(more).toBeLessThan(all / 3);
  });
});

describe("plain text: a command's output, an error, what the user wrote", () => {
  const found = (s: string) => targets(withLinks(s));

  it("has its addresses and paths as links", () => {
    expect(found("  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host")).toEqual(["href http://localhost:5173/"]);
    expect(found("listening on localhost:3000")).toEqual(["href http://localhost:3000"]);
    expect(found("Wrote C:\\work\\out\\a.txt and dist/index.html")).toEqual(["abs C:\\work\\out\\a.txt", "path dist/index.html"]);
    expect(found("Error 402: see https://example.com/billing.")).toEqual(["href https://example.com/billing"]);
    // A whole line that is a path with spaces.
    expect(found("done\r\nC:\\My Files\\a b.txt\r\nend")).toEqual(["abs C:\\My Files\\a b.txt"]);
  });

  it("knows the places compilers and tests name", () => {
    expect(found("src/a.ts(12,5): error TS2322: x")).toEqual(["path src/a.ts:12"]);
    expect(found("  --> src/main.rs:7:13")).toEqual(["path src/main.rs:7:13"]);
    expect(found(" ❯ src/lib/a.test.ts:12:35")).toEqual(["path src/lib/a.test.ts:12:35"]);
    expect(withLinks("src/a.ts(12,5): x")).toBe('<span class="path" data-path="src/a.ts:12">src/a.ts(12,5)</span>: x');
    expect(found("C:\\w\\a b\\bvh.cpp(133,24): error C2065")).toEqual(["abs C:\\w\\a b\\bvh.cpp:133"]);
    expect(found("C:\\w\\x.targets(24): error MSB4019")).toEqual(["abs C:\\w\\x.targets:24"]);
    expect(found("copied C:\\w\\report.final(1).txt")).toEqual(["abs C:\\w\\report.final(1).txt"]);
  });

  it("takes a path in quotes whole", () => {
    expect(found('"C:/Program Files/7-Zip/7z.exe" x')).toEqual(["abs C:/Program Files/7-Zip/7z.exe"]);
    expect(found("cd 'C:\\My Files\\app' && ls")).toEqual(["abs C:\\My Files\\app"]);
    expect(found('cd "/c/Users/ada/My Files/app"')).toEqual(["abs C:/Users/ada/My Files/app"]);
    expect(targets(md('Run "C:/My Files/a b.exe" now.'))).toEqual(["abs C:/My Files/a b.exe"]);
    // Web server paths and markup are not files.
    for (const s of ['href="/api/download/x"', "Route::get('/admin/products/index.php')", '<path d="M0 0"/><b title="/x/y">', "/admin/products/index.php", "'/\\s+/u'"]) expect(found(s), s).toEqual([]);
    // A quoted command or sentence is not a path.
    expect(found('"C:/tools/x.exe --all b"')).toEqual(["abs C:/tools/x.exe"]);
    expect(found('"C:/a/b.txt is missing"')).toEqual(["abs C:/a/b.txt"]);
    expect(found("wrote \`C:\\a\\b.md\`")).toEqual(["abs C:\\a\\b.md"]);
  });

  it("knows how Git Bash and JSON write a drive", () => {
    expect(found('{"file":"C:\\\\Users\\\\ada\\\\a.txt"}')).toEqual(["abs C:\\Users\\ada\\a.txt"]);
    expect(found("cd /c/Users/ada/work/a.ts")).toEqual(["abs C:/Users/ada/work/a.ts"]);
    expect(targets(md("It is in `/c/Users/ada/a.md`, or /d/Users/x/b.md."))).toEqual(["abs C:/Users/ada/a.md", "abs D:/Users/x/b.md"]);
    expect(found("GET /c/orders/1.json")).toEqual([]);
  });

  it("stays the text it is", () => {
    const text = "a <b> & \"c\"\n\n  1.2.3 and/or 12/31/2026 origin/main **x** `y` [z](w)\n\tC:\\a\\<x>\r\nhttps://a.b/?x=1&y=2 end  ";
    expect(words(withLinks(text))).toBe(text);
    expect(found("1.2.3 and/or 12/31/2026 origin/main a/b n/a I/O")).toEqual([]);
    expect(withLinks('C:\\a"><img src=x>').replace(/<span class="path"[^<>]*>|<\/span>/g, "")).not.toMatch(/[<>"]/);
  });

  it("does not take long", () => {
    const out = "src/lib/some/file.test.ts:120:33 passed in 12 ms, see https://example.com/a and C:\\Users\\ada\\x.log\n".repeat(600);
    withLinks(out);
    const t = performance.now();
    withLinks(out);
    expect(performance.now() - t).toBeLessThan(150);
  });
});

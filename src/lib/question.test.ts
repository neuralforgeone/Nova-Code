// Tests the options of a question.

import { describe, expect, it } from "vitest";
import { isRecommended, optionName, previewHtml } from "./question";

describe("the option the agent recommends", () => {
  it("is known by its mark or by the end of its name, which then needs no words for it", () => {
    for (const label of ["Tabs (Recommended)", "Tabs (recommended) ", "Tabs (Önerilen)", "Tabs (önerilir)"]) {
      expect(isRecommended({ label }), label).toBe(true);
      expect(optionName({ label }), label).toBe("Tabs");
    }
    expect(isRecommended({ label: "Tabs", recommended: true })).toBe(true);
    expect(optionName({ label: "Tabs", recommended: true })).toBe("Tabs");
  });

  it("is not one that only speaks of it", () => {
    expect(isRecommended({ label: "Recommended settings" })).toBe(false);
    expect(optionName({ label: "Recommended settings" })).toBe("Recommended settings");
    expect(optionName({ label: "(Recommended)" })).toBe("(Recommended)");
  });
});

describe("what an option looks like", () => {
  it("keeps a drawing as it was drawn", () => {
    const drawn = "+------+\n| Save |  # not a title\n+------+\n- a  <b>";
    expect(previewHtml(drawn)).toBe("<pre>+------+\n| Save |  # not a title\n+------+\n- a  &lt;b&gt;</pre>");
  });

  it("joins the lines of a frame", () => {
    expect(previewHtml("┌──┐\n└──┘")).toBe('<pre class="draw">┌──┐\n└──┘</pre>');
    expect(previewHtml("```\n┌──┐\n└──┘\n```")).toContain('<pre class="draw"><code>');
    expect(previewHtml("```\nplain\n```")).toContain("<pre><code>");
  });

  it("shows code as code when it is fenced, with the words around it", () => {
    const html = previewHtml("In `a.ts`:\n\n```ts\nconst a = 1;\n```");
    expect(html).toContain('<div class="mdcode"><span class="lang">ts</span>');
    expect(html).toContain("<p>In <code");
  });
});

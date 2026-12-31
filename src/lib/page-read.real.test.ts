// Tests what the agent reads from a real page.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM, realPage, type RealPage } from "./realpage-testkit";

describe.skipIf(!CHROMIUM)("the page snapshot on a real page", { timeout: 60_000 }, () => {
  let p: RealPage;
  beforeAll(async () => void (p = await realPage()), 40_000);
  afterAll(() => p?.close(), 40_000);

  // Roles
  it("a dialog's heading and buttons are listed, not lost inside the dialog", async () => {
    await p.show(`<div role="dialog"><h2>Delete?</h2><button>Yes</button></div>`);
    expect(await p.read()).toEqual(['heading "Delete?"', 'button "Yes" [ref=e1]']);
  });

  it("a named dialog or menu is one line with its name, then its content", async () => {
    await p.show(`<h2 id="t">Delete?</h2><div role="dialog" aria-labelledby="t"><button>Yes</button></div><ul role="menu" aria-label="File"><li role="menuitem">Open</li><li role="menuitem">Save</li></ul>`);
    expect(await p.read()).toEqual([
      'heading "Delete?"',
      'dialog "Delete?"',
      'button "Yes" [ref=e1]',
      'menu "File"',
      'menuitem "Open" [ref=e2]',
      'menuitem "Save" [ref=e3]',
    ]);
  });

  it("a tablist is a named container, its tabs are things to use", async () => {
    await p.show(`<div role="tablist" aria-label="Tabs"><button role="tab">One</button><button role="tab">Two</button></div>`);
    expect(await p.read()).toEqual(['tablist "Tabs"', 'tab "One" [ref=e1]', 'tab "Two" [ref=e2]']);
  });

  it("presentation and unnamed landmarks are not lines, their content is", async () => {
    await p.show(`<div role="presentation"><button>Go</button></div><nav><a href="/a">A</a></nav><table><tr><td>cell</td></tr></table>`);
    expect(await p.read()).toEqual(['button "Go" [ref=e1]', 'link "A" [ref=e2]', 'text: cell']);
  });

  it("a thing inside a thing is listed on its own, and the outer name leaves its text out", async () => {
    await p.show(`<div role="treeitem">Folder <a href="/docs">Docs</a></div>`);
    expect(await p.read()).toEqual(['treeitem "Folder" [ref=e1]', 'link "Docs" [ref=e2]']);
  });

  it("a combobox that wraps an input lists the input, not the wrapper", async () => {
    await p.show(`<div role="combobox" aria-expanded="false" aria-label="Search"><input aria-label="Query"></div>`);
    expect(await p.read()).toEqual(['textbox "Query" [ref=e1]']);
  });

  it("an alert is a line, and what is inside it is listed only when it is a thing to use", async () => {
    await p.show(`<div role="alert">Saved <button>Undo</button></div>`);
    expect(await p.read()).toEqual(['alert "Saved"', 'button "Undo" [ref=e1]']);
  });

  // Text
  it("inline text stays one line across an inline element", async () => {
    await p.show(`<p>Total: <strong>42</strong> items left</p>`);
    expect(await p.read()).toEqual(["text: Total: 42 items left"]);
  });

  it("text around a link is in order: the link is its own line", async () => {
    await p.show(`<ul><li>Buy <a href="/buy">now</a> today</li></ul>`);
    expect(await p.read()).toEqual(["text: Buy", 'link "now" [ref=e1]', "text: today"]);
  });

  it("text around a block is three lines, in order", async () => {
    await p.show(`<div>Hello<div>inner</div>bye</div>`);
    expect(await p.read()).toEqual(["text: Hello", "text: inner", "text: bye"]);
  });

  it("an inline-block with text belongs to the text around it, an image is a line", async () => {
    await p.show(`<p>Logo <img alt="Acme"> here <span style="display:inline-block">now</span></p>`);
    expect(await p.read()).toEqual(['text: Logo', 'img "Acme"', "text: here now"]);
  });

  it("hidden text never shows, and empty text is not a line", async () => {
    await p.show(`<p>Shown<span hidden>Secret</span><span style="display:none">Gone</span><span aria-hidden="true">Ghost</span></p><div><span> </span></div>`);
    expect(await p.read()).toEqual(["text: Shown"]);
  });

  it("a text line is at most 300 characters and ends with an ellipsis when cut", async () => {
    await p.show(`<p>${"word ".repeat(120)}</p>`);
    const [line] = await p.read();
    expect(line.length).toBeLessThanOrEqual(300);
    expect(line.endsWith("…")).toBe(true);
  });

  // States
  it("checked, mixed, disabled, read-only, expanded and the other states show after the ref", async () => {
    await p.show(`<input type="checkbox" aria-label="Email me" checked>
      <input type="checkbox" aria-label="All" id="all"><script>all.indeterminate = true</script>
      <fieldset disabled><button>Save</button></fieldset>
      <input aria-label="ID" value="7" readonly>
      <button aria-expanded="true" aria-label="Menu">M</button>
      <details><summary>More info</summary>x</details>
      <div role="option" aria-selected="true">Norway</div>
      <button aria-pressed="true">Bold</button>
      <a href="/a" aria-current="page">Home</a>
      <input aria-label="Age" aria-invalid="true" value="x">`);
    expect(await p.read()).toEqual([
      'checkbox "Email me" [ref=e1] (checked)',
      'checkbox "All" [ref=e2] (mixed)',
      'button "Save" [ref=e3] (disabled)',
      'textbox "ID" [ref=e4] (read-only) value="7"',
      'button "Menu" [ref=e5] (expanded)',
      'button "More info" [ref=e6] (collapsed)',
      'option "Norway" [ref=e7] (selected)',
      'button "Bold" [ref=e8] (pressed)',
      'link "Home" [ref=e9] (current)',
      'textbox "Age" [ref=e10] (invalid) value="x"',
    ]);
  });

  it("the focused field is marked, and a password field shows no value", async () => {
    await p.show(`<input aria-label="Pin" type="password" value="1234"><input aria-label="Name" id="f"><script>f.focus()</script>`);
    expect(await p.read()).toEqual(['textbox "Pin" [ref=e1] (password)', 'textbox "Name" [ref=e2] [focused]']);
  });

  it("a field's value is listed up to 80 characters", async () => {
    await p.show(`<input aria-label="Long" value="${"x".repeat(120)}">`);
    const [line] = await p.read();
    expect(line.match(/value="(x*)"/)?.[1].length).toBe(80);
  });

  it("a select lists its value and up to 20 options, then how many are left", async () => {
    await p.show(`<label for="c">Country</label><select id="c"><option>Sweden</option><option selected>Norway</option><option>Denmark</option></select>
      <select aria-label="Pick"><option>a</option>${Array.from({ length: 25 }, (_, i) => `<option>o${i + 1}</option>`).join("")}</select>`);
    const [country, pick] = await p.read();
    expect(country).toBe('combobox "Country" [ref=e1] value="Norway" options="Sweden | Norway | Denmark"');
    expect(pick).toBe(`combobox "Pick" [ref=e2] value="a" options="a | ${Array.from({ length: 19 }, (_, i) => `o${i + 1}`).join(" | ")} | … 6 more"`);
  });

  it("a select without a label is named by its name attribute, never by its options", async () => {
    await p.show(`<select name="country"><option>Sweden</option></select>`);
    expect(await p.read()).toEqual(['combobox "country" [ref=e1] value="Sweden" options="Sweden"']);
  });

  it("range is a slider, number a spinbutton, file a file, the button types buttons, hidden is left out", async () => {
    await p.show(`<input type="range" aria-label="Volume" min="0" max="10" value="4">
      <input type="number" aria-label="Qty" value="2">
      <input type="file" aria-label="Upload">
      <input type="submit" value="Send"><input type="reset"><input type="image" alt="Search"><input type="button" value="Tap">
      <input type="hidden" name="t" value="x"><input type="email" aria-label="Mail">`);
    expect(await p.read()).toEqual([
      'slider "Volume" [ref=e1] value="4"',
      'spinbutton "Qty" [ref=e2] value="2"',
      'file "Upload" [ref=e3]',
      'button "Send" [ref=e4]',
      'button "Reset" [ref=e5]',
      'button "Search" [ref=e6]',
      'button "Tap" [ref=e7]',
      'textbox "Mail" [ref=e8]',
    ]);
  });

  it("a field's name: aria-labelledby, aria-label, its label, placeholder, title, then the name attribute", async () => {
    await p.show(`<span id="a" hidden>Your</span><span id="b" hidden>email</span><input aria-labelledby="a b">
      <label for="l">Label text</label><input id="l" aria-label="Aria name">
      <input placeholder="Search" title="Find">
      <input name="q">`);
    expect(await p.read()).toEqual(['textbox "Your email" [ref=e1]', 'textbox "Aria name" [ref=e2]', 'textbox "Search" [ref=e3]', 'textbox "q" [ref=e4]']);
  });

  // Clickable things
  it("an element with an onclick, a tabindex of 0 or more, or a pointer cursor is clickable", async () => {
    await p.show(`<div onclick="go()">Archive</div><span tabindex="0">Open</span><div><span style="cursor:pointer">Star</span></div><div style="cursor:pointer"><span>Child</span></div>`);
    expect(await p.read()).toEqual([
      'clickable "Archive" [ref=e1]',
      'clickable "Open" [ref=e2]',
      'clickable "Star" [ref=e3]',
      'clickable "Child" [ref=e4]',
    ]);
  });

  it("a clickable element is not one when it holds a thing, has no name, or is in a thing", async () => {
    await p.show(`<div onclick="go()"><a href="/a">Link</a></div><div onclick="go()" style="width:20px;height:20px"></div><button><span onclick="go()">Go</span></button>`);
    expect(await p.read()).toEqual(['link "Link" [ref=e1]', 'button "Go" [ref=e2]']);
  });

  it("a visible label whose checkbox or radio is hidden is that control, with its state, and the ref is on the label", async () => {
    await p.show(`<label>Agree <input type="checkbox" checked style="display:none"></label><label>Yes <input type="radio" name="r" style="display:none"></label>`);
    expect(await p.read()).toEqual(['checkbox "Agree" [ref=e1] (checked)', 'radio "Yes" [ref=e2]']);
  });

  it("a frame whose content cannot be read is a line with its title, or its src without the query", async () => {
    await p.show(`<iframe title="Ads" src="http://127.0.0.2:9/ad?token=abc" style="width:200px;height:60px"></iframe><iframe src="http://127.0.0.2:9/inner/page?x=1" style="width:200px;height:60px"></iframe><iframe src="http://127.0.0.2:9/hidden" style="display:none"></iframe>`);
    expect(await p.read()).toEqual(['frame "Ads" (its content cannot be read)', 'frame "http://127.0.0.2:9/inner/page" (its content cannot be read)']);
  });

  it("a frame of this site is read as part of the page, its things with refs", async () => {
    await p.show(`<iframe srcdoc="<button>Inside</button>" style="width:200px;height:60px"></iframe>`);
    await new Promise((r) => setTimeout(r, 300));
    expect(await p.read()).toEqual(['button "Inside" [ref=e1]']);
  });

  // Long pages
  it("a long page gives 400 lines and says how many are left out below", async () => {
    const links = Array.from({ length: 600 }, (_, i) => `<a href="/l${i + 1}">Link ${i + 1}</a><br>`).join("");
    await p.show(`${links}<button onclick="document.body.append('Clicked last')">Last</button>`);
    const answer = await p.call("browser_snapshot");
    expect(answer.text).toContain(" The page is long: 0 lines above and 201 lines below are left out. Scroll and read again to see them.");
    expect(answer.text).not.toContain("stops early");
    const lines = await p.read();
    expect(lines).toHaveLength(400);
    expect(lines.at(-1)).toBe('link "Link 400" [ref=e400]');
  });

  it("after scrolling, the next lines are read, and the button at the end has a ref that works", async () => {
    const links = Array.from({ length: 600 }, (_, i) => `<a href="/l${i + 1}">Link ${i + 1}</a><br>`).join("");
    await p.show(`${links}<button onclick="document.body.append('Clicked last')">Last</button>`);
    await p.page("window.scrollTo(0, 1e6)");
    const answer = await p.call("browser_snapshot");
    expect(answer.text).toMatch(/The page is long: [1-9]\d* lines above and 0 lines below are left out/);
    expect(await p.call("browser_click", { ref: await p.refOf("Last") })).toMatchObject({ ok: true });
    expect(await p.call("browser_wait_for", { text: "Clicked last" })).toMatchObject({ ok: true });
  });

  it("a page of 15,000 elements is read whole, and the snapshot answers quickly", async () => {
    const items = Array.from({ length: 5000 }, (_, i) => `<div><span>Item ${i + 1}</span><a href="/i/${i + 1}">Open</a></div>`).join("");
    await p.show(items);
    await p.page("window.scrollTo(0, 1e6)");
    const t0 = Date.now();
    const answer = await p.call("browser_snapshot");
    const ms = Date.now() - t0;
    expect(answer.text).not.toContain("stops early");
    expect((await p.read()).at(-1)).toBe('link "Open" [ref=e200]');
    expect(ms).toBeLessThan(5000);
  });

  it("a link named by the image in it, a button by its text not its title, an svg by its title", async () => {
    await p.show(`<a href="/cart"><img alt="Cart"></a><button title="Save the file">Save</button><a href="/x"><svg><title>Close icon</title></svg></a><button><svg aria-label="Play"></svg></button><a href="/t" title="Tip" style="display:inline-block;width:12px;height:12px"></a>`);
    expect(await p.read()).toEqual([
      'link "Cart" [ref=e1]',
      'button "Save" [ref=e2]',
      'link "Close icon" [ref=e3]',
      'button "Play" [ref=e4]',
      'link "Tip" [ref=e5]',
    ]);
  });

  it("web components read as they are drawn: what is put into a slot stands where the slot is", async () => {
    await p.show(`<my-btn>Save</my-btn><my-card><p>Body text</p><h2 slot="title">Profile</h2></my-card>
      <script>
        const make = (tag, html) => customElements.define(tag, class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = html; } });
        make("my-btn", "<button><slot>nothing given</slot></button>");
        make("my-card", '<section><slot name="title">No title</slot><div><slot></slot></div><footer>Card end</footer></section>');
      </script>`);
    expect(await p.read()).toEqual(['button "Save" [ref=e1]', 'heading "Profile"', "text: Body text", "text: Card end"]);
  });

  it("code keeps its lines, also in a box that can be scrolled with the keys", async () => {
    await p.show('<p>Run:</p><pre tabindex="0"><code><b>def</b> f(x):\n    <i>return</i> x + 1\n\nprint(f(2))</code></pre>');
    expect(await p.read()).toEqual(["text: Run:", "text: def f(x):", "text:     return x + 1", "text: print(f(2))"]);
  });

  it("a long name is kept to 160 characters, and a card's text is not lost behind it", async () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
    await p.show(`<a href="/a">${words(20)}</a><div onclick="1"><p>${words(60)}</p><p>The end</p></div>`);
    const lines = await p.read();
    expect(lines[0]).toBe(`link "${words(20)}" [ref=e1]`);
    expect(lines[1]).toBe(`clickable "${words(60).slice(0, 159)}…" [ref=e2]`);
    expect(lines.slice(2)).toEqual([`text: ${words(60)}`.slice(0, 299) + "…", "text: The end"]);
  });

  it("a label with a hand cursor is still only the name of its field", async () => {
    await p.show('<style>label{cursor:pointer}</style><label for="m">Email</label><input id="m">');
    expect(await p.read()).toEqual(['textbox "Email" [ref=e1]']);
  });
});

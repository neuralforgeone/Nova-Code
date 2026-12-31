// Tests what the agent reads from a real page.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM, realPage, type RealPage } from "./realpage-testkit";

describe.skipIf(!CHROMIUM)("the page snapshot on a real page", { timeout: 60_000 }, () => {
  let p: RealPage;
  beforeAll(async () => void (p = await realPage()), 40_000);
  afterAll(() => p?.close());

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
});

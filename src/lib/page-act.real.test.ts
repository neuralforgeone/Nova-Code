// Tests clicks and typing on a real page.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM, realPage, type RealPage } from "./realpage-testkit";

describe.skipIf(!CHROMIUM)("the agent's browser acting on a real page", { timeout: 30_000 }, () => {
  let p: RealPage;
  beforeAll(async () => void (p = await realPage()), 40_000);
  afterAll(() => p?.close());
  /** Set by a click on "Go". */
  const clicked = () => p.page<string | undefined>("document.body.dataset.clicked");
  const GO = `onclick="document.body.dataset.clicked='yes'"`;

  describe("browser_click", () => {
    it("does not click what another element covers; the page part names the cover", async () => {
      await p.show(`<button id="go" ${GO}>Go</button><div id="cover" style="position:fixed;inset:0;background:#fff">Accept cookies</div>`);
      const r = await p.call("browser_click", { ref: await p.refOf("Go") });
      expect(r).toMatchObject({ ok: false, text: expect.stringContaining("Another element covers") });
      expect(r.text).not.toContain("Accept cookies");
      expect(r.page?.text).toBe("covering element: div#cover: Accept cookies");
      expect(await clicked()).toBeUndefined();
    });

    it("clicks at a corner of the box when only its middle is covered", async () => {
      await p.show(`<div style="position:relative;width:300px;height:100px"><button id="go" style="width:300px;height:100px" ${GO}>Go</button><div style="position:absolute;left:100px;top:30px;width:100px;height:40px;background:#fff"></div></div>`);
      expect(await p.call("browser_click", { ref: await p.refOf("Go") })).toMatchObject({ ok: true });
      expect(await clicked()).toBe("yes");
    });

    it("says an element is not visible any more, and clicks nothing", async () => {
      await p.show(`<button id="go" ${GO}>Go</button>`);
      const ref = await p.refOf("Go");
      await p.page(`document.getElementById("go").style.visibility = "hidden", true`);
      expect(await p.call("browser_click", { ref })).toEqual({ ok: false, text: `${ref} is not visible any more. Take a new snapshot.` });
      expect(await clicked()).toBeUndefined();
    });

    it("says a disabled element does nothing, and clicks nothing", async () => {
      await p.show(`<button id="go" disabled ${GO}>Go</button>`);
      const ref = await p.refOf("Go");
      expect(await p.call("browser_click", { ref })).toEqual({ ok: false, text: `${ref} is disabled, so a click does nothing.` });
      expect(await clicked()).toBeUndefined();
    });

    it("clicks where the element is after a smooth scroll moves it", async () => {
      await p.show(`<style>html { scroll-behavior: smooth }</style><div style="height:3000px"></div><button id="go" ${GO}>Go</button>`);
      expect(await p.call("browser_click", { ref: await p.refOf("Go") })).toMatchObject({ ok: true });
      expect(await clicked()).toBe("yes");
    });

    it("clicks a link that wraps over two lines where its first line is", async () => {
      await p.show(`<p><a id="go" href="#" onclick="document.body.dataset.clicked='yes';return false">alpha beta gamma<br>x</a></p>`);
      expect(await p.call("browser_click", { ref: await p.refOf("alpha") })).toMatchObject({ ok: true });
      expect(await clicked()).toBe("yes");
    });

    it("focuses a select without opening it: the page gets focus and no mouse press", async () => {
      await p.show(`<select id="go" onmousedown="document.body.dataset.pressed='yes'"><option>Norway</option><option>Sweden</option></select>`);
      const r = await p.call("browser_click", { ref: await p.refOf("Norway") });
      expect(r).toEqual({ ok: true, text: expect.stringContaining("is a list. Choose an option with browser_type") });
      expect(await p.page<string>("document.activeElement.id")).toBe("go");
      expect(await p.page<string | undefined>("document.body.dataset.pressed")).toBeUndefined();
    });

    it("refuses a file input and says the user must choose the file", async () => {
      await p.show(`<label>Report <input id="go" type="file" onclick="document.body.dataset.clicked='yes'"></label>`);
      expect(await p.call("browser_click", { ref: await p.refOf("Report") })).toEqual({ ok: false, text: expect.stringContaining("opens a file dialog, which only the user can use. Ask them to choose the file.") });
      expect(await clicked()).toBeUndefined();
    });

    it("clicks a button that slides away while the cursor glides to it, at its new place", async () => {
      await p.show(`<button id="go" style="position:relative;width:200px;height:60px" ${GO}>Go</button><script>const b = document.getElementById("go"); let x = 0; setInterval(() => { x = (x + 6) % 600; b.style.left = x + "px"; }, 16);</script>`);
      expect(await p.call("browser_click", { ref: await p.refOf("Go") })).toMatchObject({ ok: true });
      expect(await clicked()).toBe("yes");
    });
  });
});

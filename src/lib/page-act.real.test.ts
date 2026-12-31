// Tests clicks and typing on a real page.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM, realPage, type RealPage } from "./realpage-testkit";

describe.skipIf(!CHROMIUM)("the agent's browser acting on a real page", { timeout: 30_000 }, () => {
  let p: RealPage;
  beforeAll(async () => void (p = await realPage()), 40_000);
  afterAll(() => p?.close(), 40_000);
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

  describe("the element picker", () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** Middle of an element in the page. */
    const centerOf = (find: string) => p.page<{ x: number; y: number }>(`(() => { const r = (${find}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const mouse = async (type: string, x: number, y: number) => void (await p.cdp("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 }));

    it("picks the element a click lands on inside an open shadow root", async () => {
      await p.show(`<div id="h"></div><script>document.getElementById("h").attachShadow({ mode: "open" }).innerHTML = '<button id="sb">Shadow button</button>';</script>`);
      const at = await centerOf(`document.getElementById("h").shadowRoot.getElementById("sb")`);
      const before = p.extras.length;
      const picking = p.b.pick();
      await wait(400);
      await mouse("mouseMoved", at.x, at.y);
      await mouse("mousePressed", at.x, at.y);
      await mouse("mouseReleased", at.x, at.y);
      await picking;
      const got = p.extras.slice(before);
      expect(got).toHaveLength(1);
      expect(got[0].text).toContain("selector: #sb");
      expect(got[0].text).toContain('outer HTML: <button id="sb">Shadow button</button>');
    });

    it("picks inside a same-origin frame, and the highlight sits on the element in the page", async () => {
      await p.show(`<iframe id="f" srcdoc="<button id='fb'>In frame</button>" style="position:absolute;left:100px;top:120px;width:300px;height:100px;border:0"></iframe>`);
      await wait(200);
      // The frame's place plus the button's place in it.
      const at = await p.page<{ x: number; y: number }>(`(() => { const f = document.getElementById("f").getBoundingClientRect(); const r = document.getElementById("f").contentDocument.getElementById("fb").getBoundingClientRect(); return { x: f.left + r.left + r.width / 2, y: f.top + r.top + r.height / 2 }; })()`);
      const before = p.extras.length;
      const picking = p.b.pick();
      await wait(400);
      await mouse("mouseMoved", at.x, at.y);
      const hl = await p.page<{ box: { left: number; top: number }; expected: { left: number; top: number } }>(`(() => { const b = document.getElementById("__nova_pick"); const f = document.getElementById("f").getBoundingClientRect(); const r = document.getElementById("f").contentDocument.getElementById("fb").getBoundingClientRect(); return { box: { left: parseFloat(b.style.left), top: parseFloat(b.style.top) }, expected: { left: f.left + r.left, top: f.top + r.top } }; })()`);
      expect(hl.box).toEqual(hl.expected);
      await mouse("mousePressed", at.x, at.y);
      await mouse("mouseReleased", at.x, at.y);
      await picking;
      expect(p.extras.slice(before)[0]?.text).toContain('outer HTML: <button id="fb">In frame</button>');
    });

    it("a picker that is cancelled leaves the page's clicks alone", async () => {
      await p.show(`<button id="go" ${GO}>Go</button>`);
      const picking = p.b.pick();
      await wait(400);
      await p.b.pick();
      await picking;
      const at = await centerOf(`document.getElementById("go")`);
      await mouse("mousePressed", at.x, at.y);
      await mouse("mouseReleased", at.x, at.y);
      expect(await clicked()).toBe("yes");
    });
  });

  describe("browser_wait_for", () => {
    const FAST = 1500;

    it("finds the text whatever the case, and whatever spaces, line breaks or non-breaking spaces lie between words", async () => {
      await p.show(`<p>Signed\n     in</p><p>Welcome&nbsp;back</p><p>Hello<br>again</p>`);
      expect(await p.call("browser_wait_for", { text: "SIGNED IN", timeout_ms: FAST })).toEqual({ ok: true, text: expect.stringContaining("Found") });
      expect(await p.call("browser_wait_for", { text: "welcome back", timeout_ms: FAST })).toMatchObject({ ok: true });
      expect(await p.call("browser_wait_for", { text: "hello again", timeout_ms: FAST })).toMatchObject({ ok: true });
    });

    it("finds text inside an open shadow root and inside a same-origin frame", async () => {
      await p.show(`<div id="h"></div><script>document.getElementById("h").attachShadow({ mode: "open" }).innerHTML = "<p>Inside the shadow</p>";</script><iframe srcdoc="<p>Inside the frame</p>"></iframe>`);
      expect(await p.call("browser_wait_for", { text: "Inside the shadow", timeout_ms: FAST })).toMatchObject({ ok: true });
      expect(await p.call("browser_wait_for", { text: "Inside the frame", timeout_ms: FAST })).toMatchObject({ ok: true });
    });

    it("does not count text that is hidden from the reader", async () => {
      await p.show(`<p style="display:none">Gone now</p><p style="visibility:hidden">Also gone</p><p hidden>Not here</p>`);
      expect(await p.call("browser_wait_for", { text: "Gone now", timeout_ms: FAST })).toMatchObject({ ok: false });
      expect(await p.call("browser_wait_for", { text: "Also gone", timeout_ms: FAST })).toMatchObject({ ok: false });
      expect(await p.call("browser_wait_for", { text: "Not here", timeout_ms: FAST })).toMatchObject({ ok: false });
    });
  });

  describe("browser_press", () => {
    it("types a capital letter, a shifted digit and a punctuation mark into the focused field", async () => {
      await p.show(`<input aria-label="Keys">`);
      await p.call("browser_click", { ref: await p.refOf("Keys") });
      for (const key of ["A", "Shift+1", "/"]) expect(await p.call("browser_press", { key })).toMatchObject({ ok: true });
      expect(await p.page<string>("document.querySelector('input').value")).toBe("A!/");
    });
  });

  describe("browser_scroll", () => {
    const FLUSH = `<style>html, body { margin: 0 }</style>`;

    it("scrolls the page by 80% of the window at once, also when the page scrolls smoothly", async () => {
      await p.show(`${FLUSH}<style>html { scroll-behavior: smooth }</style><div style="height:3000px"></div>`);
      const h = await p.page<number>("innerHeight");
      const r = await p.call("browser_scroll", { direction: "down" });
      expect(r).toEqual({ ok: true, text: expect.stringMatching(/^Scrolled down, now at \d+%\.$/) });
      expect(await p.page<number>("Math.round(scrollY)")).toBe(Math.round(h * 0.8));
    });

    it("says the page is at the bottom, or at the top, when it cannot move that way", async () => {
      await p.show(`${FLUSH}<div style="height:1000px"></div>`);
      let last = await p.call("browser_scroll", { direction: "down" });
      for (let i = 0; i < 4; i++) last = await p.call("browser_scroll", { direction: "down" });
      expect(last).toEqual({ ok: true, text: "Nothing moved: it is at the bottom already." });
      await p.show(`${FLUSH}<div style="height:1000px"></div>`);
      expect(await p.call("browser_scroll", { direction: "up" })).toEqual({ ok: true, text: "Nothing moved: it is at the top already." });
    });

    it("scrolls the box in the middle of the window when the page itself cannot move", async () => {
      await p.show(`${FLUSH}<div id="box" style="height:100vh;overflow:auto"><div style="height:3000px"></div></div>`);
      expect(await p.call("browser_scroll", { direction: "down" })).toEqual({ ok: true, text: expect.stringMatching(/^Scrolled down, now at \d+%\.$/) });
      expect(await p.page<number>("document.getElementById('box').scrollTop")).toBeGreaterThan(0);
      expect(await p.page<number>("scrollY")).toBe(0);
    });

    it("scrolls the largest box in the window when none is in the middle", async () => {
      await p.show(`${FLUSH}<div id="box" style="position:fixed;left:0;top:0;width:200px;height:200px;overflow:auto"><div style="height:3000px"></div></div>`);
      expect(await p.call("browser_scroll", { direction: "down" })).toMatchObject({ ok: true, text: expect.stringContaining("Scrolled down") });
      expect(await p.page<number>("document.getElementById('box').scrollTop")).toBeGreaterThan(0);
    });
  });

  describe("browser_type", () => {
    it("chooses the option whose text matches, ignoring case and outer spaces; else the one that contains it", async () => {
      await p.show(`<select id="go" onchange="document.body.dataset.change=this.value"><option value="no">Norway</option><option value="se">Sweden</option></select>`);
      const ref = await p.refOf("Norway");
      expect(await p.call("browser_type", { ref, text: "  norway " })).toEqual({ ok: true, text: `Chose an option in ${ref}.`, page: { origin: p.origin, text: "option: Norway" } });
      expect(await p.page<string>("document.getElementById('go').value")).toBe("no");
      expect(await p.page<string>("document.body.dataset.change")).toBe("no");
      expect(await p.call("browser_type", { ref, text: "swe" })).toMatchObject({ ok: true, page: { text: "option: Sweden" } });
    });

    it("says a list has no such option, and lists the options in the page part", async () => {
      await p.show(`<select id="go"><option>Norway</option><option>Sweden</option></select>`);
      const ref = await p.refOf("Norway");
      expect(await p.call("browser_type", { ref, text: "Spain" })).toEqual({ ok: false, text: `${ref} has no such option. Its options are in the page part.`, page: { origin: p.origin, text: "Norway\nSweden" } });
    });

    it("sets a date and fires input and change; says when a date is not one", async () => {
      await p.show(`<input id="go" type="date" aria-label="Due" oninput="document.body.dataset.input='yes'" onchange="document.body.dataset.change='yes'">`);
      const ref = await p.refOf("Due");
      expect(await p.call("browser_type", { ref, text: "2026-12-31" })).toMatchObject({ ok: true });
      expect(await p.page<string>("document.getElementById('go').value")).toBe("2026-12-31");
      expect(await p.page<string>("document.body.dataset.input")).toBe("yes");
      expect(await p.page<string>("document.body.dataset.change")).toBe("yes");
      expect(await p.call("browser_type", { ref, text: "31/12/2026" })).toEqual({ ok: false, text: `${ref} did not take the text. A date is YYYY-MM-DD, a time HH:MM, a month YYYY-MM, a color #rrggbb.` });
    });

    it("sets a color and a range, and says when they do not take the text", async () => {
      await p.show(`<input id="c" type="color" aria-label="Accent"><input id="r" type="range" min="0" max="10" aria-label="Volume">`);
      const color = await p.refOf("Accent");
      const range = await p.refOf("Volume");
      expect(await p.call("browser_type", { ref: color, text: "#FF0000" })).toMatchObject({ ok: true });
      expect(await p.page<string>("document.getElementById('c').value")).toBe("#ff0000");
      expect(await p.call("browser_type", { ref: color, text: "red" })).toMatchObject({ ok: false, text: expect.stringContaining("did not take the text") });
      expect(await p.call("browser_type", { ref: range, text: "5" })).toMatchObject({ ok: true });
      expect(await p.call("browser_type", { ref: range, text: "50" })).toMatchObject({ ok: false, text: expect.stringContaining("did not take the text") });
    });

    it("says a checkbox, a button or a file input takes no text, and a read-only field is read-only", async () => {
      await p.show(`<input type="checkbox" aria-label="Agree"><button>Send</button><input type="file" aria-label="Upload"><input aria-label="Ref" readonly value="x">`);
      for (const name of ["Agree", "Send", "Upload"]) {
        const ref = await p.refOf(name);
        expect(await p.call("browser_type", { ref, text: "x" })).toEqual({ ok: false, text: `${ref} takes no text. Use browser_click.` });
      }
      const ro = await p.refOf("Ref");
      expect(await p.call("browser_type", { ref: ro, text: "x" })).toEqual({ ok: false, text: `${ro} is read-only.` });
    });

    it("replaces the old content of an editable box, also inside a shadow root", async () => {
      await p.show(`<div id="go" contenteditable aria-label="Note">old</div><div id="h"></div><script>document.getElementById("h").attachShadow({ mode: "open" }).innerHTML = '<div id="s" contenteditable aria-label="Shadow note">old</div>';</script>`);
      expect(await p.call("browser_type", { ref: await p.refOf("Note"), text: "new" })).toMatchObject({ ok: true });
      expect(await p.page<string>("document.getElementById('go').textContent")).toBe("new");
      expect(await p.call("browser_type", { ref: await p.refOf("Shadow note"), text: "new" })).toMatchObject({ ok: true });
      expect(await p.page<string>("document.getElementById('h').shadowRoot.getElementById('s').textContent")).toBe("new");
    });

    it("types a text longer than a box's maxLength one character at a time, so the focus moves on", async () => {
      await p.show(`<input aria-label="Digit 1" maxlength="1" oninput="if (this.value) this.nextElementSibling.focus()"><input aria-label="Digit 2" maxlength="1" oninput="if (this.value) this.nextElementSibling.focus()"><input aria-label="Digit 3" maxlength="1">`);
      expect(await p.call("browser_type", { ref: await p.refOf("Digit 1"), text: "123" })).toEqual({ ok: true, text: "Typed 3 characters one by one; the focus moved on to other fields." });
      expect(await p.page<string[]>("[...document.querySelectorAll('input')].map((i) => i.value)")).toEqual(["1", "2", "3"]);
    });

    it("says a field holds something else, and shows what, when it does not take the text", async () => {
      await p.show(`<input aria-label="Handle" oninput="this.value = this.value.replace(/[^a-z]/g, '')">`);
      expect(await p.call("browser_type", { ref: await p.refOf("Handle"), text: "ada@example.com" })).toEqual({
        ok: true,
        text: `Typed 15 characters into ${await p.refOf("Handle")}, but the field holds something else now; it is in the page part.`,
        page: { origin: p.origin, text: "field value: adaexamplecom" },
      });
    });

    it("does not show what a credential field holds, and presses no Enter when the text did not land", async () => {
      await p.show(`<input type="password" aria-label="Secret" oninput="this.value = this.value.replace(/\\d/g, '')" onkeydown="document.body.dataset.key = event.key">`);
      const ref = await p.refOf("Secret");
      expect(await p.call("browser_type", { ref, text: "ab12", submit: true })).toEqual({ ok: true, text: `Typed 4 characters into ${ref}, but the field does not hold them as typed. Enter was not pressed.` });
      expect(await p.page<string | undefined>("document.body.dataset.key")).toBeUndefined();
    });
  });

  it("a text of several lines in an editor counts as typed, whatever it makes of the line breaks", async () => {
    await p.show('<div contenteditable="true" aria-label="Note" style="min-height:60px"></div>');
    const r = await p.call("browser_type", { ref: await p.refOf("Note"), text: "first line\nsecond line" });
    expect(r).toMatchObject({ ok: true, text: expect.stringMatching(/^Typed 22 characters into e1\. /) });
  });

  it("a field that writes the text its own way says so, and that Enter was not pressed", async () => {
    await p.show('<form onsubmit="window.sent = 1; return false"><input aria-label="Phone" oninput="this.value = this.value.replace(/\\D/g, \'\').replace(/^(\\d{3})(\\d+)$/, \'$1-$2\')"><button>Go</button></form>');
    const r = await p.call("browser_type", { ref: await p.refOf("Phone"), text: "5551234", submit: true });
    expect(r).toMatchObject({ ok: true, page: { text: "field value: 555-1234" } });
    expect(r.text).toContain("Enter was not pressed");
    expect(await p.page("window.sent ?? null")).toBeNull();
  });

  it("a label with a link in it switches its box instead of following the link", async () => {
    await p.show('<label style="display:inline-block"><input type="checkbox" id="c" style="display:none">I agree to the <a href="#terms" id="t">general terms and conditions of this shop</a> ok</label>');
    expect((await p.call("browser_click", { ref: await p.refOf("I agree") })).ok).toBe(true);
    expect(await p.page("[c.checked, location.hash]")).toEqual([true, ""]);
  });

  it("does not type into a read-only field that has the focus", async () => {
    await p.show('<input aria-label="Total" value="42" readonly autofocus>');
    await p.page("document.querySelector('input').focus()");
    expect(await p.call("browser_type", { text: "7" })).toMatchObject({ ok: false, text: "The focused field is read-only." });
  });
});

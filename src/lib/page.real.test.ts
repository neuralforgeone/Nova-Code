// Tests the agent's browser tools on a real page.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM, realPage, type RealPage } from "./realpage-testkit";

describe.skipIf(!CHROMIUM)("the agent's browser on a real page", { timeout: 30_000 }, () => {
  let p: RealPage;
  beforeAll(async () => void (p = await realPage({ keys: ["ctrl+k", "alt+m"] })), 40_000);
  afterAll(() => p?.close(), 40_000);

  it("opens, reads, types, clicks and waits", async () => {
    const opened = await p.show(`<h1>Sign in</h1><label>Email <input id="m"></label><button onclick="document.body.append('Signed in as ' + m.value)">Go</button>`);
    expect(opened).toMatchObject({ ok: true, page: { text: "title: test page" } });
    expect(await p.read()).toContain('heading "Sign in"');
    expect(await p.call("browser_type", { ref: await p.refOf("Email"), text: "ada@example.com" })).toMatchObject({ ok: true });
    expect(await p.call("browser_click", { ref: await p.refOf("Go") })).toMatchObject({ ok: true });
    expect(await p.call("browser_wait_for", { text: "Signed in as ada@example.com" })).toMatchObject({ ok: true });
  });

  it("answers a confirm the page opens, and closes an alert by itself", async () => {
    await p.show(`<button onclick="out.textContent = confirm('Delete it?') ? 'deleted' : 'kept'">Delete</button><button onclick="alert('Saved'); out.textContent = 'after the alert'">Save</button><p id="out">nothing yet</p>`);
    const asked = await p.call("browser_click", { ref: await p.refOf("Delete") });
    expect(asked).toMatchObject({ ok: true, page: { text: "confirm: Delete it?" } });
    expect((await p.call("browser_snapshot")).ok).toBe(false);
    expect((await p.call("browser_press", { key: "Enter" })).ok).toBe(true);
    expect(await p.read()).toContain("text: deleted");
    expect(await p.call("browser_click", { ref: await p.refOf("Save") })).toMatchObject({ ok: true, page: { text: "alert: Saved" } });
    expect(await p.read()).toContain("text: after the alert");
  });

  it("tells a page that asks before it is left, and one that opens with a dialog", async () => {
    await p.show(`<input id="i"><script>addEventListener("beforeunload", (e) => e.preventDefault())</script>`);
    await p.call("browser_type", { ref: await p.refOf("textbox"), text: "draft" });
    const leaving = await p.show("<h1>Next</h1>");
    expect(leaving.text).toContain("beforeunload dialog");
    expect((await p.call("browser_press", { key: "Enter" })).ok).toBe(true);
    expect(await p.read()).toContain('heading "Next"');
    expect(await p.show("<script>alert('Welcome')</script><h1>Home</h1>")).toMatchObject({ ok: true, page: { text: "alert: Welcome" } });
    expect(await p.read()).toContain('heading "Home"');
  });

  it("follows a route change, and says why an address does not open", async () => {
    await p.show(`<button onclick="history.pushState({}, '', '/settings')">Settings</button>`);
    await p.call("browser_click", { ref: await p.refOf("Settings") });
    expect(p.b.address()).toBe(`${p.origin}/settings`);
    expect(p.b.history()).toMatchObject({ back: true, forward: false });
    const dead = "http://127.0.0.1:1/";
    expect(await p.call("browser_navigate", { url: dead })).toMatchObject({ ok: false, text: `${dead} did not load: nothing answers at this address.` });
    expect(p.b.address()).toBe(dead);
    expect((await p.call("browser_snapshot")).ok).toBe(true);
  });

  it("the console has objects with their fields and requests that failed", async () => {
    await p.show(`<script>console.log("user", { id: 7, tags: ["a"] }); console.warn("careful"); fetch("/missing")</script>`);
    await new Promise((r) => setTimeout(r, 200));
    const lines = (await p.call("browser_console")).page!.text.split("\n");
    const mine = lines.slice(lines.map((l) => l.startsWith("[page]")).lastIndexOf(true) + 1);
    expect(mine).toEqual(["[log] user {id: 7, tags: Array(1)}", "[warn] careful", `[error] Failed to load resource: the server responded with a status of 404 (Not Found) (${p.origin}/missing)`]);
  });

  it("NovaCode's shortcuts work in the page, which can keep a key for itself and cannot fake one", async () => {
    await p.show(`<script>document.addEventListener("keydown", (e) => { if (e.altKey) e.preventDefault(); })</script>`);
    p.pressed.length = 0;
    await p.press("k", 2);
    expect(p.pressed).toEqual(["k"]);
    await p.press("m", 1);
    await p.press("j", 2);
    await p.page("dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))");
    expect(await p.page("typeof novaKey")).toBe("undefined");
    await p.call("browser_press", { key: "Control+k" });
    expect(p.pressed).toEqual(["k"]);
  });

  it("a wide page in a narrow panel is laid out wide, and a click still hits", async () => {
    p.b.setHost({ x: 0, y: 0, w: 640, h: 500 });
    p.b.setViewport("desktop");
    await p.show(`<button style="position:fixed;left:1100px;top:700px" onclick="this.textContent = 'hit ' + innerWidth">Far</button>`);
    await p.call("browser_click", { ref: await p.refOf("Far") });
    expect(await p.read()).toContain('button "hit 1280" [ref=e1] [focused]');
    p.b.setViewport("responsive");
    await p.b.sync();
    p.b.setHost({ x: 0, y: 0, w: 1000, h: 800 });
  });
});

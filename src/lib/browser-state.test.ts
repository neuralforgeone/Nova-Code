// Tests the Browser tab: address bar, loads, covers, dialogs and the end of a run.

import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness, NOVA, OTHER, SNAP, tick } from "./browser-testkit";

const HOME = SNAP.url;
const page = (url: string, more: Record<string, unknown> = {}) => ({ kind: "cdp", method: "Page.frameNavigated", params: { frame: { id: "main", url, ...more } } });
const failed = (url: string, why: string | null = "nothing answers at this address") => ({ kind: "load", state: "failed", url, why, page: true });
const DEAD = "http://localhost:4316/";
/** Chromium shows its error page under an address nobody typed. */
const dead = (h: ReturnType<typeof harness>) => () => {
  h.send({ kind: "load", state: "started", url: DEAD });
  h.setPage("chrome-error://chromewebdata/");
  h.send(page("chrome-error://chromewebdata/", { unreachableUrl: DEAD }));
  h.send(failed(DEAD));
};

afterEach(() => void vi.useRealTimers());

describe("the address bar", () => {
  it("follows a route change inside the page", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.send(page(HOME));
    h.send({ kind: "cdp", method: "Page.navigatedWithinDocument", params: { frameId: "main", url: "http://127.0.0.1:4317/settings" } });
    expect(h.b.address()).toBe("http://127.0.0.1:4317/settings");
    // Frames have their own routes.
    h.send({ kind: "cdp", method: "Page.navigatedWithinDocument", params: { frameId: "ad", url: "https://ads.example/x" } });
    expect(h.b.address()).toBe("http://127.0.0.1:4317/settings");
  });

  it("follows the page when its address changed and no event said so", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.setPage("http://127.0.0.1:4317/after");
    await h.b.reload();
    expect(h.b.address()).toBe("http://127.0.0.1:4317/after");
  });

  it("keeps what is being typed while the page moves on by itself", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.b.editAddress(true);
    h.b.setAddress("localhost:4317/typed");
    h.send(page("http://127.0.0.1:4317/redirect"));
    expect(h.b.address()).toBe("localhost:4317/typed");
    expect(h.b.url()).toBe("http://127.0.0.1:4317/redirect");
    h.b.resetAddress();
    expect(h.b.address()).toBe("http://127.0.0.1:4317/redirect");
    // The next page drops the old text.
    h.b.setAddress("half a word");
    h.b.editAddress(false);
    h.send(page(HOME));
    expect(h.b.address()).toBe(HOME);
  });

  it("keeps the address that did not open, not the one of the browser's error page", async () => {
    const h = harness();
    h.setOnOpen(dead(h));
    await h.b.go(DEAD);
    expect(h.b.address()).toBe(DEAD);
    expect(h.b.url()).toBe(DEAD);
    // The page shows the error, so no toast.
    expect(h.toasts).toEqual([]);
  });

  it("is empty in a project the page does not belong to", async () => {
    const h = harness();
    await h.b.go(HOME);
    expect(h.b.here()).toBe(true);
    h.setProject(OTHER);
    expect(h.b.here()).toBe(false);
    expect(h.b.address()).toBe("");
    h.setProject(NOVA);
    expect(h.b.address()).toBe(HOME);
  });
});

describe("a page that does not load on Windows", () => {
  it("tells the agent why, and does not call the error page a blocked site", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    h.setOnOpen(dead(h));
    expect(await h.call("browser_navigate", { url: DEAD })).toMatchObject({ ok: false, text: `${DEAD} did not load: nothing answers at this address.` });
    expect((await h.call("browser_snapshot")).ok).toBe(true);
    // The error page retries by itself. No second line.
    h.send({ kind: "load", state: "started", url: DEAD });
    h.send(failed(DEAD, null));
    expect(h.b.errors()).toBe(1);
  });

  it("knows it failed even when only the error page says so", async () => {
    const h = harness();
    h.setOnOpen(() => h.send(page("chrome-error://chromewebdata/", { unreachableUrl: DEAD })));
    expect(await h.call("browser_navigate", { url: DEAD })).toMatchObject({ ok: false, text: `${DEAD} did not load: the browser could not open it.` });
  });

  it("says so when the page crashed, and lets no call wait for it", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.send({ kind: "load", state: "crashed" });
    expect(h.toasts).toEqual(["The page crashed. Reload it to go on."]);
    const n = h.cdp.length;
    expect(await h.call("browser_snapshot")).toMatchObject({ ok: false, text: "The page crashed. Open it again with browser_navigate." });
    expect(h.cdp.length).toBe(n);
    h.setOnOpen((u) => {
      h.setPage(u);
      h.send({ kind: "load", state: "started", url: u });
      h.send(page(u));
    });
    expect((await h.call("browser_navigate", { url: HOME })).ok).toBe(true);
    expect((await h.call("browser_snapshot")).ok).toBe(true);
  });
});

describe("a load", () => {
  it("shows while it runs and can be stopped", async () => {
    const h = harness();
    await h.b.go(HOME);
    expect(h.b.busy()).toBe(false);
    h.send({ kind: "load", state: "started", url: HOME });
    expect(h.b.busy()).toBe(true);
    // The page is here, its pictures are not.
    h.send(page(HOME));
    expect(h.b.busy()).toBe(true);
    h.send({ kind: "cdp", method: "Page.loadEventFired", params: {} });
    expect(h.b.busy()).toBe(false);
    h.send({ kind: "load", state: "started", url: HOME });
    await h.b.stopLoad();
    expect(h.b.busy()).toBe(false);
    expect(h.cdp.map((c) => c.method)).toContain("Page.stopLoading");
  });

  it("two at once open one after the other: the first one makes the webview", async () => {
    const h = harness();
    const order: string[] = [];
    h.setOnOpen((u) => {
      order.push(u);
      h.setPage(u);
    });
    await Promise.all([h.b.go(HOME), h.b.go("http://127.0.0.1:4317/two")]);
    expect(order).toEqual([HOME, "http://127.0.0.1:4317/two"]);
    expect(h.b.url()).toBe("http://127.0.0.1:4317/two");
  });

  it("back and forward follow the page's history", async () => {
    const h = harness({ answerCdp: (m) => (m === "Page.getNavigationHistory" ? Promise.resolve({ currentIndex: 1, entries: [{}, {}] }) : undefined) });
    await h.b.go(HOME);
    h.send(page(HOME));
    await tick();
    expect(h.b.history()).toEqual({ back: true, forward: false });
  });
});

describe("what covers the page", () => {
  /** A page on screen, something that covers it, and a picture. */
  async function covering(o: { slow?: boolean } = {}) {
    const [covered, setCovered] = createRoot(() => createSignal(false));
    const h = harness({ covered, answerCdp: (m) => (m === "Page.captureScreenshot" ? (o.slow ? new Promise(() => {}) : Promise.resolve({ data: "cGlj" })) : undefined) });
    await h.b.go(HOME);
    h.log.length = 0;
    const cover = async (v: boolean) => {
      setCovered(v);
      await h.b.sync();
    };
    return { h, cover };
  }

  it("leaves its picture behind, taken before it steps aside", async () => {
    const { h, cover } = await covering();
    await cover(true);
    expect(h.log).toEqual(["Page.captureScreenshot", "park"]);
    expect(h.b.frozen()?.src).toBe("data:image/jpeg;base64,cGlj");
    // No second picture while covered.
    await h.b.sync();
    expect(h.log).toEqual(["Page.captureScreenshot", "park", "park"]);
    await cover(false);
    expect(h.log.at(-1)).toBe("show");
    expect(h.b.frozen()).toBeNull();
  });

  it("a page that gives no picture steps aside all the same", async () => {
    const { h, cover } = await covering({ slow: true });
    await cover(true);
    expect(h.places.at(-1)).toBe(false);
    expect(h.b.frozen()).toBeNull();
  });

  it("the console stands above the page and does not cover it", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.b.setMenu("console");
    await h.b.sync();
    expect(h.b.visible()).toBe(true);
    h.b.setMenu("viewport");
    await h.b.sync();
    expect(h.b.visible()).toBe(false);
  });

  it("an enlarged screenshot sends the page aside at once", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.b.setLightbox("data:image/png;base64,AA==");
    await h.b.sync();
    expect(h.places.at(-1)).toBe(false);
    const n = h.places.length;
    h.b.setLightbox(null);
    await tick();
    expect(h.places.length).toBeGreaterThan(n);
    expect(h.places.at(-1)).toBe(true);
  });

  it("the page is silent while its tab is not on screen, and not because a menu is open", async () => {
    const { h, cover } = await covering();
    expect(h.quiet.at(-1)).toBe(false);
    await cover(true);
    expect(h.quiet.at(-1)).toBe(false);
    await cover(false);
    h.b.setHost(null);
    await h.b.sync();
    expect(h.quiet.at(-1)).toBe(true);
    h.b.setHost({ x: 300, y: 80, w: 900, h: 600 });
    await h.b.sync();
    expect(h.quiet.at(-1)).toBe(false);
    h.setProject(OTHER);
    await h.b.sync();
    expect(h.quiet.at(-1)).toBe(true);
  });
});

describe("closing the tab", () => {
  it("closes the page: it would play on unseen", async () => {
    const h = harness();
    await h.b.go(HOME);
    await h.b.tabClosed();
    expect(h.log.at(-1)).toBe("close");
    expect(h.b.opened()).toBe(false);
    expect(h.b.address()).toBe("");
    // The next page starts fresh.
    await h.b.go(HOME);
    expect(h.b.opened()).toBe(true);
  });

  it("leaves the page to an agent that uses it, and closes it when that run ends", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    await h.b.tabClosed();
    expect(h.b.opened()).toBe(true);
    expect((await h.call("browser_snapshot")).ok).toBe(true);
    h.b.runEnded("s1");
    await tick();
    expect(h.b.opened()).toBe(false);
  });

  it("a page opened again after that stays", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    await h.b.tabClosed();
    await h.b.go(HOME);
    h.b.runEnded("s1");
    await tick();
    expect(h.b.opened()).toBe(true);
  });

  it("a browser that is gone is not shown as open", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.send({ kind: "gone" });
    await tick();
    expect(h.b.opened()).toBe(false);
    expect(h.toasts).toHaveLength(1);
  });
});

describe("what a run leaves behind", () => {
  it("no cursor of the agent, also long after its last step", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    await h.call("browser_click", { ref: "e3" });
    vi.advanceTimersByTime(5000);
    expect(h.b.agent()).toBeNull();
    const before = h.cdp.length;
    h.b.runEnded("s1");
    expect(h.cdp.slice(before).some((c) => String(c.params.expression).includes("__nova_cursor"))).toBe(true);
  });

  it("no takeover: nobody waits for the browser any more", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    h.b.takeOver();
    h.b.runEnded("s1");
    expect(h.b.takeover()).toBe(false);
  });

  it("a call that waited for the user does nothing once its run is over", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    h.b.takeOver();
    const waiting = h.call("browser_navigate", { url: "http://127.0.0.1:4317/late" });
    await tick();
    const opens = h.opens.length;
    h.b.runEnded("s1");
    expect((await waiting).ok).toBe(false);
    expect(h.opens.length).toBe(opens);
  });

  it.each(["stop", "end"] as const)("no open question about a site after %s: a late answer opens and saves nothing", async (how) => {
    const h = harness();
    const asked = h.call("browser_navigate", { url: "https://new.example/" });
    await tick();
    const card = h.injected.find((e) => e.t === "site") as { id: string };
    if (how === "stop") h.b.stop();
    else h.b.runEnded("s1");
    expect((await asked).ok).toBe(false);
    h.b.decideSite(card.id, "always");
    await tick();
    expect(h.opens).toEqual([]);
    expect(h.settings().sites).toEqual({});
    expect(h.injected.at(-1)).toMatchObject({ t: "site", id: card.id, expired: true });
  });
});

describe("a dialog the page opens", () => {
  /** The click waits until the dialog is answered. */
  function asking(type: string, message = "Delete it?") {
    let close: (v: Record<string, unknown>) => void = () => {};
    const h = harness({
      answerCdp: (m, p) => {
        if (m === "Input.dispatchMouseEvent" && p.type === "mouseReleased" && !h.b.dialog()) {
          h.send({ kind: "cdp", method: "Page.javascriptDialogOpening", params: { type, message } });
          return new Promise((r) => (close = r));
        }
        if (m === "Page.handleJavaScriptDialog") {
          close({});
          h.send({ kind: "cdp", method: "Page.javascriptDialogClosed", params: {} });
          return Promise.resolve({});
        }
        return undefined;
      },
    });
    const handled = () => h.cdp.filter((c) => c.method === "Page.handleJavaScriptDialog").map((c) => c.params);
    return { h, handled };
  }

  it("a confirm is the agent's to answer, and nothing else works before that", async () => {
    const { h, handled } = asking("confirm");
    await h.call("browser_navigate", { url: HOME });
    const r = await h.call("browser_click", { ref: "e3" });
    expect(r.ok).toBe(true);
    expect(r.text).toContain("browser_press Enter accepts it, Escape dismisses it");
    // Page text stays inside the fence.
    expect(r.text).not.toContain("Delete it?");
    expect(r.page?.text).toContain("Delete it?");
    expect(await h.call("browser_snapshot")).toMatchObject({ ok: false });
    expect(handled()).toEqual([]);
    expect(await h.call("browser_press", { key: "Escape" })).toMatchObject({ ok: true, text: `Dismissed the confirm dialog. The page is now ${HOME}.` });
    expect(handled()).toEqual([{ accept: false }]);
    expect((await h.call("browser_snapshot")).ok).toBe(true);
  });

  it("an alert is closed at once: it has only an OK", async () => {
    const { h, handled } = asking("alert", "Saved");
    await h.call("browser_navigate", { url: HOME });
    const r = await h.call("browser_click", { ref: "e3" });
    expect(r).toMatchObject({ ok: true, page: { text: "alert: Saved" } });
    expect(handled()).toEqual([{ accept: true }]);
    expect((await h.call("browser_snapshot")).ok).toBe(true);
  });

  it("a prompt takes a text", async () => {
    const { h, handled } = asking("prompt", "Your name?");
    await h.call("browser_navigate", { url: HOME });
    await h.call("browser_click", { ref: "e3" });
    expect((await h.call("browser_type", { text: "Ada" })).ok).toBe(true);
    expect(handled()).toEqual([{ accept: true, promptText: "Ada" }]);
  });

  it("one that opens a moment after the click is told with the click, not with the next call", async () => {
    const h = harness({
      answerCdp: (m, p) => {
        if (m === "Input.dispatchMouseEvent" && p.type === "mouseReleased") setTimeout(() => h.send({ kind: "cdp", method: "Page.javascriptDialogOpening", params: { type: "confirm", message: "Leave?" } }), 0);
        return undefined;
      },
    });
    await h.call("browser_navigate", { url: HOME });
    const r = await h.call("browser_click", { ref: "e3" });
    expect(r).toMatchObject({ ok: true, page: { text: "confirm: Leave?" } });
    expect(r.text).toContain("browser_press Enter accepts it");
  });

  it("an alert that opened between two calls is closed, and the next call does its work", async () => {
    const { h, handled } = asking("alert");
    await h.call("browser_navigate", { url: HOME });
    h.send({ kind: "cdp", method: "Page.javascriptDialogOpening", params: { type: "alert", message: "Session ends soon" } });
    const r = await h.call("browser_snapshot");
    expect(handled()).toEqual([{ accept: true }]);
    expect(r.ok).toBe(true);
    expect(r.text).toContain("An alert was open and was closed first");
    expect(r.page?.text).toMatch(/^alert: Session ends soon\n[\s\S]*button "Sign in"/);
  });

  it("the user's own dialogs are left to the user", async () => {
    const { h, handled } = asking("alert");
    await h.b.go(HOME);
    h.send({ kind: "cdp", method: "Page.javascriptDialogOpening", params: { type: "alert", message: "hi" } });
    await tick();
    expect(handled()).toEqual([]);
  });
});

describe("the viewport menu", () => {
  const holds = (h: ReturnType<typeof harness>) => h.cdp.filter((c) => c.method.startsWith("Emulation.")).map((c) => c.params);

  it("a width the panel does not have is laid out at that width and drawn smaller", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.b.setViewport("desktop");
    await h.b.sync();
    expect(holds(h)).toEqual([{ width: 1280, height: 853, scale: 900 / 1280, deviceScaleFactor: 0, mobile: false }]);
    // Clicks land where the element is drawn.
    await h.call("browser_click", { ref: "e3" });
    const at = h.cdp.find((c) => c.method === "Input.dispatchMouseEvent")!.params;
    expect([at.x, at.y]).toEqual([(100 * 900) / 1280, (200 * 900) / 1280]);
    h.b.setViewport("mobile");
    await h.b.sync();
    expect(holds(h).at(-1)).toEqual({});
    expect(h.spots.at(-1)).toMatchObject({ w: 375 });
  });

  it("a size of the agent that is wider than the panel is drawn smaller too, so the user sees the whole page", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    await h.call("browser_resize", { width: 1800, height: 900 });
    expect(holds(h).at(-1)).toMatchObject({ width: 1800, height: 900, scale: 0.5 });
    await h.call("browser_click", { ref: "e3" });
    const at = h.cdp.find((c) => c.method === "Input.dispatchMouseEvent")!.params;
    expect([at.x, at.y]).toEqual([50, 100]);
  });

  it("the agent's own size wins while its run lasts, then the user's comes back", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.b.setViewport("desktop");
    await h.b.sync();
    await h.call("browser_resize", { width: 360, height: 640 });
    expect(holds(h).at(-1)).toMatchObject({ width: 360, height: 640 });
    h.b.runEnded("s1");
    await tick();
    await h.b.sync();
    expect(holds(h).at(-1)).toMatchObject({ width: 1280 });
  });
});

describe("the console", () => {
  const log = (type: string, ...args: unknown[]) => ({ kind: "cdp", method: "Runtime.consoleAPICalled", params: { type, args } });

  it("shows what is inside an object, and which page a line came from", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.send(page(HOME));
    h.send(log("log", { type: "string", value: "user" }, { type: "object", description: "Object", preview: { type: "object", description: "Object", properties: [{ name: "id", type: "number", value: "7" }, { name: "name", type: "string", value: "Ada" }, { name: "tags", type: "object", subtype: "array", value: "Array(2)" }] } }));
    h.send(log("log", { type: "object", subtype: "array", description: "Array(2)", preview: { type: "object", subtype: "array", description: "Array(2)", properties: [{ name: "0", type: "number", value: "1" }, { name: "1", type: "string", value: "b" }] } }));
    h.send(log("log", { type: "string", value: "%cStyled %s" }, { type: "string", value: "color:red" }, { type: "string", value: "text" }));
    expect(h.b.consoleLines().map((l) => [l.level, l.text])).toEqual([
      ["page", HOME],
      ["log", 'user {id: 7, name: "Ada", tags: Array(2)}'],
      ["log", '[1, "b"]'],
      ["log", "Styled text"],
    ]);
  });

  it("has the requests that failed, but not a missing favicon", async () => {
    const h = harness();
    await h.b.go(HOME);
    const entry = (url: string, text: string) => h.send({ kind: "cdp", method: "Log.entryAdded", params: { entry: { source: "network", level: "error", text, url } } });
    entry("http://127.0.0.1:4317/favicon.ico", "Failed to load resource: the server responded with a status of 404 (Not Found)");
    entry("http://127.0.0.1:4317/app.js", "Failed to load resource: the server responded with a status of 404 (Not Found)");
    expect(h.b.consoleLines().map((l) => l.text)).toEqual(["Failed to load resource: the server responded with a status of 404 (Not Found) (http://127.0.0.1:4317/app.js)"]);
    expect(h.b.errors()).toBe(1);
  });
});

describe("NovaCode's shortcuts while the page has the keyboard", () => {
  const press = { key: "k", code: "KeyK", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
  const said = (payload: string, name = "novaKey") => ({ kind: "cdp", method: "Runtime.bindingCalled", params: { name, payload } });

  it("reach NovaCode, and are set up once per page", async () => {
    const h = harness({ keys: ["ctrl+k"] });
    await h.b.go(HOME);
    await tick();
    await h.b.go(HOME);
    await tick();
    expect(h.cdp.filter((c) => c.method === "Runtime.addBinding")).toHaveLength(1);
    h.send(said(JSON.stringify(press)));
    expect(h.pressed).toEqual([press]);
    h.send(said(JSON.stringify(press), "other"));
    h.send(said("no json"));
    expect(h.pressed).toHaveLength(1);
    await h.b.tabClosed();
    await h.b.go(HOME);
    await tick();
    expect(h.cdp.filter((c) => c.method === "Runtime.addBinding")).toHaveLength(2);
  });

  it("the agent's own key presses run nothing in NovaCode", async () => {
    const h = harness({ keys: ["ctrl+k"], answerCdp: (m) => (m === "Input.dispatchKeyEvent" ? (h.send(said(JSON.stringify(press))), Promise.resolve({})) : undefined) });
    await h.call("browser_navigate", { url: HOME });
    await h.call("browser_press", { key: "Control+k" });
    expect(h.pressed).toEqual([]);
  });
});

describe("the user's own screenshots", () => {
  it("do not show the agent's cursor, and say where the file is", async () => {
    const h = harness();
    await h.call("browser_navigate", { url: HOME });
    h.log.length = 0;
    h.cdp.length = 0;
    await h.b.saveScreenshot();
    const hide = h.cdp.findIndex((c) => String(c.params.expression).includes("__nova_cursor"));
    expect(hide).toBeGreaterThanOrEqual(0);
    expect(h.log.indexOf("screenshot")).toBeGreaterThan(hide);
    expect(h.toasts.at(-1)).toBe("Screenshot saved: C:/data/shots/s1/1.png");
    h.actions.at(-1)?.run();
    expect(h.revealed).toEqual(["C:/data/shots/s1/1.png"]);
  });

  it("say it when the page gave none", async () => {
    const h = harness();
    await h.b.go(HOME);
    h.b.setMenu(null);
    const broken = h.b as unknown as { screenshotToChat(): Promise<void> };
    h.setShot(() => Promise.reject(new Error("The browser did not answer.")));
    await broken.screenshotToChat();
    expect(h.toasts.at(-1)).toBe("The browser did not answer.");
    expect(h.extras).toEqual([]);
  });
});

describe("who asked for the tab", () => {
  it("is told apart: the agent does not change the user's layout", async () => {
    const h = harness();
    await h.b.go(HOME);
    await h.call("browser_navigate", { url: HOME });
    expect(h.tabsFor).toEqual([false, true]);
  });
});

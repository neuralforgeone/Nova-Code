import { createMemo, createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { errText } from "./errtext";
import { followsEnd, openDevPage } from "./browser";
import { harness, NOVA, tick } from "./browser-testkit";

const URL_4317 = "http://127.0.0.1:4317";

describe("a dev server that is still starting", () => {
  it("is waited for by a call from the agent, not started again", async () => {
    const h = harness({ dev: false });
    const first = h.call("dev_server_start");
    await tick();
    const second = h.call("dev_server_start");
    await tick();
    expect(h.starts).toEqual(["C:/w/wt"]);
    h.devCb()!({ sid: "s1", stream: "out", line: `listening on ${URL_4317}`, url: URL_4317 });
    expect(await second).toEqual({ ok: true, text: `The dev server is running at ${URL_4317}` });
    expect(await first).toEqual({ ok: true, text: `The dev server is running at ${URL_4317}` });
    expect(h.starts).toEqual(["C:/w/wt"]);
  });

  it("is not started again by the panel's start, which says it is still starting", async () => {
    const h = harness({ dev: false });
    const first = h.call("dev_server_start");
    await tick();
    expect(await h.b.startDev("s1", false)).toEqual({ ok: false, text: "The dev server is still starting. Its output is in the Dev server tab." });
    expect(h.starts).toEqual(["C:/w/wt"]);
    h.devCb()!({ sid: "s1", stream: "out", line: `listening on ${URL_4317}`, url: URL_4317 });
    expect((await first).ok).toBe(true);
  });
});

describe("the output while it grows", () => {
  it("follows new lines only within 24 px of the end", () => {
    expect(followsEnd({ scrollTop: 576, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    expect(followsEnd({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    expect(followsEnd({ scrollTop: 575, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
    expect(followsEnd({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
  });
});

describe("a dev server page that cannot open", () => {
  it("is shown to the user with the error, not left unhandled", async () => {
    const h = harness();
    h.setOnOpen(() => {
      throw new Error("the page could not load");
    });
    const shown: string[] = [];
    await openDevPage(h.b, URL_4317, (s) => shown.push(s));
    expect(shown).toEqual([errText(new Error("the page could not load"))]);
  });
});

describe("the output can be copied", () => {
  // The body turns text selection off, so output panels turn it on again.
  const css = readFileSync(path.resolve(__dirname, "../styles/browser.css"), "utf8");
  const rule = (sel: string) => css.match(new RegExp(`${sel.replace(/\./g, "\\.")}\\{[^}]*\\}`))?.[0] ?? "";

  it.each([".devlog", ".pvconb"])("%s selects its text", (sel) => {
    expect(rule(sel)).toContain("user-select:text");
    expect(rule(sel)).toContain("cursor:text");
  });
});

describe("one dev server for the sessions in a folder", () => {
  const folders = { s1: { cwd: "C:/w/wt", project: NOVA }, s2: { cwd: "C:/w/wt", project: NOVA }, s3: { cwd: "C:/w/other", project: NOVA } };

  it("a session sees the server another session started in its folder", async () => {
    const h = harness({ folders });
    await h.call("dev_server_start", {}, "s1");
    expect(h.b.devOf("s2")).toMatchObject({ sid: "s1", state: { running: true, url: URL_4317 } });
  });

  it("a session sees its own server first", async () => {
    const h = harness({ folders });
    await h.call("dev_server_start", {}, "s1");
    expect(h.b.devOf("s1")?.sid).toBe("s1");
  });

  it("a session with no server in its folder sees its own old output, or nothing", async () => {
    const h = harness({ folders });
    await h.call("dev_server_start", {}, "s3");
    await h.b.stopDev("s3");
    expect(h.b.devOf("s3")).toMatchObject({ sid: "s3", state: { running: false } });
    expect(h.b.devOf("s2")).toBeNull();
  });

  it("stopping the server a session sees stops it under the session that started it", async () => {
    const h = harness({ folders });
    await h.call("dev_server_start", {}, "s1");
    await h.b.stopDev(h.b.devOf("s2")!.sid);
    expect(h.devStops).toEqual(["s1"]);
    expect(h.b.devOf("s2")).toBeNull();
  });

  it("the view follows the server as it starts and stops", async () => {
    const h = harness({ folders });
    const seen = createRoot(() => createMemo(() => h.b.devOf("s2")?.sid ?? null));
    expect(seen()).toBeNull();
    await h.call("dev_server_start", {}, "s1");
    expect(seen()).toBe("s1");
    await h.b.stopDev("s1");
    expect(seen()).toBeNull();
  });
});

describe("a dev server that is gone", () => {
  it("shows no address to open once it exits", async () => {
    const h = harness();
    expect(await h.call("dev_server_start")).toMatchObject({ ok: true });
    expect(h.b.dev().s1.url).toBe(URL_4317);
    h.devCb()!({ sid: "s1", exit: true });
    expect(h.b.dev().s1).toMatchObject({ running: false, url: null });
  });

  it("shows no address to open once it is stopped", async () => {
    const h = harness();
    await h.call("dev_server_start");
    await h.b.stopDev("s1");
    expect(h.b.dev().s1).toMatchObject({ running: false, url: null });
  });
});

describe("what the agent hears when no address came", () => {
  it("a server still running after 20 s tells the agent how to keep waiting", async () => {
    const h = harness({ dev: false });
    const r = await h.call("dev_server_start");
    expect(r.ok).toBe(false);
    expect(r.text).toBe("The dev server is running, but it has not printed a local address within 20 s. Call dev_server_start again to keep waiting, or open the address with browser_navigate if you know it.");
    expect(r.page?.origin).toBe("dev server output");
    expect(r.page?.text).toContain("$ npm run dev");
  });

  it("a server that stops before it prints an address says so at once, with its last lines", async () => {
    const h = harness({ dev: false });
    const p = h.call("dev_server_start");
    await tick();
    h.devCb()!({ sid: "s1", stream: "err", line: "Error: Cannot find module web/server.mjs" });
    h.devCb()!({ sid: "s1", exit: true });
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.text).toBe("The dev server stopped before it printed an address. Its last lines are in the page part.");
    expect(r.page?.text).toContain("Cannot find module");
  });
});

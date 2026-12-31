import { describe, expect, it } from "vitest";
import { harness, tick } from "./browser-testkit";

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

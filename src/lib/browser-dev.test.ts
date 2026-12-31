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

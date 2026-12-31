// Tests the agent's browser tools on a real page.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM, realPage, type RealPage } from "./realpage-testkit";

describe.skipIf(!CHROMIUM)("the agent's browser on a real page", { timeout: 30_000 }, () => {
  let p: RealPage;
  beforeAll(async () => void (p = await realPage()), 40_000);
  afterAll(() => p?.close());

  it("opens, reads, types, clicks and waits", async () => {
    const opened = await p.show(`<h1>Sign in</h1><label>Email <input id="m"></label><button onclick="document.body.append('Signed in as ' + m.value)">Go</button>`);
    expect(opened).toMatchObject({ ok: true, page: { text: "title: test page" } });
    expect(await p.read()).toContain('heading "Sign in"');
    expect(await p.call("browser_type", { ref: await p.refOf("Email"), text: "ada@example.com" })).toMatchObject({ ok: true });
    expect(await p.call("browser_click", { ref: await p.refOf("Go") })).toMatchObject({ ok: true });
    expect(await p.call("browser_wait_for", { text: "Signed in as ada@example.com" })).toMatchObject({ ok: true });
  });
});

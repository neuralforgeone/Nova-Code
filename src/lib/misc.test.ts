// Expired prompts after a restart, doubled provider labels, old usage keys.
import { describe, expect, it } from "vitest";
import { restore } from "./thread";
import { providerHint, providerModel } from "./labels";
import { restoreUsage } from "./usage";

describe("restored threads", () => {
  it("expire an unanswered question and site prompt; answered ones stay as they were", () => {
    const t = restore({
      items: [
        { k: "question", id: "q1", question: "Which?", options: [], done: false },
        { k: "question", id: "q2", question: "Which?", options: [], done: true, answer: "A" },
        { k: "site", id: "s1", origin: "https://example.test" },
        { k: "site", id: "s2", origin: "https://example.test", decision: "once" },
      ],
      wasRunning: true,
    });
    const [q1, q2, s1, s2] = t.items;
    expect(q1).toMatchObject({ done: true, answer: null, expired: true });
    expect(q2).toMatchObject({ done: true, answer: "A" });
    expect((q2 as { expired?: boolean }).expired).toBeUndefined();
    expect(s1).toMatchObject({ expired: true });
    expect((s2 as { expired?: boolean }).expired).toBeUndefined();
  });
});

describe("provider and model labels", () => {
  it("show a name once when provider and model are the same", () => {
    expect(providerModel("Scripted demo", "Scripted demo")).toBe("Scripted demo");
    expect(providerModel("Anthropic", "Opus 5.5")).toBe("Anthropic · Opus 5.5");
    expect(providerHint("Scripted demo", "scripted demo")).toBe("");
    expect(providerHint("Ollama", "llama3")).toBe("Ollama");
  });
  it("old usage keys with a doubled name are read as one and merged", () => {
    const u = restoreUsage({ since: 1, models: { "Scripted demo · Scripted demo": { runs: 2, tokens: 10 }, "Scripted demo": { runs: 1, tokens: 5 }, "Anthropic · Opus 5.5": { runs: 1, tokens: 1 } } });
    expect(u.models).toEqual({ "Scripted demo": { runs: 3, tokens: 15 }, "Anthropic · Opus 5.5": { runs: 1, tokens: 1 } });
  });
});

describe("dev server reuse", () => {
  async function setup() {
    const { createRoot } = await import("solid-js");
    const { createBrowser } = await import("./browser");
    const { DEFAULT_BROWSER } = await import("./browsercfg");
    const starts: string[] = [];
    const answers: { id: string; a: { ok: boolean; text: string } }[] = [];
    const toasts: { text: string; action?: string }[] = [];
    /** A session's folder after its first message moved it into a worktree. */
    const moved: Record<string, string> = {};
    const b = createRoot(() =>
      createBrowser({
        api: {
          open: async () => {}, place: async () => {}, close: async () => {}, cdp: async () => ({}),
          screenshot: async () => ({ file: "x.png", url: "" }), shotRead: async () => "", openExternal: async () => {}, clearData: async () => {},
          testExternal: async () => null, events: async () => {}, devStop: async () => {}, devRunning: async () => [],
          devStart: async (sid, _cwd, _cmd, _vars, cb) => {
            starts.push(sid);
            queueMicrotask(() => cb({ sid, stream: "out", line: "listening", url: "http://127.0.0.1:4317" }));
          },
        },
        settings: () => ({ ...DEFAULT_BROWSER, sites: {} }), setSettings: () => {},
        answer: async (_sid, id, a) => void answers.push({ id, a }),
        inject: () => {}, addExtra: () => {}, currentSid: () => "s1", titleOf: () => "s",
        // s1 and s2 work in the same folder; s3 in another folder of the project; s4 in another project.
        devFor: async (sid) => ({ project: sid === "s4" ? "C:/q" : "C:/w", cwd: moved[sid] ?? (sid === "s4" ? "C:/q" : sid === "s3" ? "C:/w/other" : "C:\\w\\wt\\"), command: "npm run dev", vars: {} }),
        showTab: () => {}, showDevLogs: () => {},
        toast: (text, action) => void toasts.push({ text, action: action?.label }),
        covered: () => false,
        sleep: () => new Promise((r) => setTimeout(r, 0)),
      }),
    );
    let n = 0;
    const call = async (sid: string, args: Record<string, unknown>) => {
      const id = `c${++n}`;
      await b.handle({ sid, t: "browser_call", id, op: "dev_server_start", args } as never);
      return answers.find((x) => x.id === id)!.a;
    };
    return { b, call, starts, toasts, moved };
  }

  it("the engine's check says whether one is up, without starting one", async () => {
    const h = await setup();
    expect((await h.call("s1", { check: true })).ok).toBe(false);
    expect(h.starts).toEqual([]);
    expect((await h.call("s1", {})).text).toContain("http://127.0.0.1:4317");
    // Another session in the same folder (path spelled differently) reuses it; another folder of
    // the project gets its own server, since this one serves the other folder's files; another project does not.
    expect(await h.call("s2", { check: true })).toMatchObject({ ok: true });
    h.b.runEnded("s1");
    expect((await h.call("s2", {})).text).toContain("http://127.0.0.1:4317");
    h.b.runEnded("s2");
    expect(await h.call("s3", { check: true })).toEqual({ ok: false, text: "No dev server is running." });
    expect((await h.call("s3", {})).text).toContain("http://127.0.0.1:4317");
    h.b.runEnded("s3");
    expect((await h.call("s4", { check: true })).ok).toBe(false);
    expect(h.starts).toEqual(["s1", "s3"]);
  });

  it("the palette command toasts the address with an open action", async () => {
    const h = await setup();
    await h.b.startDevFromUser("s1");
    expect(h.toasts.at(-1)).toEqual({ text: "The dev server is running at http://127.0.0.1:4317", action: "open" });
    await h.b.startDevFromUser("s2");
    expect(h.toasts.at(-1)).toEqual({ text: "The dev server is already running at http://127.0.0.1:4317", action: "open" });
    expect(h.starts).toEqual(["s1"]);
  });

  it("a server started while the session was a draft is reused after it moves into a worktree, naming the folder it serves", async () => {
    const h = await setup();
    h.moved.s6 = "C:/w";
    expect((await h.call("s6", {})).text).toContain("http://127.0.0.1:4317");
    h.moved.s6 = "C:/w/.nova/worktrees/s6";
    const r = await h.call("s6", { check: true });
    expect(r.ok).toBe(true);
    expect(r.text).toContain("another folder of this project (w)");
    expect(h.starts).toEqual(["s6"]);
  });
});

describe("provider catalog", () => {
  it("has a Meta tile with reasoning_effort, the Muse app as the local engine, and only real providers", async () => {
    const { CATALOG, catalogEntry, providerRef } = await import("./agentcfg");
    expect(catalogEntry("meta")).toMatchObject({ name: "Meta", desc: "Muse Spark models · API key", kind: "openai", auth: "key", baseUrl: "https://api.meta.ai/v1", reasoning: true });
    expect(catalogEntry("muse")).toMatchObject({ name: "Muse app", desc: "Meta's Muse engine on this computer", kind: "muse" });
    expect(CATALOG.some((c) => /astra/i.test(c.preset + c.name))).toBe(false);
    const p = { id: "meta-1", preset: "meta", kind: "openai" as const, name: "Meta", baseUrl: "https://api.meta.ai/v1", hasKey: true, models: [] };
    expect(providerRef(p)).toEqual({ id: "meta-1", name: "Meta", kind: "openai", baseUrl: "https://api.meta.ai/v1", reasoning: true });
    expect(providerRef({ ...p, preset: "openai" })).not.toHaveProperty("reasoning");
  });
});

describe("delete all data", () => {
  it("knows the keychain accounts NovaCode made: provider keys, environment and MCP secrets", async () => {
    const { knownAccounts, inventoryText } = await import("./wipe");
    const s = {
      agent: { providers: [{ id: "anthropic-1", hasKey: true }, { id: "ollama-1", hasKey: false }], power: { mcp: [{ id: "web", secrets: ["X-Api-Key"] }] } },
      environments: [{ id: "pg", secrets: ["API_TOKEN"] }, { id: "local", secrets: [] }],
    } as never;
    expect(knownAccounts(s)).toEqual(["provider:anthropic-1", "env:pg:API_TOKEN", "env:mcp-web:X-Api-Key"]);
    const text = inventoryText({ folder: "D:/data", entries: [{ name: "chats", dir: true, files: 2, bytes: 2048 }], accounts: ["provider:anthropic-1"] });
    expect(text).toContain("chats/ (2 files, 2.0 KB)");
    expect(text).toContain("provider:anthropic-1");
    expect(text).toContain("not touched");
    expect(text).not.toContain("cookies");
    expect(inventoryText({ folder: "/data", entries: [], accounts: [], browser: true })).toContain("• The kept cookies and site data of NovaCode's browser");
  });
});

describe("browser cookies", () => {
  it("new installs keep cookies until quit; a saved choice stays", async () => {
    const { DEFAULT_BROWSER, COOKIE_LABEL, sanitizeBrowser } = await import("./browsercfg");
    expect(COOKIE_LABEL[DEFAULT_BROWSER.cookies]).toBe("until quit");
    expect(sanitizeBrowser({}).cookies).toBe("session");
    expect(sanitizeBrowser({ cookies: "always" }).cookies).toBe("always");
  });
});

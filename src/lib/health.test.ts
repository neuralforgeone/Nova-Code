import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { ProviderConfig } from "./agentcfg";
import { createHealth, diagnostics, type McpEntry } from "./health";
import type { McpStatus } from "./power";

const prov = (id: string, name: string, baseUrl?: string): ProviderConfig => ({ id, preset: "openai-compat", kind: "openai", name, baseUrl, hasKey: true, models: [] }) as ProviderConfig;

function rig() {
  const asked: string[] = [];
  let status: Record<string, McpStatus> = {};
  let clock = 0;
  const mcp: McpEntry[] = [
    { id: "fs", name: "filesystem", needsTrust: false, probe: async () => void (asked.push("mcp fs"), (status = { ...status, fs: { state: "connected", tools: [{ name: "read", description: "" }] } })) },
    { id: "repo-db", name: "db", needsTrust: true, probe: async () => void asked.push("mcp db") },
    { id: "gh", name: "github", needsTrust: false, probe: async () => void (asked.push("mcp gh"), (status = { ...status, gh: { state: "error", error: "spawn gh-mcp ENOENT" } })) },
  ];
  const h = createRoot(() =>
    createHealth({
      // Fakes only: the "endpoints" are localhost and nothing leaves the test.
      providers: () => [prov("local", "Local LLM", "http://127.0.0.1:9"), prov("bad", "Broken", "http://localhost:9")],
      fetchModels: async (p) => {
        asked.push(`models ${p.id}`);
        if (p.id === "local") clock = 42;
        return p.id === "bad" ? { models: [], error: "connect ECONNREFUSED 127.0.0.1:9" } : { models: [{}, {}] };
      },
      engine: async () => ({ state: "running", detail: "" }),
      mcp: () => mcp,
      mcpStatus: () => status,
      now: () => clock,
    }),
  );
  return { h, asked };
}

describe("status tab health", () => {
  it("probes the configured providers and trusted MCP servers only", async () => {
    const { h, asked } = rig();
    expect(h.rows().find((r) => r.key === "p:local")?.text).toBe("not checked");
    await h.probe();
    expect(asked.sort()).toEqual(["mcp fs", "mcp gh", "models bad", "models local"]);
    const rows = Object.fromEntries(h.rows().map((r) => [r.key, r]));
    expect(rows["p:local"]).toMatchObject({ dot: "ok", text: "connected · 42 ms" });
    expect(rows["p:bad"]).toMatchObject({ dot: "no", text: "connect ECONNREFUSED 127.0.0.1:9" });
    expect(rows.engine).toMatchObject({ dot: "ok", text: "running" });
    expect(rows["m:fs"]).toMatchObject({ dot: "ok", text: "running · 1 tool" });
    expect(rows["m:repo-db"]).toMatchObject({ dot: "off", text: "needs trust" });
    expect(rows["m:gh"]).toMatchObject({ dot: "no", text: "failed · spawn gh-mcp ENOENT" });
  });

  it("an engine error shows its detail", async () => {
    const h = createRoot(() => createHealth({ providers: () => [], fetchModels: async () => ({ models: [] }), engine: async () => ({ state: "error", detail: "exited with exit code: 1" }), mcp: () => [], mcpStatus: () => ({}) }));
    await h.checkEngine();
    expect(h.rows()).toEqual([{ key: "engine", name: "Agent engine", dot: "no", text: "error · exited with exit code: 1" }]);
  });
});

describe("copy diagnostics", () => {
  it("leaves out keys, tokens, home and project paths", () => {
    const text = diagnostics(
      [
        { key: "p:a", dot: "no", name: "Anthropic", text: "401 invalid x-api-key sk-ant-api03-abcdefghijklmnop" },
        { key: "m:x", dot: "no", name: "MCP · tools", text: "failed · spawn C:\\Users\\deniz\\code\\secret-proj\\bin\\mcp.exe ENOENT" },
        { key: "m:y", dot: "no", name: "MCP · gh", text: "failed · Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123" },
        { key: "m:z", dot: "no", name: "MCP · local", text: "failed · cannot read /home/deniz/.config/x.json" },
        { key: "e", dot: "ok", name: "Agent engine", text: "running" },
      ],
      { version: "1.2.3", os: "Windows NT 10.0 · WebView2 131.0", extra: [["terminals", "2"]] },
      ["C:\\Users\\deniz"],
      ["C:\\Users\\deniz\\code\\secret-proj"],
    );
    expect(text).toContain("NovaCode 1.2.3");
    expect(text).toContain("Windows NT 10.0 · WebView2 131.0");
    expect(text).toContain("terminals: 2");
    expect(text).toContain("ok   Agent engine: running");
    expect(text).toContain("bin/mcp.exe");
    for (const bad of ["sk-ant-api03", "ghp_", "deniz", "secret-proj", "Users"]) expect(text).not.toContain(bad);
  });
});

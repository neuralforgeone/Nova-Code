import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createProviders } from "./providers";

/** A fake core: the keychain by provider id; listModels rejects the key "bad" only. */
function setup() {
  const keys = new Map<string, string>([["anthropic", "good"]]);
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [{ id: "anthropic", preset: "anthropic", kind: "anthropic", name: "Anthropic", hasKey: true, models: [{ id: "claude-opus-5-5", name: "Opus 5.5", on: true }] }] };
  let deliver: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (deliver = f),
    send: async (c: Envelope<AgentCommand>) => {
      if (c.c !== "listModels") return;
      const ok = !!keys.get(c.provider.id) && keys.get(c.provider.id) !== "bad";
      const e: Envelope<AgentEvent> = ok ? { sid: c.sid, t: "models", provider: c.provider.id, models: [{ id: "claude-opus-5-5", name: "Opus 5.5" }] } : { sid: c.sid, t: "models", provider: c.provider.id, models: [], error: "invalid key" };
      queueMicrotask(() => deliver(e));
    },
    secretSet: async (p, k) => void keys.set(p, k),
    secretDelete: async (p) => void keys.delete(p),
    secretHas: async (p) => keys.has(p),
    chatLoad: async () => null,
    chatSave: async () => {},
    listFiles: async () => [],
  };
  const providers = createRoot(() => createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) }));
  void api.attach((e) => providers.onEvent(e));
  return { providers, keys, agent: () => agent };
}

describe("replacing a provider's key", () => {
  it("keeps the working key when the new one fails the check", async () => {
    const h = setup();
    const err = await h.providers.replaceKey("anthropic", "bad");
    expect(err).toContain("invalid key");
    expect(h.keys.get("anthropic")).toBe("good");
    expect([...h.keys.keys()]).toEqual(["anthropic"]);
    expect(h.agent().providers[0].hasKey).toBe(true);
  });

  it("saves a new key that passes the check", async () => {
    const h = setup();
    const err = await h.providers.replaceKey("anthropic", "  good-2  ");
    expect(err).toBeNull();
    expect(h.keys.get("anthropic")).toBe("good-2");
    expect([...h.keys.keys()]).toEqual(["anthropic"]);
  });
});

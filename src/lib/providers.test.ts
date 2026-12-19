import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings, type ModelRef } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createProviders } from "./providers";

const UNREACHABLE = "Could not reach https://api.anthropic.com. Is it running, and is the address right?";

/**
 * A fake core: the keychain by provider id. listModels rejects the key "bad", fails to
 * connect for "offline", never answers for "slow", and offers only Sonnet for "slim".
 */
function setup(o: { toast?: (text: string) => void; model?: ModelRef | null } = {}) {
  const keys = new Map<string, string>([["anthropic", "good"]]);
  let agent: AgentSettings = { ...DEFAULT_AGENT, model: o.model ?? null, providers: [{ id: "anthropic", preset: "anthropic", kind: "anthropic", name: "Anthropic", hasKey: true, models: [{ id: "claude-opus-5-5", name: "Opus 5.5", on: true }] }] };
  let deliver: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (deliver = f),
    send: async (c: Envelope<AgentCommand>) => {
      if (c.c !== "listModels") return;
      const k = keys.get(c.provider.id);
      if (k === "slow") return;
      const error = k === "offline" ? UNREACHABLE : !k || k === "bad" ? "invalid key" : undefined;
      const models = k === "slim" ? [{ id: "claude-sonnet-5", name: "Sonnet 5" }] : [{ id: "claude-opus-5-5", name: "Opus 5.5" }];
      const e: Envelope<AgentEvent> = error ? { sid: c.sid, t: "models", provider: c.provider.id, models: [], error } : { sid: c.sid, t: "models", provider: c.provider.id, models };
      queueMicrotask(() => deliver(e));
    },
    secretSet: async (p, k) => void keys.set(p, k),
    secretDelete: async (p) => void keys.delete(p),
    secretHas: async (p) => keys.has(p),
    chatLoad: async () => null,
    chatSave: async () => {}, chatSetAside: async () => {},
    listFiles: async () => [],
  };
  const providers = createRoot(() => createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a), toast: o.toast }));
  void api.attach((e) => providers.onEvent(e));
  return { providers, keys, agent: () => agent };
}

afterEach(() => vi.useRealTimers());

describe("replacing a provider's key", () => {
  it("keeps the working key when the new one fails the check", async () => {
    const h = setup();
    const err = await h.providers.replaceKey("anthropic", "bad");
    expect(err).toContain("invalid key");
    expect(h.keys.get("anthropic")).toBe("good");
    expect([...h.keys.keys()]).toEqual(["anthropic"]);
    expect(h.agent().providers[0].hasKey).toBe(true);
  });

  it("says the provider could not be reached, not that the key is bad, and keeps the old key", async () => {
    const h = setup();
    const err = await h.providers.replaceKey("anthropic", "offline");
    expect(err).toContain("Could not reach the provider");
    expect(err).toContain(UNREACHABLE);
    expect(err).not.toContain("did not work");
    expect(h.keys.get("anthropic")).toBe("good");
    expect([...h.keys.keys()]).toEqual(["anthropic"]);
  });

  it("says the provider could not be reached when it does not answer in time", async () => {
    vi.useFakeTimers();
    const h = setup();
    const pending = h.providers.replaceKey("anthropic", "slow");
    await vi.advanceTimersByTimeAsync(30_000);
    const err = await pending;
    expect(err).toContain("Could not reach the provider");
    expect(err).toContain("No answer from the provider in 30 s");
    expect(h.keys.get("anthropic")).toBe("good");
  });

  it("saves a new key that passes the check", async () => {
    const h = setup();
    const err = await h.providers.replaceKey("anthropic", "  good-2  ");
    expect(err).toBeNull();
    expect(h.keys.get("anthropic")).toBe("good-2");
    expect([...h.keys.keys()]).toEqual(["anthropic"]);
  });
});

describe("a picked model that the provider stops offering", () => {
  it("says so once when the reloaded list drops it", async () => {
    const toast = vi.fn();
    const h = setup({ toast, model: { provider: "anthropic", id: "claude-opus-5-5" } });
    h.keys.set("anthropic", "slim");
    expect(await h.providers.loadModels("anthropic")).toBeNull();
    expect(toast).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith("Opus 5.5 is no longer offered by Anthropic. Pick another model in the chat.");
  });

  it("stays quiet while the picked model is still offered, or was another provider's", async () => {
    const toast = vi.fn();
    const h = setup({ toast, model: { provider: "anthropic", id: "claude-opus-5-5" } });
    await h.providers.loadModels("anthropic");
    const other = setup({ toast, model: { provider: "openai", id: "gpt-x" } });
    other.keys.set("anthropic", "slim");
    await other.providers.loadModels("anthropic");
    expect(toast).not.toHaveBeenCalled();
  });
});

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";

describe("status line hold", () => {
  it("keeps a status with a target readable for a moment, but never delays a waiting state", async () => {
    let cb: (e: Envelope<AgentEvent>) => void = () => {};
    const api: AgentApi = {
      attach: async (f) => void (cb = f),
      send: async () => {},
      secretSet: async () => {},
      secretDelete: async () => {},
      secretHas: async () => false,
      chatLoad: async () => null,
      chatSave: async () => {},
      chatSetAside: async () => {},
      listFiles: async () => [],
    };
    let agent: AgentSettings = {
      ...DEFAULT_AGENT,
      providers: [{ id: "ollama", preset: "ollama", kind: "ollama", name: "Ollama", hasKey: false, models: [{ id: "qwen", name: "qwen", on: true }] }],
    };
    const chat = createRoot(() =>
      createChat({
        api,
        sid: "s-test",
        agent: () => agent,
        setAgent: (a) => (agent = a),
        root: () => "C:/p",
        fileText: async () => null,
        toast: () => {},
        ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      }),
    );
    await chat.listen();
    await chat.load();
    await chat.send("go");
    const emit = (e: AgentEvent) => cb({ sid: chat.sid, ...e } as Envelope<AgentEvent>);
    emit({ t: "status", kind: "read", target: "src/login.rs" });
    emit({ t: "status", kind: "think" });
    expect(chat.thread().status).toMatchObject({ kind: "read", target: "src/login.rs" });
    await new Promise((r) => setTimeout(r, 760));
    expect(chat.thread().status?.kind).toBe("think");

    emit({ t: "status", kind: "run", target: "cargo test" });
    emit({ t: "status", kind: "approve", target: "" });
    expect(chat.thread().status?.kind).toBe("approve");

    emit({ t: "status", kind: "search", target: "fn login" });
    emit({ t: "status", kind: "think" });
    emit({ t: "done", reason: "end" });
    await new Promise((r) => setTimeout(r, 760));
    expect(chat.thread().status).toBeNull();
    expect(chat.thread().running).toBe(false);
  });
});

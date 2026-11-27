// Calls into the Rust core for the agent: the sidecar channel, the keychain
// (store, check and delete only: a key is never read back into the UI), chat
// files and the project file list for @ mentions.

import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { inTauri } from "./platform";

export interface AgentApi {
  attach(cb: (e: Envelope<AgentEvent>) => void): Promise<void>;
  send(cmd: Envelope<AgentCommand>): Promise<void>;
  secretSet(provider: string, key: string): Promise<void>;
  secretDelete(provider: string): Promise<void>;
  secretHas(provider: string): Promise<boolean>;
  chatLoad(root: string): Promise<string | null>;
  chatSave(root: string, data: string): Promise<void>;
  listFiles(): Promise<string[]>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
}

export const tauriAgentApi: AgentApi = {
  async attach(cb) {
    const { Channel } = await import("@tauri-apps/api/core");
    const ch = new Channel<Envelope<AgentEvent>>();
    ch.onmessage = cb;
    await invoke("agent_attach", { channel: ch });
  },
  send: (cmd) => invoke("agent_send", { cmd }),
  secretSet: (provider, key) => invoke("secret_set", { provider, key }),
  secretDelete: (provider) => invoke("secret_delete", { provider }),
  secretHas: (provider) => invoke("secret_has", { provider }),
  chatLoad: (root) => invoke("chat_load", { root }),
  chatSave: (root, data) => invoke("chat_save", { root, data }),
  listFiles: () => invoke("list_files"),
};

const notInApp = () => Promise.reject(new Error("The agent runs in the NovaCode desktop app, not in a browser preview"));

export const browserAgentApi: AgentApi = {
  attach: async () => {},
  send: notInApp,
  secretSet: notInApp,
  secretDelete: async () => {},
  secretHas: async () => false,
  chatLoad: async () => null,
  chatSave: async () => {},
  listFiles: async () => [],
};

export const agentApi = (): AgentApi => (inTauri() ? tauriAgentApi : browserAgentApi);

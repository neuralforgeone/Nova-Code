// Model providers: add, remove, replace a key, load models. Keys go to the OS
// keychain through the Rust core; settings keep only `hasKey`.

import { createSignal } from "solid-js";
import type { AgentEvent, Envelope, ModelInfo } from "../../sidecar/protocol.ts";
import { catalogEntry, newProviderId, type AgentSettings, type ProviderConfig } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { t } from "./i18n";
import { errText } from "./errtext";

export const SETTINGS_SID = "settings";

/** The sidecar's message for a connection that failed (sidecar/adapters.ts). */
const UNREACHABLE = /^Could not reach /;

type ModelsAnswer = { models: ModelInfo[]; error?: string; unreachable?: boolean };

export interface ProvidersDeps {
  api: AgentApi;
  agent: () => AgentSettings;
  setAgent: (a: AgentSettings) => void;
  /** Called when a provider's key or address changed (sessions restart their engine). */
  onChanged?: (id: string) => void;
  toast?: (text: string) => void;
}

export function createProviders(d: ProvidersDeps) {
  const [loading, setLoading] = createSignal<Record<string, boolean>>({});
  const waiters = new Map<string, (r: ModelsAnswer) => void>();

  /** Routes `models` answers; true when the event was for providers. */
  function onEvent(e: Envelope<AgentEvent>): boolean {
    if (e.t !== "models") return e.sid === SETTINGS_SID;
    const w = waiters.get(e.provider);
    if (!w) return e.sid === SETTINGS_SID;
    waiters.delete(e.provider);
    w({ models: e.models, error: e.error, unreachable: !!e.error && UNREACHABLE.test(e.error) });
    return true;
  }

  /** Asks the sidecar for a provider's models (the core adds the key). */
  function fetchModels(p: ProviderConfig): Promise<ModelsAnswer> {
    return new Promise((res) => {
      const timer = setTimeout(() => {
        waiters.delete(p.id);
        res({ models: [], error: t("No answer from the provider in 30 s"), unreachable: true });
      }, 30_000);
      waiters.set(p.id, (r) => {
        clearTimeout(timer);
        res(r);
      });
      d.api.send({ sid: SETTINGS_SID, c: "listModels", provider: { id: p.id, kind: p.kind, baseUrl: p.baseUrl } }).catch((e) => {
        clearTimeout(timer);
        waiters.delete(p.id);
        res({ models: [], error: e instanceof Error ? e.message : String(e) });
      });
    });
  }

  /** Loads (or reloads) a provider's model list; keeps the user's on/off picks. */
  async function loadModels(id: string): Promise<string | null> {
    const p = d.agent().providers.find((x) => x.id === id);
    if (!p) return t("provider not found");
    setLoading({ ...loading(), [id]: true });
    const r = await fetchModels(p);
    setLoading({ ...loading(), [id]: false });
    if (r.error) return r.error;
    const old = new Map(p.models.map((m) => [m.id, m]));
    const models = r.models.map((m) => {
      const o = old.get(m.id);
      return { id: m.id, name: m.name, window: m.window, on: o?.on ?? true };
    });
    const a = d.agent();
    d.setAgent({ ...a, providers: a.providers.map((x) => (x.id === id ? { ...x, models } : x)) });
    const picked = a.model?.provider === id ? a.model : null;
    if (picked && !models.some((m) => m.id === picked.id)) {
      const name = old.get(picked.id)?.name ?? picked.id;
      d.toast?.(t("{model} is no longer offered by {provider}. Pick another model in the chat.", { model: name, provider: p.name }));
    }
    return null;
  }

  /** Adds a provider, stores its key in the keychain, loads its models. */
  async function addProvider(preset: string, o: { key?: string; baseUrl?: string; name?: string }): Promise<string | null> {
    const c = catalogEntry(preset);
    if (!c) return t("unknown provider");
    const baseUrl = (o.baseUrl ?? c.baseUrl)?.trim();
    if (c.auth === "url+key" && !baseUrl) return t("Add the base URL first.");
    if (baseUrl && !/^https?:\/\/\S+$/i.test(baseUrl)) return t("The base URL must start with http:// or https://");
    if (c.auth === "key" && !o.key?.trim()) return t("Paste a key first.");
    const a = d.agent();
    const id = newProviderId(preset, a.providers);
    if (o.key?.trim()) {
      try {
        await d.api.secretSet(id, o.key.trim());
      } catch (e) {
        return t("Could not save the key in the keychain: {err}", { err: errText(e) });
      }
    }
    const p: ProviderConfig = { id, preset, kind: c.kind, name: o.name?.trim() || c.name, baseUrl, hasKey: !!o.key?.trim(), models: [] };
    d.setAgent({ ...a, providers: [...a.providers, p] });
    const err = await loadModels(id);
    if (err) {
      // Keep nothing half-made: drop the provider and its key.
      const b = d.agent();
      d.setAgent({ ...b, providers: b.providers.filter((x) => x.id !== id) });
      if (p.hasKey) await d.api.secretDelete(id).catch(() => {});
      return err;
    }
    return null;
  }

  /** Checks the new key under a probe id first: a key that fails leaves the saved one in place. */
  async function replaceKey(id: string, key: string): Promise<string | null> {
    const k = key.trim();
    if (!k) return t("Paste a key first.");
    const p = d.agent().providers.find((x) => x.id === id);
    if (!p) return t("provider not found");
    const probe = `${id}-check`;
    try {
      await d.api.secretSet(probe, k);
    } catch (e) {
      return t("Could not save the key: {err}", { err: errText(e) });
    }
    const r = await fetchModels({ ...p, id: probe });
    await d.api.secretDelete(probe).catch(() => {});
    if (r.unreachable) return t("Could not reach the provider, so the old key is kept. Try again: {err}", { err: r.error ?? "" });
    if (r.error) return t("The new key did not work, so the old key is kept: {err}", { err: r.error });
    try {
      await d.api.secretSet(id, k);
    } catch (e) {
      return t("Could not save the key: {err}", { err: errText(e) });
    }
    const a = d.agent();
    d.setAgent({ ...a, providers: a.providers.map((x) => (x.id === id ? { ...x, hasKey: true } : x)) });
    d.onChanged?.(id);
    return loadModels(id);
  }

  async function removeProvider(id: string) {
    await d.api.secretDelete(id).catch(() => {});
    const a = d.agent();
    d.setAgent({ ...a, providers: a.providers.filter((x) => x.id !== id), model: a.model?.provider === id ? null : a.model });
    d.onChanged?.(id);
  }

  function toggleModel(provider: string, model: string) {
    const a = d.agent();
    d.setAgent({
      ...a,
      providers: a.providers.map((p) => (p.id === provider ? { ...p, models: p.models.map((m) => (m.id === model ? { ...m, on: !m.on } : m)) } : p)),
    });
  }

  return { onEvent, loading, fetchModels, loadModels, addProvider, replaceKey, removeProvider, toggleModel };
}

export type Providers = ReturnType<typeof createProviders>;

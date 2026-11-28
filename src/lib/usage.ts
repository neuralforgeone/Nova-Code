// Settings › Usage: output tokens and runs per model, counted on this computer
// from finished runs. Nothing leaves the computer; providers' own dashboards
// stay the source for billing.

import { createSignal } from "solid-js";

export interface ModelUsage {
  runs: number;
  tokens: number;
}

export interface UsageState {
  since: number;
  models: Record<string, ModelUsage>;
}

export function restoreUsage(raw: unknown): UsageState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const models: Record<string, ModelUsage> = {};
  for (const [k, v] of Object.entries((r.models && typeof r.models === "object" ? r.models : {}) as Record<string, unknown>)) {
    const x = (v ?? {}) as Record<string, unknown>;
    // Older builds saved "Scripted demo · Scripted demo": read it as one name (and merge).
    const parts = k.split(" · ");
    const key = (parts.length === 2 && parts[0].trim().toLowerCase() === parts[1].trim().toLowerCase() ? parts[1] : k).slice(0, 200);
    const prev = models[key] ?? { runs: 0, tokens: 0 };
    models[key] = { runs: prev.runs + Math.max(0, Number(x.runs) || 0), tokens: prev.tokens + Math.max(0, Number(x.tokens) || 0) };
  }
  return { since: Number(r.since) || Date.now(), models };
}

export function createUsage(d: { load(): Promise<string | null>; save(data: string): Promise<void>; now?: () => number }) {
  const now = d.now ?? Date.now;
  const [state, setStateRaw] = createSignal<UsageState>({ since: now(), models: {} });
  const setState = (s: UsageState) => {
    setStateRaw(s);
    void d.save(JSON.stringify(s)).catch(() => {});
  };
  return {
    state,
    async load() {
      try {
        const s = await d.load();
        setStateRaw(restoreUsage(s ? JSON.parse(s) : null));
      } catch {
        /* start fresh */
      }
    },
    /** A run ended with `tokens` output tokens on `model` ("provider/model"). */
    add(model: string, tokens: number) {
      const s = state();
      const cur = s.models[model] ?? { runs: 0, tokens: 0 };
      setState({ ...s, models: { ...s.models, [model]: { runs: cur.runs + 1, tokens: cur.tokens + Math.max(0, Math.round(tokens)) } } });
    },
    reset: () => setState({ since: now(), models: {} }),
    total: () => Object.values(state().models).reduce((a, m) => ({ runs: a.runs + m.runs, tokens: a.tokens + m.tokens }), { runs: 0, tokens: 0 }),
  };
}

export type Usage = ReturnType<typeof createUsage>;

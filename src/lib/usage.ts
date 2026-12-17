// Settings › Usage: output tokens and runs per model, counted on this computer
// from finished runs. Nothing leaves the computer; providers' own dashboards
// stay the source for billing. Costs are the Claude engine's own estimates.

import { createSignal } from "solid-js";

export interface ModelUsage {
  runs: number;
  tokens: number;
  /** What the model's turns cost, in US dollars (the Claude engine reports it). */
  usd?: number;
}

export interface UsageState {
  since: number;
  models: Record<string, ModelUsage>;
  /** US dollars per project root. */
  projects: Record<string, number>;
  /** US dollars per local day, "YYYY-MM-DD". */
  days: Record<string, number>;
}

/** The local day of a time, as "YYYY-MM-DD". */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A cost in US dollars, as the usage views show it. */
export const fmtUsd = (v: number) => "$" + v.toFixed(2);

const usd = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

function restoreTotals(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries((v && typeof v === "object" ? v : {}) as Record<string, unknown>)) {
    if (usd(x) > 0) out[k.slice(0, 200)] = usd(x);
  }
  return out;
}

export function restoreUsage(raw: unknown): UsageState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const models: Record<string, ModelUsage> = {};
  for (const [k, v] of Object.entries((r.models && typeof r.models === "object" ? r.models : {}) as Record<string, unknown>)) {
    const x = (v ?? {}) as Record<string, unknown>;
    // Older builds saved "Scripted demo · Scripted demo": read it as one name (and merge).
    const parts = k.split(" · ");
    const key = (parts.length === 2 && parts[0].trim().toLowerCase() === parts[1].trim().toLowerCase() ? parts[1] : k).slice(0, 200);
    const prev: ModelUsage = models[key] ?? { runs: 0, tokens: 0 };
    const cost = (prev.usd ?? 0) + usd(x.usd);
    models[key] = { runs: prev.runs + Math.max(0, Number(x.runs) || 0), tokens: prev.tokens + Math.max(0, Number(x.tokens) || 0), ...(cost ? { usd: cost } : {}) };
  }
  return { since: Number(r.since) || Date.now(), models, projects: restoreTotals(r.projects), days: restoreTotals(r.days) };
}

export function createUsage(d: { load(): Promise<string | null>; save(data: string): Promise<void>; now?: () => number }) {
  const now = d.now ?? Date.now;
  const empty = (): UsageState => ({ since: now(), models: {}, projects: {}, days: {} });
  const [state, setStateRaw] = createSignal<UsageState>(empty());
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
      setState({ ...s, models: { ...s.models, [model]: { ...cur, runs: cur.runs + 1, tokens: cur.tokens + Math.max(0, Math.round(tokens)) } } });
    },
    /** A turn of `model` in `project` cost `cost` US dollars, at time `at`. */
    addCost(model: string, project: string, cost: number, at: number = now()) {
      const c = usd(cost);
      if (!c) return;
      const s = state();
      const cur = s.models[model] ?? { runs: 0, tokens: 0 };
      const day = dayOf(at);
      setState({
        ...s,
        models: { ...s.models, [model]: { ...cur, usd: (cur.usd ?? 0) + c } },
        projects: { ...s.projects, [project]: (s.projects[project] ?? 0) + c },
        days: { ...s.days, [day]: (s.days[day] ?? 0) + c },
      });
    },
    reset: () => setState(empty()),
    total: () => Object.values(state().models).reduce((a, m) => ({ runs: a.runs + m.runs, tokens: a.tokens + m.tokens }), { runs: 0, tokens: 0 }),
  };
}

export type Usage = ReturnType<typeof createUsage>;

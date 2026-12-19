// The Status tab's health rows: each provider (model list, timed), the agent engine and
// each MCP server. Probing only reaches what the user set up. "copy diagnostics" gives
// the same rows as text, redacted like crash reports.

import { createSignal } from "solid-js";
import type { ProviderConfig } from "./agentcfg";
import type { McpStatus } from "./power";
import { redactReport } from "../../sidecar/redact.ts";
import { t, tn } from "./i18n";

export type Dot = "ok" | "no" | "mid" | "off";
export interface HealthRow {
  key: string;
  dot: Dot;
  name: string;
  text: string;
}

type ProviderHealth = { state: "checking" } | { state: "ok"; ms: number; models: number } | { state: "error"; error: string };
export type EngineHealth = { state: "running" | "stopped" | "error" | "checking"; detail: string };

export interface McpEntry {
  id: string;
  name: string;
  /** A .nova/mcp.json server the user has not trusted: it never runs, so it is not probed. */
  needsTrust: boolean;
  probe: () => Promise<void>;
}

export interface HealthDeps {
  providers: () => ProviderConfig[];
  fetchModels: (p: ProviderConfig) => Promise<{ models: unknown[]; error?: string }>;
  engine: () => Promise<{ state: string; detail: string }>;
  mcp: () => McpEntry[];
  mcpStatus: () => Record<string, McpStatus>;
  now?: () => number;
}

export function createHealth(d: HealthDeps) {
  const now = d.now ?? (() => performance.now());
  const [prov, setProv] = createSignal<Record<string, ProviderHealth>>({});
  const [engine, setEngine] = createSignal<EngineHealth>({ state: "checking", detail: "" });
  const [busy, setBusy] = createSignal(false);
  const [checked, setChecked] = createSignal(false);

  async function checkEngine() {
    const e = await d.engine().catch((err) => ({ state: "error", detail: String(err) }));
    setEngine({ state: e.state === "running" || e.state === "stopped" ? e.state : "error", detail: e.detail ?? "" });
  }

  async function probeProvider(p: ProviderConfig) {
    setProv((m) => ({ ...m, [p.id]: { state: "checking" } }));
    const t0 = now();
    const r = await d.fetchModels(p).catch((e) => ({ models: [], error: e instanceof Error ? e.message : String(e) }));
    const ms = Math.round(now() - t0);
    setProv((m) => ({ ...m, [p.id]: r.error ? { state: "error", error: r.error } : { state: "ok", ms, models: r.models.length } }));
  }

  /** Asks every provider and MCP server again, then reads the engine state. */
  async function probe() {
    if (busy()) return;
    setBusy(true);
    setChecked(true);
    try {
      await checkEngine();
      await Promise.all([...d.providers().map(probeProvider), ...d.mcp().filter((m) => !m.needsTrust).map((m) => m.probe().catch(() => {}))]);
      await checkEngine();
    } finally {
      setBusy(false);
    }
  }

  function rows(): HealthRow[] {
    const out: HealthRow[] = [];
    for (const p of d.providers()) {
      const h = prov()[p.id];
      out.push({
        key: `p:${p.id}`,
        name: p.name,
        ...(!h ? { dot: "off" as Dot, text: t("not checked") } : h.state === "checking" ? { dot: "mid" as Dot, text: t("checking…") } : h.state === "ok" ? { dot: "ok" as Dot, text: t("connected · {ms} ms", { ms: h.ms }) } : { dot: "no" as Dot, text: h.error }),
      });
    }
    const e = engine();
    out.push({
      key: "engine",
      name: t("Agent engine"),
      dot: e.state === "running" ? "ok" : e.state === "error" ? "no" : e.state === "checking" ? "mid" : "off",
      text: e.state === "running" ? t("running") : e.state === "stopped" ? t("stopped (starts with the next message)") : e.state === "checking" ? t("checking…") : e.detail ? `${t("error")} · ${e.detail}` : t("error"),
    });
    for (const m of d.mcp()) {
      const s = d.mcpStatus()[m.id];
      out.push({
        key: `m:${m.id}`,
        name: `MCP · ${m.name}`,
        ...(m.needsTrust
          ? { dot: "off" as Dot, text: t("needs trust") }
          : !s
            ? { dot: "off" as Dot, text: t("not checked") }
            : s.state === "checking"
              ? { dot: "mid" as Dot, text: t("checking…") }
              : s.state === "connected"
                ? { dot: "ok" as Dot, text: tn(s.tools.length, "running · {n} tool", "running · {n} tools") }
                : { dot: "no" as Dot, text: `${t("failed")} · ${s.error}` }),
      });
    }
    return out;
  }

  return { probe, rows, busy, checked, engine, checkEngine };
}

export type Health = ReturnType<typeof createHealth>;

/** The text "copy diagnostics" puts on the clipboard: no keys, tokens, home or project paths. */
export function diagnostics(rows: HealthRow[], info: { version: string; os: string; extra?: [string, string][] }, home: string[], roots: string[]): string {
  const lines = [
    `NovaCode ${info.version}`,
    info.os,
    ...(info.extra ?? []).map(([k, v]) => `${k}: ${v}`),
    "",
    ...rows.map((r) => `${r.dot === "ok" ? "ok  " : r.dot === "no" ? "FAIL" : "-   "} ${r.name}: ${r.text}`),
  ];
  return redactReport(lines.join("\n"), home, roots);
}

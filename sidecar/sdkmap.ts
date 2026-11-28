// Turns Claude Agent SDK messages into NovaCode events. Pure apart from the
// injected file reader, so it is tested with recorded message fixtures.

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { estTokens, isNarration } from "./engine.ts";
import type { AgentEvent, StatusKind, StepDetail, StepKind } from "./protocol.ts";
import { diffDetail } from "./tools.ts";

/** SDK tool name to step kind, status and the input field that names the target. */
export const SDK_TOOLS: Record<string, { kind: StepKind; status: StatusKind; field: string }> = {
  Read: { kind: "read", status: "read", field: "file_path" },
  Grep: { kind: "grep", status: "search", field: "pattern" },
  Glob: { kind: "glob", status: "search", field: "pattern" },
  Edit: { kind: "edit", status: "edit", field: "file_path" },
  Write: { kind: "write", status: "write", field: "file_path" },
  NotebookEdit: { kind: "edit", status: "edit", field: "notebook_path" },
  Bash: { kind: "run", status: "run", field: "command" },
  PowerShell: { kind: "run", status: "run", field: "command" },
  Agent: { kind: "agent", status: "agent", field: "description" },
  Task: { kind: "agent", status: "agent", field: "description" },
  Skill: { kind: "skill", status: "skill", field: "skill" },
  WebFetch: { kind: "browse", status: "browse", field: "url" },
};

/** MCP tools as steps: skills, browser, the user's servers. null: no row (a comment card shows instead). */
export function mcpStep(name: string, input: Record<string, unknown>): { kind: StepKind; status: StatusKind; target: string } | null | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  if (name === "mcp__nova__comment_on_diff") return null;
  if (name === "mcp__nova__load_skill") return { kind: "skill", status: "skill", target: String(input.name ?? "") + (input.file ? ` · ${String(input.file)}` : "") };
  if (name.startsWith("mcp__nova__browser_") || name === "mcp__nova__dev_server_start") return { kind: "browse", status: "browse", target: name.slice(11) };
  if (name === "mcp__nova__memory_save") return { kind: "skill", status: "think", target: "memory" };
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return { kind: "mcp", status: "run", target: m ? `${m[1]} · ${m[2]}` : name };
}

export interface MapperDeps {
  /** Project root, to show paths relative to it. */
  root: string;
  /** Text of a project file as it is now, or "" when it does not exist. */
  readNow(rel: string): string;
  window: number;
}

type Block = { type: string; [k: string]: unknown };

const rel = (root: string, p: string) => {
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const q = p.replace(/\\/g, "/");
  return q.toLowerCase().startsWith(r.toLowerCase() + "/") ? q.slice(r.length + 1) : q;
};

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : "")).join("");
  return "";
}

export class SdkMapper {
  private deps: MapperDeps;
  private textId: string | null = null;
  private text = "";
  private pendingEnd: { id: string; text: string } | null = null;
  private thinking: { id: string; start: number; text: string } | null = null;
  private steps = new Map<string, { name: string; input: Record<string, unknown>; before?: string; path?: string }>();
  private subagents = new Map<string, string>();
  private n = 0;
  output = 0;
  sessionId: string | null = null;
  /** An error card already went out this turn (so the result does not repeat it). */
  private errored = false;

  constructor(deps: MapperDeps) {
    this.deps = deps;
  }

  /** Remembers a file's text before an edit runs, for the diff card. */
  noteBefore(toolUseId: string, path: string) {
    const r = rel(this.deps.root, path);
    const s = this.steps.get(toolUseId);
    if (s) {
      s.before = this.deps.readNow(r);
      s.path = r;
    } else this.steps.set(toolUseId, { name: "", input: {}, before: this.deps.readNow(r), path: r });
  }

  private flushText(narration: boolean): AgentEvent[] {
    if (!this.pendingEnd) return [];
    const p = this.pendingEnd;
    this.pendingEnd = null;
    return [{ t: "text_end", id: p.id, narration: narration && isNarration(p.text, true) }];
  }

  map(m: SDKMessage): AgentEvent[] {
    const out: AgentEvent[] = [];
    if (m.type === "system" && m.subtype === "init") {
      this.sessionId = m.session_id;
      out.push({ t: "checkpoint", state: { sdk: m.session_id } });
      return out;
    }
    if (m.type === "system" && (m as { subtype?: string }).subtype === "api_retry") {
      // The engine retries failed API calls for minutes; say so instead of a silent "thinking".
      const r = m as unknown as { attempt: number; max_retries: number; retry_delay_ms: number; error_status: number | null };
      const why = r.error_status === null ? "no connection" : `HTTP ${r.error_status}`;
      out.push({ t: "status", kind: "think", target: `${why}, trying again in ${Math.max(1, Math.round(r.retry_delay_ms / 1000))} s (${r.attempt} of ${r.max_retries})` });
      return out;
    }
    if (m.type === "system" && m.subtype === "compact_boundary") {
      const md = m.compact_metadata;
      out.push({ t: "compacted", before: md.pre_tokens, after: md.post_tokens ?? 0, auto: md.trigger === "auto" });
      return out;
    }
    if (m.type === "stream_event") {
      const sub = m.parent_tool_use_id;
      const ev = m.event as unknown as { type: string; index?: number; content_block?: Block; delta?: { type: string; text?: string; thinking?: string } };
      if (sub) {
        // Inside a subagent: the status line says so; its text stays out of the chat.
        return out;
      }
      if (ev.type === "content_block_start") {
        const b = ev.content_block!;
        if (b.type === "text") {
          out.push(...this.flushText(false));
          this.textId = `tx${++this.n}`;
          this.text = "";
          out.push({ t: "status", kind: "reply" });
        } else if (b.type === "thinking") {
          out.push(...this.flushText(false));
          this.thinking = { id: `th${++this.n}`, start: Date.now(), text: "" };
          out.push({ t: "status", kind: "think" });
        } else if (b.type === "tool_use") {
          out.push(...this.flushText(true));
        }
      } else if (ev.type === "content_block_delta" && ev.delta) {
        if (ev.delta.type === "text_delta" && this.textId) {
          const d = ev.delta.text ?? "";
          this.text += d;
          this.output += estTokens(d);
          out.push({ t: "text", id: this.textId, delta: d });
        } else if (ev.delta.type === "thinking_delta" && this.thinking) {
          this.thinking.text += ev.delta.thinking ?? "";
          this.output += estTokens(ev.delta.thinking ?? "");
        }
      } else if (ev.type === "content_block_stop") {
        if (this.textId) {
          this.pendingEnd = { id: this.textId, text: this.text };
          this.textId = null;
        }
        if (this.thinking) {
          out.push({ t: "thinking", id: this.thinking.id, ms: Date.now() - this.thinking.start, summary: this.thinking.text.trim() });
          this.thinking = null;
        }
      }
      return out;
    }
    if (m.type === "assistant") {
      const sub = m.parent_tool_use_id;
      if (m.error && !sub) {
        const text = ((m.message.content ?? []) as unknown as Block[]).map((b) => (b.type === "text" ? String(b.text) : "")).join(" ").trim();
        const kind = m.error === "authentication_failed" || m.error === "billing_error" ? "auth" : m.error === "rate_limit" ? "rate" : "provider";
        this.errored = true;
        out.push({ t: "error", kind, message: text || m.error });
        return out;
      }
      for (const b of (m.message.content ?? []) as unknown as Block[]) {
        if (b.type !== "tool_use") continue;
        const name = String(b.name);
        const input = (b.input ?? {}) as Record<string, unknown>;
        const info = SDK_TOOLS[name];
        let target = info ? String(input[info.field] ?? "") : name;
        if (info && (info.kind === "read" || info.kind === "edit" || info.kind === "write")) target = rel(this.deps.root, target);
        if (sub) {
          // A subagent's own steps drive the status line only.
          out.push({ t: "status", kind: "agent", target: this.subagents.get(sub) ?? "subagent" });
          continue;
        }
        if (name === "AskUserQuestion") continue; // drawn as a question card
        const prev = this.steps.get(String(b.id));
        this.steps.set(String(b.id), { name, input, before: prev?.before, path: prev?.path });
        if (info?.kind === "agent") this.subagents.set(String(b.id), target || "subagent");
        const mc = mcpStep(name, input);
        if (mc === null) continue;
        if (mc) {
          out.push({ t: "status", kind: mc.status, target: mc.target });
          out.push({ t: "step", id: String(b.id), kind: mc.kind, target: mc.target });
          continue;
        }
        out.push({ t: "status", kind: info?.status ?? "think", target });
        out.push({ t: "step", id: String(b.id), kind: info?.kind ?? "skill", target: target || name });
      }
      const u = (m.message as { usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } }).usage;
      if (u && !sub) {
        const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        if (ctx) out.push({ t: "usage", usage: { context: ctx, window: this.deps.window, output: this.output } });
      }
      return out;
    }
    if (m.type === "user") {
      const content = (m.message as { content?: unknown }).content;
      if (!Array.isArray(content)) return out;
      for (const b of content as Block[]) {
        if (b.type !== "tool_result") continue;
        const id = String(b.tool_use_id);
        const s = this.steps.get(id);
        if (!s || !s.name) continue;
        this.steps.delete(id);
        const text = resultText(b.content);
        const ok = !b.is_error;
        const { meta, detail } = this.describe(s, text, ok);
        out.push({ t: "step_end", id, ok, meta, detail });
        if (SDK_TOOLS[s.name]?.kind === "agent") {
          out.push({ t: "status", kind: "agentread", target: this.subagents.get(id) ?? "subagent" });
          this.subagents.delete(id);
        } else out.push({ t: "status", kind: "think" });
      }
      return out;
    }
    if (m.type === "result") {
      out.push(...this.flushText(false));
      if ((m.subtype !== "success" || m.is_error) && !this.errored) {
        const errs = m.subtype === "success" ? m.result : "errors" in m && Array.isArray(m.errors) ? m.errors.join("; ") : m.subtype;
        out.push({ t: "error", kind: /auth|401|api key/i.test(errs) ? "auth" : /rate|429|overloaded/i.test(errs) ? "rate" : "provider", message: errs || "the run failed" });
      }
      this.errored = false;
      const mu = Object.values(m.modelUsage ?? {})[0];
      if (mu?.contextWindow) this.deps.window = mu.contextWindow;
      this.output = 0;
      return out;
    }
    return out;
  }

  private describe(s: { name: string; input: Record<string, unknown>; before?: string; path?: string }, text: string, ok: boolean): { meta: string; detail?: StepDetail } {
    const kind = SDK_TOOLS[s.name]?.kind;
    if (!ok) return { meta: text.length > 60 ? text.slice(0, 58) + "…" : text || "failed", detail: { kind: "text", text } };
    if (s.name === "mcp__nova__load_skill") {
      const why = String(s.input.reason ?? "");
      return { meta: why.length > 60 ? why.slice(0, 58) + "…" : why || "loaded", detail: { kind: "text", text: `Why: ${why || "(no reason given)"}` } };
    }
    if (kind === "read") {
      const lines: string[] = [];
      let start = 0;
      for (const l of text.split("\n")) {
        const m = l.match(/^\s*(\d+)[\t→](.*)$/);
        if (!m) continue;
        if (!start) start = +m[1];
        lines.push(m[2]);
      }
      const p = rel(this.deps.root, String(s.input.file_path ?? ""));
      return { meta: `${lines.length} lines`, detail: { kind: "read", path: p, start: start || 1, lines, total: lines.length } };
    }
    if (kind === "edit" || kind === "write") {
      const p = s.path ?? rel(this.deps.root, String(s.input.file_path ?? s.input.notebook_path ?? ""));
      const before = s.before ?? "";
      const after = this.deps.readNow(p);
      const d = diffDetail(p, before, after, before === "" && kind === "write");
      const dd = d as { added: number; removed: number };
      return { meta: [dd.added ? `+${dd.added}` : "", dd.removed ? `−${dd.removed}` : ""].filter(Boolean).join(" ") || "no change", detail: d };
    }
    if (kind === "run") {
      const command = String(s.input.command ?? "");
      const code = /exit code[: ]+(\d+)/i.exec(text)?.[1];
      const passed = [...text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)];
      const meta = passed.length ? (passed.some((x) => +x[2]) ? `${passed.reduce((a, x) => a + +x[2], 0)} failed` : `${passed.reduce((a, x) => a + +x[1], 0)} passed`) : "done";
      return { meta, detail: { kind: "run", command, output: text.trimEnd(), code: code ? +code : 0 } };
    }
    if (kind === "grep") {
      const matches = text
        .split("\n")
        .map((l) => l.match(/^(.+?):(\d+):(.*)$/))
        .filter(Boolean)
        .map((m) => ({ path: rel(this.deps.root, m![1]), line: +m![2], text: m![3] }));
      const files = matches.length ? matches.length : text.split("\n").filter(Boolean).length;
      return { meta: `${files} match${files === 1 ? "" : "es"}`, detail: matches.length ? { kind: "grep", pattern: String(s.input.pattern ?? ""), matches, truncated: false } : { kind: "text", text } };
    }
    if (kind === "glob") {
      const paths = text.split("\n").filter(Boolean).map((p) => rel(this.deps.root, p));
      return { meta: `${paths.length} files`, detail: { kind: "glob", pattern: String(s.input.pattern ?? ""), paths, truncated: false } };
    }
    return { meta: "done", detail: { kind: "text", text: text.slice(0, 4000) } };
  }
}

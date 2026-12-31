// Turns Claude Agent SDK messages into NovaCode events. Pure apart from the
// injected file reader, so it is tested with recorded message fixtures.

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { estTokens, isNarration, newId } from "./engine.ts";
import { PICTURES, picturesMeta } from "./images.ts";
import type { AgentEvent, StatusKind, StepDetail, StepKind, SubLine } from "./protocol.ts";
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
  if (name === "mcp__nova__project_map") return { kind: "map", status: "map", target: String(input.about ?? "").trim() || "." };
  if (name === "mcp__nova__memory_save") return { kind: "skill", status: "think", target: "memory" };
  if (name === "mcp__nova__usage_limits") return { kind: "skill", status: "think", target: "usage" };
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return { kind: "mcp", status: "run", target: m ? `${m[1]} · ${m[2]}` : name };
}

export interface MapperDeps {
  /** Project root, to show paths relative to it. */
  root: string;
  /** Text of a project file as it is now, or "" when it does not exist. */
  readNow(rel: string): string;
  window: number;
  /** Saves a picture (base64) and returns its file name. */
  keep?(data64: string): string | null;
}

type Block = { type: string; [k: string]: unknown };

/** A subagent text line is kept to this many characters. */
const SUB_TEXT = 4000;
/** A subagent's prompt is kept to this many characters. */
const SUB_PROMPT = 8000;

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

/** Pictures in a tool result, as base64. */
const picturesIn = (content: unknown): string[] =>
  Array.isArray(content) ? (content as { type?: string; source?: { data?: unknown } }[]).flatMap((c) => (c?.type === "image" && typeof c.source?.data === "string" ? [c.source.data] : [])) : [];

export class SdkMapper {
  private deps: MapperDeps;
  private textId: string | null = null;
  private text = "";
  private pendingEnd: { id: string; text: string } | null = null;
  private thinking: { id: string; start: number; text: string } | null = null;
  /** Tool calls waiting for their result. `sub`: a subagent's call, drawn in that subagent's log. */
  private steps = new Map<string, { name: string; input: Record<string, unknown>; before?: string; path?: string; sub?: { parent: string; kind: StepKind; target: string } }>();
  /**
   * Agent steps still going, by tool_use id. A background subagent's tool call
   * returns at once; its step ends with the task_notification, not that result.
   */
  private agents = new Map<string, { name: string; task?: string; bg: boolean }>();
  /** Agent calls started in the foreground and not yet returned, by tool_use id. */
  private fg = new Set<string>();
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

  /** Background subagents that have not finished yet. */
  background(): { id: string; name: string; task?: string }[] {
    return [...this.agents].filter(([, a]) => a.bg).map(([id, a]) => ({ id, name: a.name, task: a.task }));
  }

  /** Foreground subagent calls still waiting for their tool result. */
  foreground(): string[] {
    return [...this.fg];
  }

  /** Foreground subagents whose tool result came, kept briefly: a backgrounding request may be confirmed after it. */
  private returned = new Map<string, { name: string; task?: string; bg: boolean }>();
  /** Subagents moved to the background after their step had ended: their notification ends no step again. */
  private reopened = new Set<string>();

  /** A foreground subagent the engine moved to the background: its step ends with its task_notification. */
  markBackground(toolUseId: string) {
    const a = this.agents.get(toolUseId);
    if (a) a.bg = true;
    const r = this.returned.get(toolUseId);
    if (!a && r) {
      this.agents.set(toolUseId, { ...r, bg: true });
      this.reopened.add(toolUseId);
    }
    this.returned.delete(toolUseId);
  }

  private agentName(id: string) {
    return this.agents.get(id)?.name ?? "subagent";
  }

  /** task_started, task_updated and task_notification for the Agent tool's subagents. */
  private task(m: { subtype: string; task_id: string; tool_use_id?: string; is_backgrounded?: boolean; patch?: { is_backgrounded?: boolean }; status?: string; summary?: string }): AgentEvent[] {
    const id = m.tool_use_id ?? [...this.agents].find(([, a]) => a.task === m.task_id)?.[0];
    const a = id ? this.agents.get(id) : undefined;
    if (!id || !a) return [];
    if (m.subtype === "task_notification") this.fg.delete(id);
    if (m.subtype === "task_started") {
      a.task = m.task_id;
      if (m.is_backgrounded !== undefined) a.bg = m.is_backgrounded;
      return [];
    }
    if (m.subtype === "task_updated") {
      if (m.patch?.is_backgrounded !== undefined) a.bg = m.patch.is_backgrounded;
      return [];
    }
    // A foreground subagent ends with its tool result, which carries its answer.
    if (m.subtype !== "task_notification" || !a.bg) return [];
    this.agents.delete(id);
    // The launch result may still be on its way; it must not end the step a second time.
    this.steps.delete(id);
    if (this.reopened.delete(id)) return [{ t: "status", kind: "agentread", target: a.name }];
    const ok = m.status === "completed";
    return [
      { t: "step_end", id, ok, meta: ok ? "done" : (m.status ?? "failed"), detail: { kind: "text", text: m.summary ?? "" } },
      { t: "status", kind: "agentread", target: a.name },
    ];
  }

  private subLine(parent: string, line: SubLine): AgentEvent {
    return { t: "sub", parent, line };
  }

  /** The step kind, status and target a tool call shows as; null: no row. */
  private callOf(name: string, input: Record<string, unknown>): { kind: StepKind; status: StatusKind; target: string } | null {
    const mc = mcpStep(name, input);
    if (mc?.kind === "map") return { ...mc, target: rel(this.deps.root, mc.target) };
    if (mc !== undefined) return mc;
    const info = SDK_TOOLS[name];
    let target = info ? String(input[info.field] ?? "") : name;
    if (info && (info.kind === "read" || info.kind === "edit" || info.kind === "write")) target = rel(this.deps.root, target);
    return { kind: info?.kind ?? "skill", status: info?.status ?? "think", target: target || name };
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
    if (m.type === "system" && ["task_started", "task_updated", "task_notification"].includes((m as { subtype?: string }).subtype ?? "")) {
      return this.task(m as unknown as Parameters<SdkMapper["task"]>[0]);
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
          this.textId = newId("tx");
          this.text = "";
          out.push({ t: "status", kind: "reply" });
        } else if (b.type === "thinking") {
          out.push(...this.flushText(false));
          this.thinking = { id: newId("th"), start: Date.now(), text: "" };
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
        if (sub && b.type === "text" && String(b.text ?? "").trim()) {
          // Inside a subagent: its text goes to that subagent's log, never into the chat.
          const text = String(b.text).trim();
          out.push(this.subLine(sub, { id: newId("sx"), k: "text", text: text.length > SUB_TEXT ? text.slice(0, SUB_TEXT) + "…" : text }));
          continue;
        }
        if (b.type !== "tool_use") continue;
        const name = String(b.name);
        const input = (b.input ?? {}) as Record<string, unknown>;
        if (name === "AskUserQuestion") continue; // drawn as a question card
        const call = this.callOf(name, input);
        if (!call) continue;
        const id = String(b.id);
        const prev = this.steps.get(id);
        if (sub) {
          this.steps.set(id, { name, input, before: prev?.before, path: prev?.path, sub: { parent: sub, kind: call.kind, target: call.target } });
          out.push({ t: "status", kind: "agent", target: this.agentName(sub) });
          out.push(this.subLine(sub, { id, k: "step", kind: call.kind, target: call.target, state: "run", meta: "" }));
          continue;
        }
        this.steps.set(id, { name, input, before: prev?.before, path: prev?.path });
        if (call.kind === "agent") {
          this.agents.set(id, { name: call.target, bg: input.run_in_background === true });
          if (input.run_in_background !== true) this.fg.add(id);
        }
        const prompt = call.kind === "agent" && typeof input.prompt === "string" ? input.prompt.trim() : "";
        out.push({ t: "status", kind: call.status, target: call.target });
        out.push({ t: "step", id, kind: call.kind, target: call.target, ...(prompt ? { prompt: prompt.length > SUB_PROMPT ? prompt.slice(0, SUB_PROMPT) + "…" : prompt } : {}) });
      }
      const u = (m.message as { usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } }).usage;
      if (u && !sub) {
        const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        if (ctx) out.push({ t: "usage", usage: { context: ctx, window: this.deps.window, output: this.output, cached: u.cache_read_input_tokens ?? 0 } });
      }
      return out;
    }
    if (m.type === "user") {
      const content = (m.message as { content?: unknown }).content;
      if (!Array.isArray(content)) return out;
      for (const b of content as Block[]) {
        if (b.type !== "tool_result") continue;
        const id = String(b.tool_use_id);
        this.fg.delete(id);
        const s = this.steps.get(id);
        if (!s || !s.name) continue;
        this.steps.delete(id);
        const text = resultText(b.content);
        const ok = !b.is_error;
        const pictures = picturesIn(b.content);
        // Subagent steps have no card, and browser screenshots already have one.
        const pics = s.sub || !ok || s.name.startsWith("mcp__nova__") ? [] : pictures.slice(0, PICTURES).flatMap((p) => this.deps.keep?.(p) ?? []);
        const { meta, detail } = this.describe(s, text, ok, pictures.length, pics);
        if (s.sub) {
          out.push(this.subLine(s.sub.parent, { id, k: "step", kind: s.sub.kind, target: s.sub.target, state: ok ? "ok" : "fail", meta }));
          out.push({ t: "status", kind: "agent", target: this.agentName(s.sub.parent) });
          continue;
        }
        if (SDK_TOOLS[s.name]?.kind === "agent") {
          const name = this.agentName(id);
          if (ok && this.agents.get(id)?.bg) {
            // Only the launch returned: the subagent works on in the background.
            out.push({ t: "status", kind: "agent", target: name });
            continue;
          }
          const a = this.agents.get(id);
          if (a && ok) this.returned.set(id, a);
          if (this.returned.size > 50) this.returned.delete(this.returned.keys().next().value!);
          this.agents.delete(id);
          out.push({ t: "step_end", id, ok, meta, detail });
          out.push({ t: "status", kind: "agentread", target: name });
          continue;
        }
        out.push({ t: "step_end", id, ok, meta, detail });
        out.push({ t: "status", kind: "think" });
      }
      return out;
    }
    if (m.type === "result") {
      // A call still waiting here never returns in this turn; background ones stay in agents.
      this.fg.clear();
      out.push(...this.flushText(false));
      if ((m.subtype !== "success" || m.is_error) && !this.errored) {
        const errs = m.subtype === "success" ? m.result : "errors" in m && Array.isArray(m.errors) ? m.errors.join("; ") : m.subtype;
        out.push({ t: "error", kind: /\b404\b.*\bmodel\b|\bmodel\b.*(\bnot found\b|\bdoes not exist\b|\bnot available\b|\bno access\b)/i.test(errs) ? "model" : /auth|401|api key/i.test(errs) ? "auth" : /rate|429|overloaded/i.test(errs) ? "rate" : "provider", message: errs || "the run failed" });
      }
      this.errored = false;
      const mu = Object.values(m.modelUsage ?? {})[0];
      if (mu?.contextWindow) this.deps.window = mu.contextWindow;
      this.output = 0;
      return out;
    }
    return out;
  }

  private describe(s: { name: string; input: Record<string, unknown>; before?: string; path?: string }, text: string, ok: boolean, pictures = 0, pics: string[] = []): { meta: string; detail?: StepDetail } {
    const shown = pics.length ? { pics } : {};
    const kind = SDK_TOOLS[s.name]?.kind;
    const refused = ok ? null : /Refused by NovaCode: The (.+?) role cannot /.exec(text);
    if (refused) return { meta: `not allowed in ${refused[1]}`, detail: { kind: "text", text } };
    if (!ok) return { meta: text.length > 60 ? text.slice(0, 58) + "…" : text || "failed", detail: { kind: "text", text } };
    if (s.name === "mcp__nova__load_skill") {
      const why = String(s.input.reason ?? "");
      return { meta: why.length > 60 ? why.slice(0, 58) + "…" : why || "loaded", detail: { kind: "text", text: `Why: ${why || "(no reason given)"}` } };
    }
    if (s.name === "mcp__nova__project_map") return { meta: `about ${estTokens(text)} tokens`, detail: { kind: "text", text } };
    if (kind === "read") {
      const lines: string[] = [];
      let start = 0;
      for (const l of text.split("\n")) {
        const m = l.match(/^\s*(\d+)[\t→](.*)$/);
        if (!m) continue;
        if (!start) start = +m[1];
        lines.push(m[2]);
      }
      // PDFs and notebooks have no numbered lines.
      if (!lines.length && !pictures && text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim()) return { meta: "done", detail: { kind: "text", text: text.slice(0, 8000) } };
      const p = rel(this.deps.root, String(s.input.file_path ?? ""));
      return { meta: pictures && !lines.length ? picturesMeta(pictures) : `${lines.length} lines`, detail: { kind: "read", path: p, start: start || 1, lines, total: lines.length, ...shown } };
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
      text = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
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
    return { meta: pics.length ? picturesMeta(pics.length) : "done", detail: { kind: "text", text: text.slice(0, 4000), ...shown } };
  }
}

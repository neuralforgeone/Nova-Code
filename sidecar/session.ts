// One chat session in the sidecar: picks the engine for the provider, runs
// turns one at a time, and turns every failure into an event.

import { OLLAMA_NUM_CTX, OllamaModel, OpenAIModel, listModels } from "./adapters.ts";
import { finishDraft, runDraft } from "./draft.ts";
import { Interrupted, errorKind, secretsOf, type Engine } from "./engine.ts";
import { makeEnvironment } from "./env.ts";
import { fromRemember, memoryFor } from "./memory.ts";
import { listMuseModels, MuseEngine } from "./muse.ts";
import { NativeEngine } from "./native.ts";
import { probe } from "./mcp.ts";
import { setLimitWindows, withUsageNote } from "./limits.ts";
import type { AgentCommand, AgentEvent, StartOptions } from "./protocol.ts";
import { SCRIPTED_MODELS, ScriptedModel } from "./scripted.ts";

export type Out = (sid: string, e: AgentEvent) => void;

/** Commands run with the sidecar's own environment, which the core already cleaned. */
export const commandEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.NOVA_DATA_DIR;
  delete env.NOVA_DEV;
  return env;
};

export function makeEngine(o: StartOptions, emit: (e: AgentEvent) => void, sessionId?: string): Promise<Engine> | Engine {
  const remote = o.env?.type === "container" || o.env?.type === "ssh";
  const native = (model: ConstructorParameters<typeof NativeEngine>[0]) =>
    new NativeEngine(
      model,
      {
        ...o,
        secrets: secretsOf(o.provider),
        windowCap: o.provider.kind === "ollama" ? OLLAMA_NUM_CTX : undefined,
        env: commandEnv(),
        history: (o.resume as { native?: never[] } | undefined)?.native,
        environment: makeEnvironment(o.env?.type === "ssh" ? (o.env.ssh?.folder ?? o.root) : o.root, o.env, commandEnv()),
        envFirstRun: o.env?.firstRun ?? false,
        memory: memoryFor(o),
        allow: o.allow,
        browser: o.browser === true,
        devCommand: o.env?.dev,
        sessionId,
      },
      emit,
    );
  switch (o.provider.kind) {
    case "scripted":
      return native(new ScriptedModel({ pace: Number(process.env.NOVA_SCRIPT_PACE ?? 35) }));
    case "openai":
      if (!o.provider.baseUrl) throw new Error("This provider has no base URL. Set one in Settings › Providers.");
      return native(new OpenAIModel(o.provider.baseUrl, o.provider.key, fetch, { reasoning: o.provider.reasoning }));
    case "ollama":
      return native(new OllamaModel(o.provider.baseUrl ?? "http://localhost:11434", o.window));
    case "muse":
      if (remote) throw new Error(REMOTE_ONLY_NATIVE);
      return new MuseEngine(o, emit);
    case "anthropic":
      if (remote) throw new Error(REMOTE_ONLY_NATIVE);
      // Loaded only when used: the SDK is large.
      return import("./sdk.ts").then((m) => new m.SdkEngine(o, emit, sessionId));
  }
}

export const REMOTE_ONLY_NATIVE =
  "Dev container and SSH sessions run on NovaCode's own agent loop in this build (OpenAI-compatible, Ollama, LM Studio). Pick one of those models, or run this session in a worktree.";

export class Session {
  private sid: string;
  private out: Out;
  private engine: Engine | null = null;
  private busy: Promise<void> | null = null;
  /** Settles when the latest `start` has its engine (commands after it wait). */
  private ready: Promise<void> = Promise.resolve();
  /** Options of the latest start (memory switches for /remember). */
  private opts: StartOptions | null = null;

  constructor(sid: string, out: Out) {
    this.sid = sid;
    this.out = out;
  }

  private emit = (e: AgentEvent) => this.out(this.sid, e);

  async handle(cmd: AgentCommand) {
    switch (cmd.c) {
      case "start": {
        this.engine?.close();
        this.engine = null;
        const { c: _c, ...o } = cmd;
        void _c;
        this.opts = o;
        this.ready = (async () => {
          try {
            this.engine = await makeEngine(o, this.emit, this.sid);
          } catch (e) {
            this.emit({ t: "error", kind: "provider", message: (e as Error).message });
          }
        })();
        return this.ready;
      }
      case "send": {
        await this.ready;
        const eng = this.engine;
        if (!eng) {
          this.emit({ t: "error", kind: "internal", message: "Pick a model first." });
          this.emit({ t: "done", reason: "error" });
          return;
        }
        if (this.busy) await this.busy.catch(() => {});
        this.busy = eng.send(withUsageNote(cmd.text, eng.spend?.()), cmd.attachments ?? []).catch((e) => {
          this.emit({ t: "error", kind: errorKind(e), message: (e as Error).message });
          this.emit({ t: "done", reason: "error" });
        });
        await this.busy;
        this.busy = null;
        return;
      }
      case "steer":
        if (!this.engine?.steer?.(cmd.id, cmd.text, cmd.images)) this.emit({ t: "unsteered", id: cmd.id });
        return;
      case "unsteer":
        return void this.engine?.unsteer?.(cmd.id);
      case "interrupt":
        return this.engine?.interrupt();
      case "approve":
        return this.engine?.approve(cmd.id, cmd.decision);
      case "answer":
        return this.engine?.answer(cmd.id, cmd.answer);
      case "set":
        await this.ready;
        return this.engine?.set(cmd);
      case "compact": {
        await this.ready;
        if (!this.engine || this.busy) {
          // The UI is waiting on this; never leave it running.
          this.emit({ t: "log", level: "warn", message: this.engine ? "busy; compact skipped" : "no session to compact" });
          this.emit({ t: "done", reason: "end" });
          return;
        }
        let reason: "end" | "interrupted" | "error" = "end";
        this.busy = this.engine.compact(false).catch((e) => {
          if (e instanceof Interrupted) return void (reason = "interrupted");
          reason = "error";
          this.emit({ t: "error", kind: errorKind(e), message: `compact failed: ${(e as Error).message}` });
        });
        await this.busy;
        this.busy = null;
        this.emit({ t: "done", reason });
        return;
      }
      case "clear":
        return this.engine?.clear();
      case "close":
        return this.close();
      case "remember": {
        await this.ready;
        const m = this.opts ? memoryFor(this.opts) : undefined;
        if (!m?.write) {
          this.emit({ t: "error", kind: "internal", message: "Memory is off or read-only for this session, so nothing was saved." });
          return;
        }
        try {
          const r = await m.store.save(this.opts?.memory?.project ? "project" : "global", fromRemember(cmd.text));
          this.emit({ t: "memory", name: fromRemember(cmd.text).name, scope: r.scope, updated: r.updated });
        } catch (e) {
          this.emit({ t: "error", kind: "internal", message: (e as Error).message });
        }
        return;
      }
      case "mcp_probe": {
        const r = await probe(cmd.server, commandEnv(), cmd.root);
        this.emit({ t: "mcp_status", id: cmd.id, ...r });
        return;
      }
      case "mcp_reconnect":
        await this.engine?.mcpReconnect?.(cmd.server);
        return;
      case "limits":
        return setLimitWindows(cmd.windows);
      case "browser_result": {
        this.engine?.browserResult?.(cmd.id, { ok: cmd.ok, text: cmd.text, page: cmd.page, image: cmd.image });
        return;
      }
      case "draft": {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 120_000);
        try {
          const text = await runDraft(cmd.provider, cmd.model, cmd.kind, cmd.input, ac.signal);
          this.emit({ t: "draft", id: cmd.id, text: finishDraft(cmd.kind, text, cmd.input) });
        } catch (e) {
          this.emit({ t: "draft", id: cmd.id, error: (e as Error).message });
        } finally {
          clearTimeout(timer);
        }
        return;
      }
      case "listModels": {
        const p = cmd.provider;
        try {
          const models = p.kind === "scripted" ? SCRIPTED_MODELS : p.kind === "muse" ? await listMuseModels() : await listModels(p);
          this.emit({ t: "models", provider: p.id, models });
        } catch (e) {
          this.emit({ t: "models", provider: p.id, models: [], error: (e as Error).message });
        }
        return;
      }
    }
  }

  close() {
    this.engine?.close();
    this.engine = null;
  }
}

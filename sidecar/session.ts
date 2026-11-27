// One chat session in the sidecar: picks the engine for the provider, runs
// turns one at a time, and turns every failure into an event.

import { OllamaModel, OpenAIModel, listModels } from "./adapters.ts";
import { errorKind, type Engine } from "./engine.ts";
import { listMuseModels, MuseEngine } from "./muse.ts";
import { NativeEngine } from "./native.ts";
import type { AgentCommand, AgentEvent, StartOptions } from "./protocol.ts";
import { SCRIPTED_MODELS, ScriptedModel } from "./scripted.ts";

export type Out = (sid: string, e: AgentEvent) => void;

/** Commands run with the sidecar's own environment, which the core already cleaned. */
const commandEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.NOVA_DATA_DIR;
  delete env.NOVA_DEV;
  return env;
};

export function makeEngine(o: StartOptions, emit: (e: AgentEvent) => void): Promise<Engine> | Engine {
  const native = (model: ConstructorParameters<typeof NativeEngine>[0]) =>
    new NativeEngine(model, { ...o, env: commandEnv(), history: (o.resume as { native?: never[] } | undefined)?.native }, emit);
  switch (o.provider.kind) {
    case "scripted":
      return native(new ScriptedModel({ pace: Number(process.env.NOVA_SCRIPT_PACE ?? 35) }));
    case "openai":
      if (!o.provider.baseUrl) throw new Error("This provider has no base URL. Set one in Settings › Providers.");
      return native(new OpenAIModel(o.provider.baseUrl, o.provider.key));
    case "ollama":
      return native(new OllamaModel(o.provider.baseUrl ?? "http://localhost:11434", o.window));
    case "muse":
      return new MuseEngine(o, emit);
    case "anthropic":
      // Loaded only when used: the SDK is large.
      return import("./sdk.ts").then((m) => new m.SdkEngine(o, emit));
  }
}

export class Session {
  private sid: string;
  private out: Out;
  private engine: Engine | null = null;
  private busy: Promise<void> | null = null;
  /** Settles when the latest `start` has its engine (commands after it wait). */
  private ready: Promise<void> = Promise.resolve();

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
        this.ready = (async () => {
          try {
            this.engine = await makeEngine(o, this.emit);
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
        this.busy = eng.send(cmd.text, cmd.attachments ?? []).catch((e) => {
          this.emit({ t: "error", kind: errorKind(e), message: (e as Error).message });
          this.emit({ t: "done", reason: "error" });
        });
        await this.busy;
        this.busy = null;
        return;
      }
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
        this.busy = this.engine.compact(false).catch((e) => this.emit({ t: "error", kind: errorKind(e), message: `compact failed: ${(e as Error).message}` }));
        await this.busy;
        this.busy = null;
        this.emit({ t: "done", reason: "end" });
        return;
      }
      case "clear":
        return this.engine?.clear();
      case "close":
        return this.close();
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

// One chat session in the sidecar: picks the engine for the provider, runs
// turns one at a time, and turns every failure into an event.

import { OLLAMA_NUM_CTX, OllamaModel, OpenAIModel, listModels } from "./adapters.ts";
import { finishDraft, runDraft } from "./draft.ts";
import { Interrupted, errorKind, estTokens, newId, secretsOf, sleep, type Engine } from "./engine.ts";
import { commandEnv, makeEnvironment } from "./env.ts";
import { Guide } from "./guide.ts";
import { mapFor, type MapView } from "./map.ts";
import { mapData } from "./mapdata.ts";
import { forMessage } from "./mappick.ts";
import { MemoryStore, dataDir, fromRemember, memoryFor } from "./memory.ts";
import { listMuseModels, MuseEngine } from "./muse.ts";
import { NativeEngine } from "./native.ts";
import { probe } from "./mcp.ts";
import { setLimitWindows, withUsageNote } from "./limits.ts";
import { mapOn, type AgentCommand, type AgentEvent, type Attachment, type MapAsk, type MapEdit, type MapPick, type StartOptions } from "./protocol.ts";
import { SCRIPTED_MODELS, ScriptedModel } from "./scripted.ts";

export type Out = (sid: string, e: AgentEvent) => void;

export function makeEngine(o: StartOptions, emit: (e: AgentEvent) => void, sessionId?: string, guide?: Guide): Promise<Engine> | Engine {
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
        guide,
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
      return new MuseEngine(o, emit, guide);
    case "anthropic":
      if (remote) throw new Error(REMOTE_ONLY_NATIVE);
      // Loaded only when used: the SDK is large.
      return import("./sdk.ts").then((m) => new m.SdkEngine(o, emit, sessionId, guide));
  }
}

export const REMOTE_ONLY_NATIVE =
  "Dev container and SSH sessions run on NovaCode's own agent loop in this build (OpenAI-compatible, Ollama, LM Studio). Pick one of those models, or run this session in a worktree.";

/** How long a message waits for the map. */
const MAP_WAIT = 8000;
const NO_EDIT: MapEdit = { without: [], with: [] };
/** Files and notes as one text. */
const together = (files: string, notes: string) => [files, notes].filter(Boolean).join("\n\n");

export class Session {
  private sid: string;
  private out: Out;
  private engine: Engine | null = null;
  private busy: Promise<void> | null = null;
  /** Settles when the latest `start` has its engine (commands after it wait). */
  private ready: Promise<void> = Promise.resolve();
  /** Options of the latest start. */
  private opts: StartOptions | null = null;
  /** Files the model knows, by content id. "" for a path only. */
  private mapped = new Map<string, string>();
  /** The session's project map, or null when off. */
  private guide: Guide | null = null;
  /** Lets Stop end the wait for the map. */
  private mapWait: AbortController | null = null;

  constructor(sid: string, out: Out) {
    this.sid = sid;
    this.out = out;
  }

  private emit = (e: AgentEvent) => {
    if (e.t === "compacted" || (e.t === "done" && e.reason === "error")) this.forget();
    this.out(this.sid, e);
  };

  /** The model may have lost the files and notes. */
  private forget() {
    this.mapped.clear();
    this.guide?.clear();
  }

  /** Map text for a message, or null when the user stopped. */
  private async projectMap(about: string, attached: Attachment[], edit: MapEdit): Promise<Attachment[] | null> {
    const guide = this.guide;
    if (!guide || edit.off || !(about.trim() || attached.length)) return [];
    const wait = (this.mapWait = new AbortController());
    const slow = setTimeout(() => this.emit({ t: "status", kind: "map" }), 300);
    try {
      const view = await Promise.race([guide.view(), sleep(MAP_WAIT, wait.signal)]);
      if (wait.signal.aborted) return null;
      if (!view) throw new Error(`not ready after ${MAP_WAIT / 1000} s`);
      const idOf = (p: string) => view.files.get(p)?.id;
      const paths = attached.map((a) => a.path);
      const list = forMessage(view, about, paths, this.mapped, edit);
      for (const p of paths) if (idOf(p)) this.mapped.set(p, idOf(p)!);
      const notes = await guide.notes([...list.files, ...paths], view);
      if (wait.signal.aborted) {
        this.forget();
        return null;
      }
      if (!list.files.length && !notes.count) return [];
      for (const p of list.more) this.mapped.set(p, "");
      for (const f of list.files) this.mapped.set(f, idOf(f)!);
      const text = together(list.text, notes.text);
      const count = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? "" : "s"}`] : []);
      const id = newId("map");
      this.emit({ t: "step", id, kind: "map", target: [...count(list.files.length, "file"), ...count(notes.count, "note")].join(", ") });
      this.emit({ t: "step_end", id, ok: true, meta: `about ${estTokens(text)} tokens`, detail: { kind: "text", text } });
      return [{ path: "NovaCode project map", text }];
    } catch (e) {
      this.emit({ t: "log", level: "warn", message: `project map: ${(e as Error).message}; the message went without it` });
      return [];
    } finally {
      clearTimeout(slow);
      wait.abort();
      this.mapWait = null;
    }
  }

  /** What the map would send. Changes nothing. */
  private async mapPick(ask: MapAsk): Promise<MapPick> {
    const nothing: MapPick = { files: [], more: 0, notes: 0, tokens: 0 };
    const edit = ask.edit ?? NO_EDIT;
    if (edit.off || !(ask.text.trim() || ask.attached.length)) return nothing;
    // A new engine knows no files yet.
    const own = this.guide && this.opts?.map?.project === ask.project && this.opts.root === ask.root ? this.guide : null;
    const guide = own ?? new Guide({ map: { project: ask.project }, root: ask.root, memory: ask.memory });
    const wait = new AbortController();
    try {
      const view = await Promise.race([guide.view(), sleep(MAP_WAIT, wait.signal)]);
      if (!view) return nothing;
      const list = forMessage(view, ask.text, ask.attached, own ? this.mapped : new Map(), edit);
      const notes = await guide.peek([...list.files, ...ask.attached], view);
      const text = together(list.text, notes.text);
      return { files: list.files, more: list.more.length, notes: notes.count, tokens: text ? estTokens(text) : 0 };
    } catch {
      return nothing;
    } finally {
      wait.abort();
    }
  }

  async handle(cmd: AgentCommand) {
    switch (cmd.c) {
      case "start": {
        this.mapWait?.abort();
        this.mapped.clear();
        this.engine?.close();
        this.engine = null;
        const { c: _c, ...o } = cmd;
        void _c;
        this.opts = o;
        this.guide = mapOn(o) ? new Guide(o) : null;
        this.ready = (async () => {
          try {
            this.engine = await makeEngine(o, this.emit, this.sid, this.guide ?? undefined);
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
        const attached = cmd.attachments ?? [];
        this.busy = (async () => {
          const map = await this.projectMap(cmd.about ?? cmd.text, attached, cmd.map ?? NO_EDIT);
          if (!map) return this.emit({ t: "done", reason: "interrupted" });
          await eng.send(withUsageNote(cmd.text, eng.spend?.()), [...map, ...attached]);
        })().catch((e) => {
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
        this.mapWait?.abort();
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
        // A running turn still writes into the conversation: it ends first.
        if (this.busy) {
          this.engine?.interrupt();
          await this.busy.catch(() => {});
        }
        this.forget();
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
      case "map": {
        let view: MapView;
        try {
          view = await mapFor(cmd.project).at(cmd.root);
        } catch (e) {
          this.emit({ t: "map", id: cmd.id, error: (e as Error).message });
          return;
        }
        // Without memories the map still works, just without notes.
        const memories = await new MemoryStore(dataDir(), cmd.project).list().catch(() => []);
        this.emit({ t: "map", id: cmd.id, data: mapData(view, memories) });
        return;
      }
      case "map_pick":
        return this.emit({ t: "map_pick", id: cmd.id, ...(await this.mapPick(cmd)) });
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
    this.mapWait?.abort();
    this.engine?.close();
    this.engine = null;
  }
}

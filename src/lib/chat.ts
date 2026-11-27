// The chat for the open project: sends messages to the agent sidecar, folds
// its events into the thread, queues follow-ups, runs slash commands, and
// saves the thread to the project's chat file.

import { batch, createSignal } from "solid-js";
import { isWaiting, type AgentCommand, type AgentEvent, type Approvals, type Attachment, type Decision, type Effort, type Envelope, type ModelInfo } from "../../sidecar/protocol.ts";
import { catalogEntry, newProviderId, resolveModel, windowOf, type AgentSettings, type ModelEntry, type ProviderConfig } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { editQueued, enqueue, removeQueued, takeNext, type Queued } from "./queue";
import { mentionedFiles, parseSlash } from "./slash";
import { addNote, canResume, carryOver, emptyThread, persistable, reduce, restore, userSends, type ThreadState } from "./thread";

export interface ChatDeps {
  api: AgentApi;
  agent: () => AgentSettings;
  setAgent: (a: AgentSettings) => void;
  root: () => string | null;
  /** Live text of a project file (open buffer first), or null. */
  fileText: (rel: string) => Promise<string | null>;
  toast: (s: string) => void;
  /** Opens the model picker / settings (slash commands). */
  ui: { openModelPicker(): void; openApprovals(): void; openHelp(): void; openProviders(): void };
  now?: () => number;
}

const SETTINGS_SID = "settings";

export function createChat(d: ChatDeps) {
  const now = d.now ?? (() => performance.now());
  const [thread, setThread] = createSignal<ThreadState>(emptyThread());
  const [queue, setQueue] = createSignal<Queued[]>([]);
  const [files, setFiles] = createSignal<string[]>([]);
  const [attached, setAttached] = createSignal<string[]>([]);
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  const [loading, setLoading] = createSignal<Record<string, boolean>>({});
  let sid = newSid();
  let started = ""; // what the sidecar session was started with
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let chatRoot: string | null = null;
  const modelWaiters = new Map<string, (r: { models: ModelInfo[]; error?: string }) => void>();

  function newSid() {
    return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  const current = () => resolveModel(d.agent());

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), 700);
  }

  async function save() {
    clearTimeout(saveTimer);
    if (!chatRoot) return;
    const data = JSON.stringify({ v: 1, sid, ...persistable(thread()) });
    await d.api.chatSave(chatRoot, data).catch((e) => console.error("novacode: could not save the chat", e));
  }

  /** Loads the project's chat (or starts empty). */
  async function openProject(root: string | null) {
    if (thread().running) await interrupt();
    await save();
    chatRoot = root;
    started = "";
    setQueue([]);
    setAttached([]);
    setExpanded({});
    if (!root) {
      setThread(emptyThread());
      setFiles([]);
      return;
    }
    let raw: unknown = null;
    try {
      const s = await d.api.chatLoad(root);
      raw = s ? JSON.parse(s) : null;
    } catch (e) {
      console.error("novacode: could not read the chat file", e);
    }
    sid = raw && typeof (raw as { sid?: unknown }).sid === "string" ? (raw as { sid: string }).sid : newSid();
    setThread(restore(raw));
    void refreshFiles();
  }

  async function refreshFiles() {
    try {
      setFiles(await d.api.listFiles());
    } catch {
      setFiles([]);
    }
  }

  function onEvent(e: Envelope<AgentEvent>) {
    if (e.sid === SETTINGS_SID || (e.t === "models" && modelWaiters.has(e.provider))) {
      if (e.t === "models") {
        modelWaiters.get(e.provider)?.({ models: e.models, error: e.error });
        modelWaiters.delete(e.provider);
      }
      return;
    }
    if (e.sid !== sid && e.sid !== "*") return;
    if (e.sid === "*" && (e.t === "ready" || e.t === "log")) return;
    if (e.t === "log") {
      if (e.level === "warn") console.warn("novacode agent:", e.message);
      return;
    }
    // The process died: start the session again with the next message, even
    // when nothing was running (the reset must come before the idle return).
    if (e.sid === "*" && e.t === "error") started = "";
    if (e.sid === "*" && !thread().running) return;
    if (e.t === "status" && holdStatus(e)) return;
    if (e.t !== "status" && e.t !== "text" && e.t !== "usage") flushHeld(e.t === "done");
    const before = thread();
    const next = reduce(before, e, now());
    setThread(next);
    if (e.t === "step_end" && (e.detail?.kind === "diff" || e.detail?.kind === "run")) void refreshFiles();
    if (e.t !== "text" && e.t !== "usage" && e.t !== "status") scheduleSave();
    if (e.t === "done") {
      void save();
      // Queued follow-ups wait after a stop or an error; only a finished run sends the next.
      if (e.reason !== "end") return;
      const [nx, rest] = takeNext(queue());
      if (nx) {
        setQueue(rest);
        setTimeout(() => void send(nx.text), 350);
      }
    }
  }

  // A status with a target (a file, a command) stays up at least STATUS_HOLD
  // ms, so it can be read: a fast tool step would otherwise flash past in a
  // few milliseconds before the next "Thinking". Waiting states never wait.
  const STATUS_HOLD = 700;
  let shownAt = 0;
  let held: Extract<AgentEvent, { t: "status" }> | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  function holdStatus(e: Extract<AgentEvent, { t: "status" }>): boolean {
    const cur = thread().status;
    const age = Date.now() - shownAt;
    const plain = !e.target && !isWaiting(e.kind);
    if (cur && cur.target && !isWaiting(cur.kind) && plain && age < STATUS_HOLD) {
      held = e;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => flushHeld(false), STATUS_HOLD - age);
      return true;
    }
    held = null;
    clearTimeout(holdTimer);
    if (e.target) shownAt = Date.now();
    return false;
  }
  function flushHeld(drop: boolean) {
    clearTimeout(holdTimer);
    const h = held;
    held = null;
    if (h && !drop && thread().running) setThread(reduce(thread(), h, now()));
  }

  function startKey(p: ProviderConfig, m: ModelEntry) {
    return `${p.id}|${p.kind}|${p.baseUrl ?? ""}|${m.id}`;
  }

  async function ensureStarted(): Promise<boolean> {
    const cur = current();
    const root = d.root();
    if (!root) {
      d.toast("Open a folder first");
      return false;
    }
    if (!cur) {
      d.toast("Connect a model provider first");
      d.ui.openProviders();
      return false;
    }
    const key = startKey(cur.provider, cur.model);
    if (started === key) return true;
    const a = d.agent();
    // The new engine resumes its own state when it has some; otherwise it
    // gets the thread so far as text, so a provider switch keeps the context.
    const resumable = canResume(thread().resume, cur.provider.kind);
    const hasThread = thread().items.some((i) => i.k === "user");
    const cmd: Envelope<AgentCommand> = {
      sid,
      c: "start",
      provider: { id: cur.provider.id, kind: cur.provider.kind, baseUrl: cur.provider.baseUrl },
      model: cur.model.id,
      window: windowOf(cur.provider, cur.model),
      effort: a.effort,
      approvals: a.approvals,
      root,
      compactAt: a.compactAt,
      resume: resumable ? thread().resume : undefined,
      carry: !resumable && hasThread ? carryOver(thread().items) : undefined,
    };
    await d.api.send(cmd);
    started = key;
    return true;
  }

  async function attachmentsFor(text: string): Promise<Attachment[]> {
    const paths = [...new Set([...attached(), ...mentionedFiles(text, new Set(files()))])];
    const out: Attachment[] = [];
    for (const p of paths) {
      const t = await d.fileText(p);
      if (t !== null) out.push({ path: p, text: t.length > 200_000 ? t.slice(0, 200_000) + "\n…(cut at 200 kB)" : t });
    }
    return out;
  }

  /** Sends a message, runs a slash command, or queues while a run is going. */
  async function send(text: string): Promise<boolean> {
    const t = text.trim();
    if (!t) return false;
    const slash = parseSlash(t);
    if (slash) return runSlash(slash.name, slash.arg);
    if (thread().running) {
      setQueue(enqueue(queue(), t));
      d.toast("Queued. NovaCode reads it after the current run");
      return true;
    }
    try {
      if (!(await ensureStarted())) return false;
      const atts = await attachmentsFor(t);
      batch(() => {
        setThread(userSends(thread(), t, atts.map((a) => a.path), now()));
        setAttached([]);
      });
      scheduleSave();
      await d.api.send({ sid, c: "send", text: t, attachments: atts });
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      started = "";
      setThread(reduce(reduce(thread(), { t: "error", kind: "internal", message: msg }, now()), { t: "done", reason: "error" }, now()));
      return false;
    }
  }

  async function interrupt() {
    if (!thread().running) return;
    await d.api.send({ sid, c: "interrupt" }).catch(() => {});
  }

  async function compact() {
    if (thread().running) {
      d.toast("Wait for the run to finish, or stop it first");
      return;
    }
    if (!thread().items.length) {
      d.toast("Nothing to compact yet");
      return;
    }
    try {
      if (!(await ensureStarted())) return;
      setThread({ ...thread(), running: true, status: { kind: "think", target: "compacting the conversation", since: now() } });
      await d.api.send({ sid, c: "compact" });
    } catch (e) {
      d.toast(e instanceof Error ? e.message : String(e));
      setThread({ ...thread(), running: false, status: null });
    }
  }

  async function clear() {
    if (thread().running) await interrupt();
    if (started) await d.api.send({ sid, c: "clear" }).catch(() => {});
    started = "";
    sid = newSid();
    setThread(emptyThread());
    setQueue([]);
    setExpanded({});
    await save();
  }

  function setEffort(e: Effort) {
    d.setAgent({ ...d.agent(), effort: e });
    if (started) void d.api.send({ sid, c: "set", effort: e }).catch(() => {});
  }
  function setApprovals(a: Approvals) {
    d.setAgent({ ...d.agent(), approvals: a });
    if (started) void d.api.send({ sid, c: "set", approvals: a }).catch(() => {});
  }
  function setCompactAt(v: number) {
    d.setAgent({ ...d.agent(), compactAt: v });
    if (started) void d.api.send({ sid, c: "set", compactAt: v }).catch(() => {});
  }
  function pickModel(provider: string, id: string) {
    const a = d.agent();
    d.setAgent({ ...a, model: { provider, id } });
    const cur = current();
    if (!started || !cur) return;
    // Same provider: switch in place; another provider needs a new start.
    if (started.startsWith(`${cur.provider.id}|`)) {
      void d.api.send({ sid, c: "set", model: cur.model.id, window: windowOf(cur.provider, cur.model) }).catch(() => {});
      started = startKey(cur.provider, cur.model);
    } else started = "";
  }

  async function runSlash(name: string, arg: string): Promise<boolean> {
    switch (name) {
      case "/compact":
        await compact();
        return true;
      case "/clear":
        await clear();
        d.toast("Started a fresh conversation");
        return true;
      case "/model":
        d.ui.openModelPicker();
        return true;
      case "/effort": {
        const v = arg.toLowerCase() as Effort;
        if (["low", "medium", "high", "xhigh", "max"].includes(v)) {
          setEffort(v);
          d.toast(`Effort: ${v}`);
        } else d.ui.openModelPicker();
        return true;
      }
      case "/approvals":
        d.ui.openApprovals();
        return true;
      case "/stop":
        if (thread().running) await interrupt();
        else d.toast("Nothing is running");
        return true;
      case "/help":
        d.ui.openHelp();
        return true;
      default: {
        const later = name === "/fork" || name === "/rewind" ? "M3" : name === "/review" ? "M4" : "M6";
        d.toast(`${name} arrives in ${later}`);
        return true;
      }
    }
  }

  function approve(id: string, decision: Decision) {
    if (decision === "always") d.toast("Allowed for the rest of this session");
    void d.api.send({ sid, c: "approve", id, decision }).catch((e) => d.toast(String(e)));
  }
  function answer(id: string, a: string | null) {
    void d.api.send({ sid, c: "answer", id, answer: a }).catch((e) => d.toast(String(e)));
  }

  // ── providers ──────────────────────────────────────────

  /** Asks the sidecar for a provider's models (the core adds the key). */
  function fetchModels(p: ProviderConfig): Promise<{ models: ModelInfo[]; error?: string }> {
    return new Promise((res) => {
      const t = setTimeout(() => {
        modelWaiters.delete(p.id);
        res({ models: [], error: "No answer from the provider in 30 s" });
      }, 30_000);
      modelWaiters.set(p.id, (r) => {
        clearTimeout(t);
        res(r);
      });
      d.api.send({ sid: SETTINGS_SID, c: "listModels", provider: { id: p.id, kind: p.kind, baseUrl: p.baseUrl } }).catch((e) => {
        clearTimeout(t);
        modelWaiters.delete(p.id);
        res({ models: [], error: e instanceof Error ? e.message : String(e) });
      });
    });
  }

  /** Loads (or reloads) a provider's model list; keeps the user's on/off picks. */
  async function loadModels(id: string): Promise<string | null> {
    const p = d.agent().providers.find((x) => x.id === id);
    if (!p) return "provider not found";
    setLoading({ ...loading(), [id]: true });
    const r = await fetchModels(p);
    setLoading({ ...loading(), [id]: false });
    if (r.error) return r.error;
    const old = new Map(p.models.map((m) => [m.id, m]));
    const models = r.models.map((m) => ({ id: m.id, name: m.name, window: m.window, on: old.get(m.id)?.on ?? true }));
    const a = d.agent();
    d.setAgent({ ...a, providers: a.providers.map((x) => (x.id === id ? { ...x, models } : x)) });
    return null;
  }

  /** Adds a provider, stores its key in the keychain, loads its models. */
  async function addProvider(preset: string, o: { key?: string; baseUrl?: string; name?: string }): Promise<string | null> {
    const c = catalogEntry(preset);
    if (!c) return "unknown provider";
    const baseUrl = (o.baseUrl ?? c.baseUrl)?.trim();
    if (c.auth === "url+key" && !baseUrl) return "Add the base URL first.";
    if (baseUrl && !/^https?:\/\/\S+$/i.test(baseUrl)) return "The base URL must start with http:// or https://";
    if (c.auth === "key" && !o.key?.trim()) return "Paste a key first.";
    const a = d.agent();
    const id = newProviderId(preset, a.providers);
    if (o.key?.trim()) {
      try {
        await d.api.secretSet(id, o.key.trim());
      } catch (e) {
        return `Could not save the key in the keychain: ${e instanceof Error ? e.message : e}`;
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

  async function replaceKey(id: string, key: string): Promise<string | null> {
    if (!key.trim()) return "Paste a key first.";
    try {
      await d.api.secretSet(id, key.trim());
    } catch (e) {
      return `Could not save the key: ${e instanceof Error ? e.message : e}`;
    }
    const a = d.agent();
    d.setAgent({ ...a, providers: a.providers.map((x) => (x.id === id ? { ...x, hasKey: true } : x)) });
    if (started.startsWith(`${id}|`)) started = "";
    return loadModels(id);
  }

  async function removeProvider(id: string) {
    await d.api.secretDelete(id).catch(() => {});
    const a = d.agent();
    d.setAgent({ ...a, providers: a.providers.filter((x) => x.id !== id), model: a.model?.provider === id ? null : a.model });
    if (started.startsWith(`${id}|`)) started = "";
  }

  function toggleModel(provider: string, model: string) {
    const a = d.agent();
    d.setAgent({
      ...a,
      providers: a.providers.map((p) => (p.id === provider ? { ...p, models: p.models.map((m) => (m.id === model ? { ...m, on: !m.on } : m)) } : p)),
    });
  }

  return {
    /** Starts receiving sidecar events. */
    listen: () => d.api.attach(onEvent),
    thread,
    queue,
    files,
    attached,
    expanded,
    loading,
    current,
    openProject,
    refreshFiles,
    onEvent,
    send,
    interrupt,
    compact,
    clear,
    approve,
    answer,
    setEffort,
    setApprovals,
    setCompactAt,
    pickModel,
    attach: (p: string) => {
      if (!attached().includes(p)) setAttached([...attached(), p]);
    },
    detach: (p: string) => setAttached(attached().filter((x) => x !== p)),
    editQueued: (id: string, text: string) => setQueue(editQueued(queue(), id, text)),
    removeQueued: (id: string) => setQueue(removeQueued(queue(), id)),
    toggle: (id: string, def: boolean) => setExpanded({ ...expanded(), [id]: !(expanded()[id] ?? def) }),
    isOpen: (id: string, def: boolean) => expanded()[id] ?? def,
    addProvider,
    replaceKey,
    removeProvider,
    loadModels,
    toggleModel,
    /** Dev only: feeds recorded events into the thread without the sidecar. */
    replay(events: AgentEvent[], pace = 400) {
      setThread(userSends(thread(), "(replay) status states the scripted model cannot reach", [], now()));
      // Fresh ids per replay, so a second run never merges into the first.
      const run = Date.now().toString(36);
      const fresh = events.map((e) => ("id" in e ? { ...e, id: `${e.id}-${run}` } : e) as AgentEvent);
      fresh.forEach((e, i) => setTimeout(() => setThread(reduce(thread(), e, now())), (i + 1) * pace));
    },
    note: (t: string) => setThread(addNote(thread(), t)),
    get sid() {
      return sid;
    },
    save,
  };
}

export type Chat = ReturnType<typeof createChat>;

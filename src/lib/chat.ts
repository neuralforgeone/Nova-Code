// One session's chat: sends messages to the agent sidecar, folds its events
// into the thread, queues follow-ups, runs slash commands, and saves the
// thread, the draft and the queue to the session's chat file.
//
// Crash safety: the user's message is written before it goes to the agent
// (write-ahead), partial replies are saved while they stream, files are
// written atomically by the Rust core, and a run that was going when the app
// died comes back marked interrupted with a "continue" action.

import { batch, createSignal } from "solid-js";
import { SLASH } from "./slash";
import { isWaiting, type AgentCommand, type AgentEvent, type Approvals, type Attachment, type Decision, type Effort, type Envelope, type StartOptions } from "../../sidecar/protocol.ts";
import { resolveModel, windowOf, type AgentSettings, type ModelEntry, type ProviderConfig } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { enqueue, editQueued, removeQueued, takeNext, type Queued } from "./queue";
import { mentionedFiles, parseSlash } from "./slash";
import { addNote, canResume, carryOver, emptyThread, persistable, reduce, restore, userSends, type ThreadState } from "./thread";

export interface ChatHooks {
  /** Before the first message of a session: creates its worktree and shows the steps. False stops the send. */
  beforeSend?(text: string, chat: Chat): Promise<boolean>;
  /** Extra start options: environment, memory, project approvals. */
  startExtras?(): Pick<StartOptions, "env" | "memory" | "allow" | "browser">;
  /** The user picked "always in this project". */
  onRemember?(tool: "edit" | "command", command?: string): void;
  /** The environment finished its first-start steps. */
  onEnvReady?(): void;
  /** Something visible changed (state, changes, title): the session list refreshes. */
  onActivity?(e: AgentEvent | null): void;
}

export interface ChatDeps {
  api: AgentApi;
  /** The session id; also the sidecar session id. */
  sid: string;
  agent: () => AgentSettings;
  setAgent: (a: AgentSettings) => void;
  /** The folder the session works in (its worktree, or the project). */
  root: () => string | null;
  /** Live text of a project file (open buffer first), or null. */
  fileText: (rel: string) => Promise<string | null>;
  toast: (s: string) => void;
  /** Opens the model picker / settings (slash commands). */
  ui: { openModelPicker(): void; openApprovals(): void; openHelp(): void; openProviders(): void; focusComposer?(): void; startReview?(): void };
  hooks?: ChatHooks;
  now?: () => number;
}

/** The chat file key for a session (the Rust core hashes it into a file name). */
export const chatKey = (sid: string) => `session:${sid}`;

export function createChat(d: ChatDeps) {
  const now = d.now ?? (() => performance.now());
  const sid = d.sid;
  const [thread, setThreadRaw] = createSignal<ThreadState>(emptyThread());
  const [queue, setQueueRaw] = createSignal<Queued[]>([]);
  const [draft, setDraftRaw] = createSignal("");
  const [files, setFiles] = createSignal<string[]>([]);
  const [attached, setAttached] = createSignal<string[]>([]);
  /** Chips that are not files: a picked element or a screenshot from the browser. */
  const [extras, setExtras] = createSignal<{ id: string; label: string; text: string; image?: string }[]>([]);
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  let started = ""; // what the sidecar session was started with
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let loaded = false;

  const current = () => resolveModel(d.agent());
  const setThread = (t: ThreadState) => setThreadRaw(t);
  const setQueue = (q: Queued[]) => {
    setQueueRaw(q);
    scheduleSave(300);
  };

  // Throttled, not only debounced: a stream of events still writes at least
  // every MAX_WAIT ms, so a crash mid-reply loses at most that much.
  const MAX_WAIT = 1500;
  let pendingSince = 0;
  function scheduleSave(ms = 700) {
    const now = Date.now();
    if (saveTimer === undefined) pendingSince = now;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), Math.max(0, Math.min(ms, MAX_WAIT - (now - pendingSince))));
  }

  async function save() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!loaded) return;
    const data = JSON.stringify({ v: 2, sid, ...persistable(thread()), draft: draft(), queue: queue() });
    await d.api.chatSave(chatKey(sid), data).catch((e) => console.error("novacode: could not save the chat", e));
  }

  /** Loads the session's chat file once (draft, queue, thread; an interrupted run is marked). */
  let loading: Promise<void> | null = null;
  function load(): Promise<void> {
    loading ??= loadNow();
    return loading;
  }
  async function loadNow() {
    let raw: Record<string, unknown> | null = null;
    try {
      const s = await d.api.chatLoad(chatKey(sid));
      raw = s ? JSON.parse(s) : null;
    } catch (e) {
      console.error("novacode: could not read the chat file", e);
    }
    batch(() => {
      setThreadRaw(restore(raw));
      setDraftRaw(typeof raw?.draft === "string" ? raw.draft : "");
      setQueueRaw(Array.isArray(raw?.queue) ? (raw!.queue as Queued[]).filter((q) => q && typeof q.text === "string" && typeof q.id === "string") : []);
    });
    loaded = true;
    if (thread().interrupted) await save(); // records the interruption so a second restart says it once
  }

  async function refreshFiles() {
    try {
      setFiles(await d.api.listFiles());
    } catch {
      setFiles([]);
    }
  }

  function onEvent(e: Envelope<AgentEvent>) {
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
    if (e.t === "remember") {
      d.hooks?.onRemember?.(e.tool, e.command);
      return;
    }
    if (e.t === "env_ready") {
      d.hooks?.onEnvReady?.();
      return;
    }
    if (e.t === "status" && holdStatus(e)) return;
    if (e.t !== "status" && e.t !== "text" && e.t !== "usage") flushHeld(e.t === "done");
    setThread(reduce(thread(), e, now()));
    if (e.t === "step_end" && (e.detail?.kind === "diff" || e.detail?.kind === "run")) void refreshFiles();
    // Partial replies are saved while they stream; everything else soon after.
    if (e.t === "text") scheduleSave(1200);
    else if (e.t !== "usage" && e.t !== "status") scheduleSave();
    if (e.t !== "text" && e.t !== "usage") d.hooks?.onActivity?.(e);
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

  /** Can a message go out at all (folder and model)? Says why not. */
  function canSend(): boolean {
    if (!d.root()) {
      d.toast("Open a folder first");
      return false;
    }
    if (!current()) {
      d.toast("Connect a model provider first");
      d.ui.openProviders();
      return false;
    }
    return true;
  }

  async function ensureStarted(): Promise<boolean> {
    const cur = current();
    const root = d.root();
    if (!cur || !root) return false;
    const key = `${startKey(cur.provider, cur.model)}|${root}`;
    if (started === key) return true;
    const a = d.agent();
    // The new engine resumes its own state when it has some; otherwise it
    // gets the thread so far as text, so a provider switch keeps the context.
    const resumable = canResume(thread().resume, cur.provider.kind);
    // Everything before the message being sent now (that one goes in the turn itself).
    const prior = resumable ? "" : carryOver(thread().items.slice(0, -1));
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
      carry: prior || undefined,
      ...(d.hooks?.startExtras?.() ?? {}),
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
    for (const x of extras()) out.push({ path: x.label, text: x.text });
    return out;
  }

  /** Feeds a local event into the thread (environment steps the UI runs itself). */
  function inject(e: AgentEvent) {
    setThread(reduce(thread(), e, now()));
    d.hooks?.onActivity?.(e);
  }

  /** Sends a message, runs a slash command, or queues while a run is going. */
  async function send(text: string): Promise<boolean> {
    const t = text.trim();
    if (!t) return false;
    // Never race the chat file: a send before it loaded would be overwritten.
    await load();
    const slash = parseSlash(t);
    if (slash) return runSlash(slash.name, slash.arg);
    if (thread().running) {
      setQueue(enqueue(queue(), t));
      d.toast("Queued. NovaCode reads it after the current run");
      return true;
    }
    if (!canSend()) return false;
    try {
      const atts = await attachmentsFor(t);
      batch(() => {
        setThread({ ...userSends(thread(), t, atts.map((a) => a.path), now()), interrupted: false });
        setAttached([]);
        setExtras([]);
      });
      // Write-ahead: the message is on disk before it goes anywhere.
      await save();
      d.hooks?.onActivity?.(null);
      // Every send checks the folder: a worktree that failed (or was cut short
      // by a crash) is made now, never silently replaced by the project folder.
      if (d.hooks?.beforeSend && !(await d.hooks.beforeSend(t, api))) {
        inject({ t: "done", reason: "error" });
        return false;
      }
      if (!(await ensureStarted())) {
        inject({ t: "done", reason: "error" });
        return false;
      }
      await d.api.send({ sid, c: "send", text: t, attachments: atts });
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      started = "";
      inject({ t: "error", kind: "internal", message: msg });
      inject({ t: "done", reason: "error" });
      return false;
    }
  }

  /** After a restart: picks an interrupted run up again. */
  async function continueRun() {
    setThread({ ...thread(), interrupted: false });
    return send("Continue where you left off. NovaCode closed during the last run; check what was already done before repeating anything.");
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
      if (!canSend() || !(await ensureStarted())) return;
      setThread({ ...thread(), running: true, status: { kind: "think", target: "compacting the conversation", since: now() } });
      await d.api.send({ sid, c: "compact" });
    } catch (e) {
      d.toast(e instanceof Error ? e.message : String(e));
      setThread({ ...thread(), running: false, status: null });
    }
  }

  /** Empties the thread; the session (and its worktree) stays. */
  async function clear() {
    if (thread().running) await interrupt();
    if (started) await d.api.send({ sid, c: "clear" }).catch(() => {});
    started = "";
    setThread(emptyThread());
    setQueueRaw([]);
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
      started = `${startKey(cur.provider, cur.model)}|${d.root()}`;
    } else started = "";
  }

  async function remember(text: string) {
    if (!text.trim()) {
      d.toast("Say what to remember: /remember we deploy on Fridays");
      return;
    }
    if (!canSend()) return;
    try {
      await ensureStarted();
      await d.api.send({ sid, c: "remember", text });
    } catch (e) {
      d.toast(e instanceof Error ? e.message : String(e));
    }
  }

  async function runSlash(name: string, arg: string): Promise<boolean> {
    switch (name) {
      case "/compact":
        await compact();
        return true;
      case "/clear":
        await clear();
        d.toast("Cleared this session's conversation");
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
      case "/remember":
        await remember(arg);
        return true;
      case "/stop":
        if (thread().running) await interrupt();
        else d.toast("Nothing is running");
        return true;
      case "/help":
        d.ui.openHelp();
        return true;
      case "/review":
        if (d.ui.startReview) d.ui.startReview();
        else d.toast("Open the Changes view to review");
        return true;
      default: {
        const later = SLASH.find((c) => c.name === name)?.later;
        d.toast(later ? `${name} arrives in ${later}` : `${name} is not a command`);
        return true;
      }
    }
  }

  function approve(id: string, decision: Decision) {
    if (decision === "always") d.toast("Allowed for the rest of this session");
    if (decision === "project") d.toast("Allowed in this project from now on");
    void d.api.send({ sid, c: "approve", id, decision }).catch((e) => d.toast(String(e)));
  }
  function answer(id: string, a: string | null) {
    void d.api.send({ sid, c: "answer", id, answer: a }).catch((e) => d.toast(String(e)));
  }

  /** The engine must start again (provider key changed, environment edited). */
  function restart() {
    started = "";
  }

  const api = {
    sid,
    /** Starts receiving sidecar events (single-chat use; the session store routes events itself). */
    listen: () => d.api.attach(onEvent),
    load,
    thread,
    queue,
    draft,
    setDraft: (t: string) => {
      setDraftRaw(t);
      scheduleSave(400);
    },
    files,
    attached,
    expanded,
    current,
    refreshFiles,
    onEvent,
    inject,
    send,
    continueRun,
    interrupt,
    compact,
    clear,
    approve,
    answer,
    remember,
    restart,
    setEffort,
    setApprovals,
    setCompactAt,
    pickModel,
    attach: (p: string) => {
      if (!attached().includes(p)) setAttached([...attached(), p]);
    },
    detach: (p: string) => setAttached(attached().filter((x) => x !== p)),
    extras,
    addExtra: (x: { id: string; label: string; text: string; image?: string }) => setExtras([...extras().filter((y) => y.id !== x.id), x]),
    removeExtra: (id: string) => setExtras(extras().filter((x) => x.id !== id)),
    editQueued: (id: string, text: string) => setQueue(editQueued(queue(), id, text)),
    removeQueued: (id: string) => setQueue(removeQueued(queue(), id)),
    toggle: (id: string, def: boolean) => setExpanded({ ...expanded(), [id]: !(expanded()[id] ?? def) }),
    isOpen: (id: string, def: boolean) => expanded()[id] ?? def,
    /** Dev only: feeds recorded events into the thread without the sidecar. */
    replay(events: AgentEvent[], pace = 400) {
      setThread(userSends(thread(), "(replay) status states the scripted model cannot reach", [], now()));
      // Fresh ids per replay, so a second run never merges into the first.
      const run = Date.now().toString(36);
      const fresh = events.map((e) => ("id" in e ? { ...e, id: `${e.id}-${run}` } : e) as AgentEvent);
      fresh.forEach((e, i) => setTimeout(() => setThread(reduce(thread(), e, now())), (i + 1) * pace));
    },
    note: (t: string) => setThread(addNote(thread(), t)),
    save,
  };
  return api;
}

export type Chat = ReturnType<typeof createChat>;

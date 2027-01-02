// One session's chat: talks to the sidecar, folds its events into the thread, queues
// follow-ups and saves it all to the chat file. Messages are saved before they are sent,
// replies while they stream; a run cut off by a crash comes back with "continue".

import { batch, createSignal } from "solid-js";
import { t as tr } from "./i18n";
import { errText } from "./errtext";
import { CACHE_REBUILT, en, MUSE_INSTRUCTIONS, GOAL_LIMIT_NOTE, GOAL_MET_MANY, GOAL_MET_ONE, GOAL_TURN, NO_LEFT } from "./notes";
import { isWaiting, type AgentCommand, type AgentEvent, type Answer, type Approvals, type Attachment, type Decision, type Effort, type Envelope, type MapAsk, type MapEdit, type MapPick, type RoleSpec, type StartOptions, type StepDetail } from "../../sidecar/protocol.ts";
import { providerRef, resolveModel, windowOf, type AgentSettings, type ModelEntry, type ProviderConfig, type SubagentModel } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { widens } from "./powercfg";
import { NOTHING, carries, enqueue, editQueued, removeQueued, restoreQueued, takeNext, type Carried, type Queued } from "./queue";
import { createChatFile } from "./chatfile";
import { mentionedFiles, parseSlash, takesText } from "./slash";
import { imageApi, imageAttachment, rememberImage, shotRef, type PendingImage } from "./images";
import { addNote, cacheHitPct, cacheRebuilt, canResume, carryOver, emptyThread, persistHead, quietSends, reduce, restore, userSends, type ThreadState } from "./thread";

export interface ChatHooks {
  /** Before the first message of a session: creates its worktree and shows the steps. False stops the send. */
  beforeSend?(text: string, chat: Chat): Promise<boolean>;
  /** Extra start options: environment, memory, project approvals, role, skills, MCP, hooks. */
  startExtras?(): Promise<Partial<StartOptions>> | Partial<StartOptions>;
  /** Why this session takes no message right now (a multi-run waiting for a pick), or null. */
  blocked?(): string | null;
  /** Attachments every message gets (the Review role's diff). */
  attachments?(): Promise<Attachment[]>;
  /** The user picked "always in this project". */
  onRemember?(tool: "edit" | "command", command?: string): void;
  /** The environment finished its first-start steps. */
  onEnvReady?(): void;
  /** Something visible changed (state, changes, title): the session list refreshes. */
  onActivity?(e: AgentEvent | null): void;
  /** /fork and a message's fork button: a new session from this thread (up to `from`'s turn). */
  fork?(from?: string): void;
  /** /rewind, and edit or resend of the last message: undoes the last turn and its file changes. */
  rewind?(mode: "rewind" | "edit" | "resend"): void;
  /** What the map would send. Null without a map. */
  mapPick?(ask: Pick<MapAsk, "text" | "attached" | "edit">): Promise<MapPick | null>;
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
  ui: {
    openModelPicker(): void;
    openApprovals(): void;
    openHelp(): void;
    openProviders(): void;
    focusComposer?(): void;
    startReview?(): void;
    /** App-level slash commands (/export, /usage, /status, /browse…); true when it ran one. */
    slash?(name: string, arg: string, sid: string): Promise<boolean> | boolean;
  };
  hooks?: ChatHooks;
  now?: () => number;
}

/** The chat file key for a session (the Rust core hashes it into a file name). */
export const chatKey = (sid: string) => `session:${sid}`;

/** A session goal (+ › Set a goal): the agent keeps going until it is met or the turn limit is hit. */
export interface Goal {
  text: string;
  limit: number;
  /** Turns run toward it so far. */
  turns: number;
  state: "active" | "met" | "limit" | "stopped";
  /** What the agent said is left, when it stopped at the limit. */
  left?: string;
}

export const GOAL_LIMIT = 10;

/** What every message says while a goal is active. */
export const goalSuffix = (g: Goal) =>
  `\n\n---\nSession goal (turn ${g.turns + 1} of ${g.limit}): ${g.text}\nWork toward it. End your reply with one line: "GOAL: met" when the goal is fully met, or "GOAL: not met: <what is left, in one sentence>".`;

/** The goal line of a reply: met, not met with what is left, or none. */
export function goalVerdict(text: string): { met: boolean; left: string } | null {
  const m = /GOAL:\s*(met|not met)\b:?\s*(.*)$/im.exec(text);
  if (!m) return null;
  return { met: m[1].toLowerCase() === "met", left: m[2].trim() };
}

function restoreGoal(v: unknown): Goal | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.text !== "string" || !r.text.trim()) return null;
  const st = ["active", "met", "limit", "stopped"].includes(r.state as string) ? (r.state as Goal["state"]) : "stopped";
  return { text: r.text, limit: Math.max(1, Math.min(100, Number(r.limit) || GOAL_LIMIT)), turns: Math.max(0, Number(r.turns) || 0), state: st, ...(typeof r.left === "string" ? { left: r.left } : {}) };
}

const NO_EDIT: MapEdit = { without: [], with: [] };

/** The user changed the map's files for this message. */
const edited = (e: MapEdit) => !!e.off || e.without.length > 0 || e.with.length > 0;

/** Words for the map: the text, and the goal when there is one. */
function aboutWords(t: string, g: Goal | null): string | undefined {
  return g && (g.state === "active" || g.state === "stopped") ? `${t}\n${g.text}` : undefined;
}

/** Steer messages the agent never read, as queued follow-ups: text ones join into one, one with images stands alone. */
function unreadAsQueue(left: Queued[]): Queued[] {
  const out: Queued[] = [];
  let text: Queued | null = null;
  for (const s of left) {
    if (s.carry) {
      out.push(s);
      text = null;
    } else if (text) text.text += "\n\n" + s.text;
    else out.push((text = { id: s.id, text: s.text }));
  }
  return out;
}

export function createChat(d: ChatDeps) {
  const now = d.now ?? (() => performance.now());
  const sid = d.sid;
  const [thread, setThreadRaw] = createSignal<ThreadState>(emptyThread());
  const [queue, setQueueRaw] = createSignal<Queued[]>([]);
  /** Messages typed while a run is going, sent to the running agent and not read by it yet (chips until then). */
  const [steers, setSteers] = createSignal<Queued[]>([]);
  const [draft, setDraftRaw] = createSignal("");
  const [files, setFiles] = createSignal<string[]>([]);
  const [attached, setAttached] = createSignal<string[]>([]);
  /** Chips that are not files: a picked element or a screenshot from the browser. */
  const [extras, setExtras] = createSignal<{ id: string; label: string; text: string; image?: string }[]>([]);
  /** Images attached from + or pasted: saved under the session, sent by reference. */
  const [images, setImages] = createSignal<PendingImage[]>([]);
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  const [goal, setGoalRaw] = createSignal<Goal | null>(null);
  /** After a stop, an error or a restart the queue waits: "send next", or a turn the user sends that ends normally, picks it up again. */
  const [paused, setPaused] = createSignal(false);
  /** Last answer of the map for the text in the box. */
  const [mapPick, setMapPick] = createSignal<MapPick | null>(null);
  /** The user's changes to those files. */
  const [mapEdit, setMapEditRaw] = createSignal<MapEdit>(NO_EDIT);
  /** Counts the questions to the map. Old answers are ignored. */
  let asking = 0;
  /** A message is on its way out but the thread does not show it running yet. */
  let sending = false;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let started = ""; // what the sidecar session was started with
  let stale = false; // it must start again with the next message, but still runs and takes settings
  let runRole: RoleSpec | null = null; // the role it was started with
  let roleWaits = false; // the role picked during this turn allows more, so messages wait for the next one
  /** The role the last turn ran in; "" before the first. */
  const [turnRole, setTurnRole] = createSignal("");
  let startedWith = ""; // its root and power part, kept when the model changes in place
  let sentWindow = 0; // the context window the engine was last given
  let cachePct: number | null = null; // the prompt-cache hit of the last model call that reported one
  let cacheNoteAt: number | null = null; // when the cache-rebuilt note last showed in this session
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  const file = createChatFile(d.api, chatKey(sid));
  let sizeWarned = false;
  let loaded = false;

  const current = () => resolveModel(d.agent());
  const setThread = (t: ThreadState) => setThreadRaw(t);
  const setQueue = (q: Queued[]) => {
    setQueueRaw(q);
    if (!q.length) setPaused(false);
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

  /** Writes go one at a time, in the order they were made: the newest snapshot is the one left on disk. */
  function save(): Promise<void> {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!loaded) return writing;
    // A steer message the agent has not read yet comes back as a queued follow-up after a restart.
    const head = { sid, ...persistHead(thread()), draft: draft(), queue: [...steers(), ...queue()], ...(goal() ? { goal: goal() } : {}), ...(turnRole() ? { turnRole: turnRole() } : {}) };
    const { items } = thread();
    writing = writing.then(() => file.save(head, items)).then(
      () => {
        sizeWarned = false;
      },
      (e) => {
        console.error("novacode: could not save the chat", e);
        // The Rust side refuses a chat over 32 MB; the file keeps its last good snapshot.
        if (!sizeWarned && String(e).includes("too large to save")) {
          sizeWarned = true;
          d.toast(tr("This chat is too large to save, so its newest messages are lost if NovaCode closes. Start a new session to keep saving."));
        }
      },
    );
    return writing;
  }

  /**
   * Loads the session's chat file (draft, queue, thread; an interrupted run is marked). Nothing is
   * saved until it reads; a read that fails is tried again by the next call.
   */
  let loading: Promise<boolean> | null = null;
  function load(): Promise<boolean> {
    loading ??= loadNow().then((ok) => {
      if (!ok) loading = null;
      return ok;
    });
    return loading;
  }
  async function loadNow(): Promise<boolean> {
    let raw: Record<string, unknown> | null = null;
    try {
      raw = await file.load();
    } catch (e) {
      if (!(e instanceof SyntaxError)) {
        console.error("novacode: could not read the chat file", e);
        return false;
      }
      console.error("novacode: the chat file does not parse; keeping it aside", e);
      try {
        await d.api.chatSetAside(chatKey(sid));
      } catch (e2) {
        console.error("novacode: could not keep the unreadable chat file aside", e2);
        return false;
      }
      d.toast(tr("This chat could not be read. Its old contents were kept aside and the chat starts empty."));
    }
    batch(() => {
      setThreadRaw(restore(raw));
      file.adopt(thread().items);
      setDraftRaw(typeof raw?.draft === "string" ? raw.draft : "");
      setTurnRole(typeof raw?.turnRole === "string" ? raw.turnRole : "");
      const q = Array.isArray(raw?.queue) ? raw.queue.map(restoreQueued).filter((q): q is Queued => q !== null) : [];
      setQueueRaw(q);
      setPaused(q.length > 0);
      // A goal never picks itself up after a restart: it waits for the user.
      const g = restoreGoal(raw?.goal);
      setGoalRaw(g && g.state === "active" && (restore(raw).interrupted || restore(raw).running) ? { ...g, state: "stopped" } : g);
    });
    loaded = true;
    if (thread().interrupted) await save(); // records the interruption so a second restart says it once
    return true;
  }

  let listing = 0;
  async function refreshFiles() {
    const me = ++listing;
    const found = await d.api.listFiles().catch(() => []);
    if (me === listing) setFiles(found);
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
    // A status with no run going would stay on screen: nothing after it clears it.
    if (e.t === "status" && !thread().running) return;
    if (e.t === "status" && holdStatus(e)) return;
    if (e.t !== "status" && e.t !== "text" && e.t !== "usage") flushHeld(e.t === "done");
    const sent = e.t === "steered" ? steers().find((x) => x.id === e.id) : undefined;
    let rebuilt = false;
    if (e.t === "usage" && e.usage.context) {
      const at = Date.now();
      rebuilt = cacheRebuilt(cachePct, e.usage, cacheNoteAt, at);
      if (rebuilt) cacheNoteAt = at;
      cachePct = cacheHitPct(e.usage) ?? cachePct;
    }
    setThread(reduce(thread(), e, now(), sent?.carry?.images.map((im) => ({ file: im.file, name: im.name })) ?? []));
    if (rebuilt) setThread(addNote(thread(), CACHE_REBUILT));
    if (e.t === "steered") setSteers(steers().filter((s) => s.id !== e.id));
    if (e.t === "unsteered") {
      const s = steers().find((x) => x.id === e.id);
      if (s) {
        setSteers(steers().filter((x) => x.id !== e.id));
        setQueue([s, ...queue()]);
      }
    }
    if (e.t === "step_end" && (e.detail?.kind === "diff" || e.detail?.kind === "run")) void refreshFiles();
    // Partial replies are saved while they stream; everything else soon after.
    if (e.t === "text") scheduleSave(1200);
    else if (e.t !== "usage" && e.t !== "status") scheduleSave();
    if (e.t !== "text" && e.t !== "usage") d.hooks?.onActivity?.(e);
    if (e.t === "done") {
      // Steer messages the agent never read: after a finished run they start the next turn
      // (as one message, in the order typed); after a stop or an error they wait as queued follow-ups.
      const left = steers();
      if (left.length) {
        setSteers([]);
        // Enter sends now, so steer messages typed during a run go out even when the queue is held.
        if (e.reason === "end") setPaused(false);
        setQueue(e.reason === "end" ? [...unreadAsQueue(left), ...queue()] : [...left, ...queue()]);
      }
      void save();
      const g = goal();
      // A stop or an error pauses the goal and the queue; the user picks them up.
      if (e.reason !== "end") {
        if (queue().length) setPaused(true);
        if (g?.state === "active") setGoal({ ...g, state: "stopped" });
        return;
      }
      if (queue().length) {
        if (!paused()) drainSoon();
        return;
      }
      if (g?.state === "active") goalStep(g);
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
    const why = d.hooks?.blocked?.();
    if (why) {
      d.toast(why);
      return false;
    }
    if (!d.root()) {
      d.toast(tr("Open a folder first"));
      return false;
    }
    if (!current()) {
      d.toast(tr("Connect a model provider first"));
      d.ui.openProviders();
      return false;
    }
    return true;
  }

  /** `sendingId`: the thread item going out in this turn; it and anything after it stay out of the carry. */
  async function ensureStarted(sendingId?: string): Promise<boolean> {
    const cur = current();
    const root = d.root();
    if (!cur || !root) return false;
    const extras = (await d.hooks?.startExtras?.()) ?? {};
    // Changed roles, skills, servers, hooks or settings restart the engine.
    const power = JSON.stringify([extras.role ?? null, extras.skills ?? [], extras.mcp ?? [], extras.hooks ?? [], !!extras.browser, extras.instructions ?? null, extras.commands ?? null, !!extras.outside, !!extras.map]);
    const rest = `|${root}|${power}`;
    const key = `${startKey(cur.provider, cur.model)}${rest}`;
    if (started === key && !stale) {
      // A window detected again on "refresh models" reaches the running engine (the ring and auto-compact use it).
      const w = windowOf(cur.provider, cur.model);
      if (w !== sentWindow) {
        sentWindow = w;
        void d.api.send({ sid, c: "set", window: w }).catch(() => {});
      }
      return true;
    }
    const a = d.agent();
    // The new engine resumes its own state when it has some; otherwise it
    // gets the thread so far as text, so a provider switch keeps the context.
    const resumable = canResume(thread().resume, cur.provider.kind);
    // Everything before the message being sent now (that one goes in the turn itself; setup
    // steps for this send come after it).
    const items = thread().items;
    const at = sendingId ? items.findIndex((i) => i.id === sendingId) : -1;
    const prior = resumable ? "" : carryOver(at >= 0 ? items.slice(0, at) : items);
    const cmd: Envelope<AgentCommand> = {
      sid,
      c: "start",
      provider: providerRef(cur.provider),
      model: cur.model.id,
      window: (sentWindow = windowOf(cur.provider, cur.model)),
      effort: a.effort,
      approvals: a.approvals,
      root,
      compactAt: a.compactAt,
      spendCap: a.spendCap,
      subagentModel: a.subagentModel,
      resume: resumable ? thread().resume : undefined,
      carry: prior || undefined,
      ...extras,
    };
    await d.api.send(cmd);
    started = key;
    stale = false;
    startedWith = rest;
    runRole = extras.role ?? null;
    showInstructions(extras.instructions, cur.provider.kind);
    return true;
  }

  /** A quiet step naming the instructions a new engine got; once per set, not on every restart. */
  let shownInstructions = "";
  let localSeq = 0;
  let museNoted = false;
  function showInstructions(i: StartOptions["instructions"], kind: string) {
    const names = [...(i?.files ?? []).map((f) => f.name), ...(i?.global.trim() ? ["global instructions"] : [])];
    const k = JSON.stringify(i ?? null);
    if (!names.length || k === shownInstructions) return;
    shownInstructions = k;
    const id = `in-${Date.now().toString(36)}-${(localSeq++).toString(36)}`;
    const text = [...(i?.global.trim() ? [`Global instructions:\n${i.global.trim()}`] : []), ...(i?.files ?? []).map((f) => `${f.name}:\n${f.text.trim()}`)].join("\n\n");
    // Stored in English, shown in the UI language (lib/stepmeta.ts).
    inject({ t: "step", id, kind: "setup", target: `loaded instructions: ${names.join(", ")}` });
    inject({ t: "step_end", id, ok: true, meta: "", detail: { kind: "text", text: text.length > 20_000 ? text.slice(0, 20_000) + "\n…" : text } });
    if (kind === "muse" && !museNoted) {
      museNoted = true;
      // Stored in English, shown in the UI language (lib/notes.ts threadNote).
      setThread(addNote(thread(), MUSE_INSTRUCTIONS));
    }
  }

  /** What the composer holds besides its text. */
  const inBox = (): Carried => ({ files: attached(), extras: extras().map((x) => ({ label: x.label, text: x.text, ...(x.image ? { image: x.image } : {}) })), images: images().map((im) => ({ file: im.file, mime: im.mime, name: im.name })), ...(edited(mapEdit()) ? { map: mapEdit() } : {}) });

  /** Clears the map's answer. Late answers are ignored. */
  function leaveMap() {
    asking++;
    batch(() => {
      setMapEditRaw(NO_EDIT);
      setMapPick(null);
    });
  }

  /** Clears the message box. Image files stay for queued messages. */
  function takeBox(): Carried {
    const c = inBox();
    batch(() => {
      setAttached([]);
      setExtras([]);
      setImages([]);
    });
    leaveMap();
    return c;
  }

  /** Attached files, then files named with @. */
  const filesFor = (text: string, attachedFiles: readonly string[]): string[] => [...new Set([...attachedFiles, ...mentionedFiles(text, new Set(files()))])];

  async function attachmentsFor(text: string, carry: Carried): Promise<Attachment[]> {
    const paths = filesFor(text, carry.files);
    const out: Attachment[] = [];
    for (const p of paths) {
      const t = await d.fileText(p);
      if (t !== null) out.push({ path: p, text: t.length > 200_000 ? t.slice(0, 200_000) + "\n…(cut at 200 kB)" : t });
    }
    for (const x of carry.extras) {
      out.push({ path: x.label, text: x.text });
      // A screenshot chip goes as a picture too, not only as its file name.
      if (x.image) out.push(imageAttachment(shotRef(x.image)));
    }
    for (const im of carry.images) out.push(imageAttachment(im));
    if (d.hooks?.attachments) out.push(...(await d.hooks.attachments().catch(() => [])));
    return out;
  }

  /** Feeds a local event into the thread (environment steps the UI runs itself). */
  function inject(e: AgentEvent) {
    setThread(reduce(thread(), e, now()));
    d.hooks?.onActivity?.(e);
  }

  /** Sends, queues or runs a slash command. `box`: typed in the message box, where it goes back to when it cannot start. `carry`: files of a queued message. `about`: words for the map. */
  async function send(text: string, opts: { quiet?: string; later?: boolean; behind?: boolean; box?: boolean; carry?: Carried; about?: string } = {}): Promise<boolean> {
    const t = text.trim();
    if (!t) return false;
    // Never race the chat file: a send before it loaded would be overwritten.
    if (!(await load())) {
      d.toast(tr("Could not read the saved history of this chat; the message was not sent"));
      return false;
    }
    const slash = parseSlash(t);
    if (slash?.arg && !takesText(slash.name)) {
      d.toast(tr("{name} takes no text after it, so nothing ran. Your text is still in the box.", { name: slash.name }));
      return false;
    }
    if (slash) return runSlash(slash.name, slash.arg);
    if (thread().running || sending) {
      // Images steer the running agent on the Claude engine; files, and images on the other engines, wait for the next turn.
      // So does a message typed while the turn is still starting: there is no running agent to steer yet.
      const box = opts.carry ?? inBox();
      const later = opts.later || roleWaits;
      const steerImages = !later && !sending && current()?.provider.kind === "anthropic" && box.images.length > 0 && !box.files.length && !box.extras.length;
      if (!steerImages && (later || carries(box) || sending)) {
        const q = enqueue(queue(), t, opts.carry ?? takeBox());
        // On a held queue only Alt+Enter waits behind it; anything else goes first and picks the queue up.
        if (paused() && !opts.behind) {
          setPaused(false);
          setQueue([q[q.length - 1], ...q.slice(0, -1)]);
        } else setQueue(q);
        d.toast(later || !carries(box) ? tr("Queued. NovaCode reads it after the current run") : tr("Queued. Images and files do not steer, so it sends after this turn"));
        return true;
      }
      // Steer: the agent reads it after this step. No map goes along.
      const c = steerImages ? (opts.carry ?? takeBox()) : undefined;
      if (!c && !opts.carry) leaveMap();
      const s: Queued = { id: `steer-${sid}-${Date.now().toString(36)}-${steers().length}`, text: t, ...(c ? { carry: c } : {}) };
      setSteers([...steers(), s]);
      scheduleSave(300);
      try {
        await d.api.send({ sid, c: "steer", id: s.id, text: t, ...(c ? { images: c.images } : {}) });
      } catch {
        // Could not reach the engine: the message waits for the end of the run instead.
        setSteers(steers().filter((x) => x.id !== s.id));
        setQueue(enqueue(queue(), t, c));
      }
      return true;
    }
    // Queued messages go first: one waiting to go out next takes this one behind it, and so does
    // a held queue for the composer's Alt+Enter. Anything else on a held queue sends now and
    // leaves the queue to follow.
    if (queue().length && (opts.behind || !paused())) {
      setQueue(enqueue(queue(), t, opts.carry ?? takeBox()));
      d.toast(paused() ? tr("Queued behind the paused messages. Send next picks the queue up") : tr("Queued. NovaCode reads it after the current run"));
      if (!paused()) drainSoon();
      return true;
    }
    const held = paused();
    setPaused(false);
    const r = await deliver(t, opts);
    if (r === "refused" && held) setPaused(true);
    return r === "sent";
  }

  /**
   * Puts a message in the thread and starts its turn. "refused": it never went in (no folder or
   * model). "changed": its queue chip was edited or removed while it was being prepared.
   */
  async function deliver(t: string, opts: { quiet?: string; box?: boolean; carry?: Carried; queued?: Queued; about?: string }): Promise<"sent" | "refused" | "failed" | "changed"> {
    if (!canSend()) return "refused";
    sending = true;
    let added: string | undefined;
    const box = { files: attached(), extras: extras(), images: images() };
    const fail = (): "failed" => {
      // A message whose turn could not start goes back where it came from, out of the thread: to the queue or the box.
      if (added && (opts.queued || opts.box)) {
        setThread({ ...thread(), items: thread().items.filter((i) => i.id !== added) });
        if (opts.queued) setQueue([opts.queued, ...queue()]);
        else {
          setAttached([...new Set([...box.files, ...attached()])]);
          setExtras([...box.extras, ...extras()]);
          setImages([...box.images, ...images()]);
        }
      }
      return failed();
    };
    try {
      const carry = opts.carry ?? inBox();
      const atts = await attachmentsFor(t, carry);
      // The composer's thumbnails are already loaded; the thread reuses them.
      if (!opts.carry) for (const im of images()) rememberImage(im.file, im.url);
      const q = opts.queued;
      if (q && queue().find((x) => x.id === q.id)?.text !== q.text) return "changed";
      batch(() => {
        setThread({ ...(opts.quiet ? quietSends(thread(), opts.quiet, now()) : userSends(thread(), t, atts.filter((a) => !a.image).map((a) => a.path), now(), carry.images.map((im) => ({ file: im.file, name: im.name })))), interrupted: false });
        added = thread().items.at(-1)?.id;
        // Off the queue in the same save that puts it in the thread: a crash never loses it.
        if (opts.queued) setQueue(removeQueued(queue(), opts.queued.id));
        if (!opts.carry) takeBox();
      });
      // Write-ahead: the message is on disk before it goes anywhere.
      await save();
      d.hooks?.onActivity?.(null);
      // A message to a paused goal picks it up again.
      const g = goal();
      if (g?.state === "stopped") setGoal({ ...g, state: "active" });
      // Every send checks the folder: a worktree that failed (or was cut short
      // by a crash) is made now, never silently replaced by the project folder.
      if (d.hooks?.beforeSend && !(await d.hooks.beforeSend(t, api))) return fail();
      if (!(await ensureStarted(added))) return fail();
      roleWaits = false;
      setTurnRole(runRole?.id ?? "");
      const gl = goal();
      const toward = gl?.state === "active" ? gl : null;
      const about = opts.about ?? (opts.quiet ? "" : aboutWords(t, goal()));
      await d.api.send({ sid, c: "send", text: toward ? t + goalSuffix(toward) : t, attachments: atts, ...(about === undefined ? {} : { about }), ...(carry.map ? { map: carry.map } : {}) });
      return "sent";
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      started = "";
      inject({ t: "error", kind: "internal", message: msg });
      return fail();
    } finally {
      sending = false;
    }
  }

  /** The turn could not start: it ends as an error, and the queue waits as after any error. */
  function failed(): "failed" {
    inject({ t: "done", reason: "error" });
    if (queue().length) setPaused(true);
    return "failed";
  }

  function drainSoon() {
    clearTimeout(drainTimer);
    drainTimer = setTimeout(() => void drain(), 350);
  }

  /** Sends the next queued message once nothing runs: one at a time, in the order typed. */
  async function drain() {
    if (!(await load())) return;
    if (thread().running || sending || paused()) return;
    const [nx] = takeNext(queue());
    if (!nx) return;
    // It goes out with what it was queued with, never with what is in the box now.
    const r = await deliver(nx.text, { carry: nx.carry ?? NOTHING, queued: nx });
    if (r === "refused") setPaused(true);
    // Edited or removed while it was being prepared: the queue as it is now goes out instead.
    if (r === "changed") drainSoon();
  }

  /** "Send next" on a held queue: sends its first message now; the rest follow as turns end. */
  function sendQueued() {
    setPaused(false);
    if (!thread().running) void drain();
  }

  /** Sets the queue; when `id` left it, its images are deleted, as when they come off the composer. */
  function dropQueued(id: string, next: Queued[]) {
    const gone = next.some((q) => q.id === id) ? undefined : queue().find((q) => q.id === id);
    setQueue(next);
    for (const im of gone?.carry?.images ?? []) void imageApi.delete(im.file).catch(() => {});
  }

  /** After a restart: picks an interrupted run up again. */
  async function continueRun() {
    setThread({ ...thread(), interrupted: false });
    return send("Continue where you left off. NovaCode closed during the last run; check what was already done before repeating anything.", { about: "" });
  }

  async function interrupt() {
    if (!thread().running) return;
    await d.api.send({ sid, c: "interrupt" }).catch(() => {});
  }

  async function compact() {
    if (thread().running) {
      d.toast(tr("Wait for the run to finish, or stop it first"));
      return;
    }
    if (!thread().items.length) {
      d.toast(tr("Nothing to compact yet"));
      return;
    }
    try {
      if (!canSend() || !(await ensureStarted())) return;
      setThread({ ...thread(), running: true, status: { kind: "think", target: tr("compacting the conversation"), since: now() } });
      await d.api.send({ sid, c: "compact" });
    } catch (e) {
      d.toast(errText(e));
      setThread({ ...thread(), running: false, status: null });
    }
  }

  /** Stops the run and waits for its last event, at most five seconds. */
  async function ended() {
    await interrupt();
    for (let i = 0; i < 100 && thread().running; i++) await new Promise((r) => setTimeout(r, 50));
  }

  /** Empties the thread; the session (and its worktree) stays. */
  async function clear() {
    if (thread().running) await ended();
    if (started) await d.api.send({ sid, c: "clear" }).catch(() => {});
    started = "";
    cachePct = null;
    setThread(emptyThread());
    setQueueRaw([]);
    setSteers([]);
    setPaused(false);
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
  function setSpendCap(v: number) {
    if (started) void d.api.send({ sid, c: "set", spendCap: v }).catch(() => {});
  }
  function setSubagentModel(v: SubagentModel | null) {
    if (started) void d.api.send({ sid, c: "set", subagentModel: v }).catch(() => {});
  }
  function pickModel(provider: string, id: string) {
    const a = d.agent();
    d.setAgent({ ...a, model: { provider, id } });
    const cur = current();
    if (!started || !cur) return;
    // Same provider: switch in place; another provider needs a new start.
    if (started.startsWith(`${cur.provider.id}|`)) {
      void d.api.send({ sid, c: "set", model: cur.model.id, window: (sentWindow = windowOf(cur.provider, cur.model)) }).catch(() => {});
      started = `${startKey(cur.provider, cur.model)}${startedWith}`;
    } else stale = true;
  }

  async function remember(text: string) {
    if (!text.trim()) {
      d.toast(tr("Say what to remember: /remember we deploy on Fridays"));
      return;
    }
    if (!canSend()) return;
    try {
      await ensureStarted();
      await d.api.send({ sid, c: "remember", text });
    } catch (e) {
      d.toast(errText(e));
    }
  }

  async function runSlash(name: string, arg: string): Promise<boolean> {
    switch (name) {
      case "/compact":
        await compact();
        return true;
      case "/clear":
        await clear();
        d.toast(tr("Cleared this session's conversation"));
        return true;
      case "/model":
        d.ui.openModelPicker();
        return true;
      case "/effort": {
        const v = arg.toLowerCase() as Effort;
        if (["low", "medium", "high", "xhigh", "max"].includes(v)) {
          setEffort(v);
          d.toast(tr("Effort: {v}", { v: tr(v) }));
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
        else d.toast(tr("Nothing is running"));
        return true;
      case "/help":
        d.ui.openHelp();
        return true;
      case "/goal": {
        if (!arg.trim()) {
          d.toast(tr("Say the goal: /goal all tests pass"));
          return true;
        }
        startGoal(arg);
        d.toast(tr("Goal set. It starts with your next message"));
        return true;
      }
      case "/review":
        if (d.ui.startReview) d.ui.startReview();
        else d.toast(tr("Open the Changes view to review"));
        return true;
      case "/fork":
        if (d.hooks?.fork) d.hooks.fork();
        else d.toast(tr("Open a session to fork it"));
        return true;
      case "/rewind":
        if (d.hooks?.rewind) d.hooks.rewind("rewind");
        else d.toast(tr("Open a session to rewind it"));
        return true;
      default:
        if (d.ui.slash && (await d.ui.slash(name, arg, sid))) return true;
        d.toast(tr("{name} is not a command", { name }));
        return true;
    }
  }

  /**
   * Rewind: the thread goes back to just before item `id`. The engine starts
   * again from the shorter thread with the next message (no resume state, so
   * the undone turn is gone from its history too).
   */
  async function truncate(id: string) {
    const i = thread().items.findIndex((x) => x.id === id);
    if (i < 0 || thread().running) return;
    if (started) await d.api.send({ sid, c: "clear" }).catch(() => {});
    started = "";
    cachePct = null;
    setThread({ ...thread(), items: thread().items.slice(0, i), resume: undefined, usage: null, interrupted: false });
    await save();
  }

  function approve(id: string, decision: Decision) {
    if (decision === "always") d.toast(tr("Allowed for the rest of this session"));
    if (decision === "project") d.toast(tr("Allowed in this project from now on"));
    void d.api.send({ sid, c: "approve", id, decision }).catch((e) => d.toast(errText(e)));
  }
  function answer(id: string, a: Answer | null) {
    void d.api.send({ sid, c: "answer", id, answer: a }).catch((e) => d.toast(errText(e)));
  }
  /** The failed connect step's button: its server connects again, and the button goes. */
  function reconnect(stepId: string, server: string) {
    setThread({ ...thread(), items: thread().items.map((x) => (x.k === "step" && x.id === stepId ? { ...x, reconnect: undefined } : x)) });
    void d.api.send({ sid, c: "mcp_reconnect", server }).catch((e) => d.toast(errText(e)));
  }

  function setGoal(g: Goal | null) {
    setGoalRaw(g);
    scheduleSave(200);
  }

  /** After a finished turn: met, out of turns, or one more turn toward the goal. */
  function goalStep(g: Goal) {
    const lastText = [...thread().items].reverse().find((i) => i.k === "text") as { text: string } | undefined;
    const v = goalVerdict(lastText?.text ?? "");
    const turns = g.turns + 1;
    if (v?.met) {
      setGoal({ ...g, turns, state: "met" });
      // Notes are stored in English and shown translated (lib/notes.ts).
      setThread(addNote(thread(), en(turns === 1 ? GOAL_MET_ONE : GOAL_MET_MANY, { n: turns, goal: g.text })));
      return;
    }
    if (turns >= g.limit) {
      const left = v?.left || NO_LEFT;
      setGoal({ ...g, turns, state: "limit", left });
      setThread(addNote(thread(), en(GOAL_LIMIT_NOTE, { limit: g.limit, left })));
      void save();
      return;
    }
    setGoal({ ...g, turns });
    setTimeout(() => {
      if (goal()?.state === "active" && !thread().running && !sending && !queue().length) void send(`Continue toward the goal (turn ${turns + 1} of ${g.limit}).${v?.left ? ` Left last time: ${v.left}` : ""}`, { quiet: en(GOAL_TURN, { turn: turns + 1, limit: g.limit }) });
    }, 400);
  }

  /** + › Set a goal. Starts with the next message (or right away when `now` and the thread is idle). */
  function startGoal(text: string, limit = d.agent().goalLimit ?? GOAL_LIMIT) {
    const t = text.trim();
    if (!t) return;
    setGoal({ text: t, limit: Math.max(1, Math.min(100, Math.round(limit) || GOAL_LIMIT)), turns: 0, state: "active" });
  }

  /** A kept run's thread becomes this session's (multi-run keep). */
  function adopt(t: ThreadState) {
    setThread({ ...t, running: false, status: null, interrupted: false });
    started = "";
    cachePct = null;
    void save();
  }

  /** The engine must start again (provider key changed, environment edited): with the next message, so a running turn goes on. */
  function restart() {
    stale = true;
    cachePct = null;
  }

  /**
   * The session's role changed. What it takes away applies at once, to a running turn too; what it
   * adds comes with the next turn, and messages typed until then wait for it. True when it waits.
   * `stricter`: the approvals mode the role brings, when it asks more than the one before.
   */
  function setRole(role: RoleSpec, stricter?: Approvals): boolean {
    restart();
    if (started) void d.api.send({ sid, c: "set", role, ...(stricter ? { approvals: stricter } : {}) }).catch(() => {});
    roleWaits = thread().running && widens(runRole, role);
    return roleWaits;
  }

  /** Files the map sends now, with the user's changes. */
  const mapFiles = (): string[] => {
    const p = mapPick();
    const e = mapEdit();
    if (!p || e.off) return [];
    const picked = p.files.filter((f) => !e.without.includes(f));
    return [...picked, ...e.with.filter((f) => !picked.includes(f))];
  };

  /** Adds or removes a file for this message. */
  function toggleMapFile(path: string) {
    const e = mapEdit();
    const goes = mapFiles().includes(path);
    const rest = { without: e.without.filter((x) => x !== path), with: e.with.filter((x) => x !== path) };
    setMapEditRaw({ ...e, ...rest, ...(goes ? { without: [...rest.without, path] } : { with: [...rest.with, path] }) });
  }

  /** Turns the map off or on for the next message. */
  function setMapOff(off: boolean) {
    const e = mapEdit();
    setMapEditRaw(off ? { ...e, off: true } : { without: e.without, with: e.with });
  }

  /** Asks the map about the text in the box. */
  async function askMap(): Promise<void> {
    const seq = ++asking;
    const t = draft().trim();
    const cur = current();
    if (!t || parseSlash(t) || thread().running || sending || !cur || cur.provider.kind === "scripted" || !d.hooks?.mapPick) {
      setMapPick(null);
      return;
    }
    try {
      const got = await d.hooks.mapPick({ text: aboutWords(t, goal()) ?? t, attached: filesFor(t, attached()), edit: mapEdit() });
      if (seq === asking) setMapPick(got);
    } catch {
      if (seq === asking) setMapPick(null);
    }
  }

  const api = {
    sid,
    /** The folder the session works in (its worktree, or the project). */
    root: d.root,
    /** Starts receiving sidecar events (single-chat use; the session store routes events itself). */
    listen: () => d.api.attach(onEvent),
    load,
    thread,
    queue,
    queuePaused: paused,
    sendQueued,
    draft,
    setDraft: (t: string) => {
      setDraftRaw(t);
      scheduleSave(400);
    },
    mapPick,
    mapEdit,
    mapFiles,
    toggleMapFile,
    setMapOff,
    clearMap: leaveMap,
    askMap,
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
    reconnect,
    remember,
    restart,
    setRole,
    turnRole,
    setEffort,
    setApprovals,
    setCompactAt,
    setSpendCap,
    setSubagentModel,
    pickModel,
    attach: (p: string) => {
      if (!attached().includes(p)) setAttached([...attached(), p]);
    },
    detach: (p: string) => setAttached(attached().filter((x) => x !== p)),
    extras,
    goal,
    startGoal,
    clearGoal: () => setGoal(null),
    stopGoal: () => {
      const g = goal();
      if (g?.state === "active") setGoal({ ...g, state: "stopped" });
    },
    adopt,
    truncate,
    /** Fork from this thread (up to the end of `from`'s turn) into a new session. */
    fork: (from?: string) => (d.hooks?.fork ? d.hooks.fork(from) : d.toast(tr("Open a session to fork it"))),
    /** Undo the last turn: "edit" puts its message back in the box, "resend" sends it again. */
    rewind: (mode: "rewind" | "edit" | "resend" = "rewind") => (d.hooks?.rewind ? d.hooks.rewind(mode) : d.toast(tr("Open a session to rewind it"))),
    addExtra: (x: { id: string; label: string; text: string; image?: string }) => setExtras([...extras().filter((y) => y.id !== x.id), x]),
    removeExtra: (id: string) => setExtras(extras().filter((x) => x.id !== id)),
    images,
    addImage: (im: PendingImage) => setImages([...images().filter((x) => x.file !== im.file), im]),
    /** Takes an image off before sending; its copy under the session is deleted. */
    removeImage: (file: string) => {
      setImages(images().filter((x) => x.file !== file));
      void imageApi.delete(file).catch(() => {});
    },
    steers,
    /** Takes back a steer message the agent has not read yet. */
    cancelSteer: (id: string) => {
      setSteers(steers().filter((s) => s.id !== id));
      scheduleSave(300);
      void d.api.send({ sid, c: "unsteer", id }).catch(() => {});
    },
    editQueued: (id: string, text: string) => dropQueued(id, editQueued(queue(), id, text)),
    removeQueued: (id: string) => dropQueued(id, removeQueued(queue(), id)),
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
    /** A file NovaCode drafted (/init): a diff card until the user approves or discards it. */
    propose(p: { path: string; text: string; detail: StepDetail }): string {
      const id = `pr-${Date.now().toString(36)}-${(localSeq++).toString(36)}`;
      setThread({ ...thread(), items: [...thread().items, { k: "propose", id, path: p.path, text: p.text, detail: p.detail, state: "open" }] });
      scheduleSave(200);
      return id;
    },
    settleProposal(id: string, state: "written" | "discarded" | "open", error?: string) {
      setThread({ ...thread(), items: thread().items.map((i) => (i.id === id && i.k === "propose" ? { ...i, state, ...(error ? { error } : { error: undefined }) } : i)) });
      scheduleSave(200);
    },
    save,
  };
  return api;
}

export type Chat = ReturnType<typeof createChat>;

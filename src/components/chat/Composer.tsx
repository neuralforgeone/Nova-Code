// The composer: message box with / and @ menus, the + menu, Agent · approvals,
// the context ring, the model and effort picker, stop and send. Attachments
// and queued follow-ups show as chips above it.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { createResource as createThumb } from "solid-js";
import { APPROVALS, EFFORTS, type Approvals } from "../../../sidecar/protocol.ts";
import { windowOf } from "../../lib/agentcfg";
import { chipText } from "../../lib/queue";
import { fuzzyFiles, mentionAt, slashMatches, slashQuery } from "../../lib/slash";
import { contextPct } from "../../lib/thread";
import { toast } from "../../lib/toast";
import type { AppState } from "../../state";
import type { Chat } from "../../lib/chat";
import { Icon } from "../Icon";
import { fmtTokens } from "./StatusLine";

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const APPROVAL_DESC: Record<Approvals, string> = {
  ask: "approve every edit and command",
  "auto edits": "edits apply, commands ask",
  "full auto": "nothing asks",
};
const EFFORT_TIP: Record<string, string> = {
  low: "fastest, least thinking",
  medium: "balanced",
  high: "deeper thinking, the NovaCode default",
  xhigh: "extra high: best for hard coding tasks",
  max: "deepest thinking, slowest",
};
const fmtWindow = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);

/** Places a fixed popover above its anchor, kept inside the window. */
function placeAbove(pop: HTMLElement, anchor: HTMLElement, alignRight = false) {
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth || 280;
  const left = alignRight ? r.right - w : r.left;
  pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, left))}px`;
  pop.style.bottom = `${innerHeight - r.top + 6}px`;
}

interface MenuItem {
  key: string;
  label: string;
  desc: string;
  later?: string;
}

export function Composer(props: { app: AppState; chat: Chat }): JSX.Element {
  const app = props.app;
  const chat = props.chat;
  const menu = app.chatMenu;
  const setMenu = app.setChatMenu;
  // The draft is saved with the session, so it survives a restart.
  const [text, setTextRaw] = createSignal(chat.draft());
  const setText = (t: string) => {
    setTextRaw(t);
    chat.setDraft(t);
  };
  const [caret, setCaret] = createSignal(0);
  const [sel, setSel] = createSignal(0);
  const [err, setErr] = createSignal("");
  const [mq, setMq] = createSignal("");
  const [editing, setEditing] = createSignal<string | null>(null);
  let ta!: HTMLTextAreaElement;
  let form!: HTMLFormElement;
  const anchors: Record<string, HTMLElement> = {};
  const pops: Record<string, HTMLElement> = {};

  // The session's own settings: its role's defaults and anything pinned to it.
  const agent = () => app.sessions.effectiveAgent(chat.sid);
  const meta = () => app.sessions.meta(chat.sid);
  const role = () => (meta() ? app.sessions.roleOf(meta()!) : null);
  /** + › Run on several models: the picked models (2–5), until the next message. */
  const [runModels, setRunModels] = createSignal<{ provider: string; id: string }[]>([]);
  const [goalText, setGoalText] = createSignal("");
  const [goalLimit, setGoalLimit] = createSignal("10");
  const allModels = () => app.settings().agent.providers.flatMap((p) => p.models.filter((m) => m.on).map((m) => ({ ref: { provider: p.id, id: m.id }, label: m.name, provider: p.name })));
  const runLabel = () => runModels().map((r) => app.modelName(r)).join(", ");
  const cur = () => chat.current();
  const running = () => chat.thread().running;
  const pct = () => contextPct(chat.thread().usage);

  // ── / and @ suggestions ───────────────────────────────
  const suggestions = createMemo((): MenuItem[] => {
    const t = text();
    const sq = slashQuery(t);
    if (sq !== null) return slashMatches(sq).map((c) => ({ key: c.name, label: c.name, desc: c.desc, later: c.later }));
    const m = mentionAt(t, caret());
    if (m) return fuzzyFiles(m.query, chat.files(), 8).map((f) => ({ key: "@" + f, label: "@" + f.split("/").pop(), desc: f }));
    return [];
  });
  const [dismissed, setDismissed] = createSignal("");
  const showSug = () => suggestions().length > 0 && dismissed() !== text();

  function apply(i: number) {
    const it = suggestions()[i];
    if (!it) return;
    if (it.key.startsWith("@")) {
      const m = mentionAt(text(), caret());
      if (!m) return;
      const before = text().slice(0, m.start);
      const after = text().slice(caret());
      const ins = `@${it.desc} `;
      setText(before + ins + after);
      ta.value = text();
      const pos = before.length + ins.length;
      ta.setSelectionRange(pos, pos);
      setCaret(pos);
      ta.focus();
      return;
    }
    // A slash command runs as soon as it is picked; /effort waits for its argument.
    if (it.key === "/effort") {
      setText("/effort ");
      ta.value = "/effort ";
      setDismissed("/effort ");
      ta.focus();
      return;
    }
    setText("");
    ta.value = "";
    autosize();
    void chat.send(it.key);
  }

  function autosize() {
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
  }

  async function submit() {
    const t = text().trim();
    if (!t) {
      setErr("Type a message first.");
      ta.focus();
      return;
    }
    if (!cur() && !t.startsWith("/")) {
      setErr("connect");
      return;
    }
    setErr("");
    setText("");
    ta.value = "";
    autosize();
    // Several models picked: the message starts one run per model instead.
    const many = runModels();
    const ok = many.length >= 2 && !t.startsWith("/") ? await app.multi.start(chat.sid, t, many).then((r) => (r && setRunModels([]), r)) : await chat.send(t);
    if (!ok && !t.startsWith("/")) {
      // Keep what was typed when it could not go out.
      setText(t);
      ta.value = t;
      autosize();
    }
  }

  function onKey(e: KeyboardEvent) {
    if (showSug()) {
      const n = suggestions().length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSel((sel() + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        apply(sel());
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(text());
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  // ── popovers ──────────────────────────────────────────
  function toggleMenu(name: "model" | "agent" | "plus" | "ctx" | "goal" | "runs") {
    setMenu(menu() === name ? null : name);
  }
  const position = (name: string, right = false) => (el: HTMLElement) => {
    pops[name] = el;
    // The goal and runs popovers open from the + button (or their chips).
    const at = () => anchors[name] ?? anchors.plus;
    requestAnimationFrame(() => at() && placeAbove(el, at(), right));
  };
  const onDocDown = (e: MouseEvent) => {
    const t = e.target as Node;
    const m = menu();
    if (!m) return;
    if (pops[m]?.contains(t) || anchors[m]?.contains(t)) return;
    setMenu(null);
  };
  const onDocKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && menu()) {
      e.preventDefault();
      e.stopPropagation();
      setMenu(null);
      ta?.focus();
    }
  };
  onMount(() => {
    document.addEventListener("mousedown", onDocDown, true);
    document.addEventListener("keydown", onDocKey, true);
  });
  onCleanup(() => {
    document.removeEventListener("mousedown", onDocDown, true);
    document.removeEventListener("keydown", onDocKey, true);
  });

  const modelGroups = createMemo(() => {
    const f = mq().toLowerCase();
    return agent()
      .providers.map((p) => ({ p, ms: p.models.filter((m) => m.on && `${m.name} ${m.id} ${p.name}`.toLowerCase().includes(f)) }))
      .filter((g) => g.ms.length);
  });

  /** Attaches a folder: its file list goes to the agent as context. */
  async function attachFolder() {
    setMenu(null);
    const root = app.ws.project()?.root;
    if (!root) return toast("Open a folder first");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const r = await open({ directory: true, multiple: false, defaultPath: root, title: "Attach a folder from the project" });
      if (typeof r !== "string") return;
      const norm = (x: string) => x.split(String.fromCharCode(92)).join("/").replace(/\/+$/, "");
      const a = norm(r);
      const b = norm(root);
      if (a.toLowerCase() !== b.toLowerCase() && !a.toLowerCase().startsWith(b.toLowerCase() + "/")) return toast("Pick a folder inside the project");
      const rel = a.length > b.length ? a.slice(b.length + 1) : "";
      const inside = chat.files().filter((f) => !rel || f.startsWith(rel + "/"));
      if (!inside.length) return toast("That folder has no files the agent can see");
      for (const f of inside.slice(0, 20)) chat.attach(f);
      if (inside.length > 20) toast(`Attached the first 20 of ${inside.length} files; type @ for others`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  }

  async function attachFile() {
    setMenu(null);
    const root = app.ws.project()?.root;
    if (!root) return toast("Open a folder first");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const r = await open({ directory: false, multiple: false, defaultPath: root, title: "Attach a file from the project" });
      if (typeof r !== "string") return;
      const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
      const a = norm(r);
      const b = norm(root);
      if (!a.toLowerCase().startsWith(b.toLowerCase() + "/")) return toast("Pick a file inside the project folder");
      chat.attach(a.slice(b.length + 1));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  }

  const PLUS: { k: string; label: string; hint: string; later?: string }[] = [
    { k: "file", label: "Attach a file…", hint: "or type @" },
    { k: "image", label: "Attach an image", hint: "", later: "M5" },
    { k: "folder", label: "Attach a folder…", hint: "its files, up to 20" },
    { k: "runs", label: "Run on several models…", hint: "2 to 5, side by side" },
    { k: "goal", label: "Set a goal…", hint: "keeps going until it is met" },
  ];

  return (
    <>
      <div class="qd" aria-live="polite">
        <For each={chat.attached()}>
          {(p) => (
            <button type="button" class="chip att" aria-label={`remove ${p}`} title="remove" onClick={() => chat.detach(p)}>
              <Icon name="clip" size={12} />
              {p} <span class="k">×</span>
            </button>
          )}
        </For>
        <For each={chat.extras()}>
          {(x) => (
            <span class="chip att xchip" title={x.text}>
              <Show when={x.image}>
                <ExtraThumb file={x.image!} read={(f) => props.app.browser.shotRead(f)} />
              </Show>
              <span class="xl">{x.label}</span>
              <button type="button" class="k" aria-label={`remove ${x.label}`} onClick={() => chat.removeExtra(x.id)}>
                ×
              </button>
            </span>
          )}
        </For>
        <Show when={runModels().length}>
          <span class="chip rchip" title={runLabel()}>
            <button type="button" class="qt" aria-label="change the models" onClick={() => setMenu("runs")}>
              {runModels().length} models · {runLabel()}
            </button>
            <button type="button" class="k" aria-label="back to a single run" onClick={() => setRunModels([])}>
              ×
            </button>
          </span>
        </Show>
        <Show when={chat.goal() && chat.goal()!.state !== "met"}>
          <span class="chip gchip" title={chat.goal()!.text}>
            <button type="button" class="qt" aria-label="edit the goal" onClick={() => (setGoalText(chat.goal()!.text), setMenu("goal"))}>
              goal · {chipText(chat.goal()!.text)} · {chat.goal()!.turns}/{chat.goal()!.limit}
              {chat.goal()!.state === "stopped" ? " · paused" : chat.goal()!.state === "limit" ? " · at the limit" : ""}
            </button>
            <button type="button" class="k" aria-label="clear the goal" onClick={() => chat.clearGoal()}>
              ×
            </button>
          </span>
        </Show>
        <For each={chat.queue()}>
          {(q) => (
            <Show
              when={editing() === q.id}
              fallback={
                <span class="chip qchip" title={q.text}>
                  <button type="button" class="qt" aria-label="edit queued message" onClick={() => setEditing(q.id)}>
                    queued: {chipText(q.text)}
                  </button>
                  <button type="button" class="k" aria-label="remove queued message" onClick={() => chat.removeQueued(q.id)}>
                    ×
                  </button>
                </span>
              }
            >
              <input
                class="sin qedit"
                value={q.text}
                aria-label="edit queued message"
                ref={(el) => queueMicrotask(() => el.focus())}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    chat.editQueued(q.id, e.currentTarget.value);
                    setEditing(null);
                  }
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setEditing(null);
                  }
                }}
                onBlur={(e) => {
                  chat.editQueued(q.id, e.currentTarget.value);
                  setEditing(null);
                }}
              />
            </Show>
          )}
        </For>
      </div>
      <form
        ref={form}
        class="composer"
        novalidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Show when={showSug()}>
          <div class="slash on" role="listbox" aria-label="suggestions">
            <For each={suggestions()}>
              {(s, i) => (
                <button
                  type="button"
                  class="si"
                  classList={{ sel: i() === sel(), later: !!s.later }}
                  role="option"
                  aria-selected={i() === sel()}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    apply(i());
                  }}
                >
                  <b>{s.label}</b>
                  <span>
                    {s.desc}
                    {s.later ? ` · arrives in ${s.later}` : ""}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <label class="sr" for="q">
          Message NovaCode
        </label>
        <textarea
          id="q"
          ref={(el) => {
            ta = el;
            el.value = chat.draft();
            requestAnimationFrame(autosize);
          }}
          rows="1"
          placeholder={running() ? "Queue a follow-up, or esc to stop" : "Ask NovaCode to build, fix, or explain something"}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setCaret(e.currentTarget.selectionStart ?? 0);
            setSel(0);
            setErr("");
            autosize();
          }}
          onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onClick={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKey}
          onBlur={() => setTimeout(() => setDismissed(text()), 150)}
          onFocus={() => setDismissed("")}
        />
        <Show when={err()}>
          <div class="cerr on" role="alert">
            <Show when={err() === "connect"} fallback={err()}>
              Connect a model provider first.{" "}
              <button type="button" class="lnk2" onClick={() => app.actions.openSettings("providers")}>
                Open Providers
              </button>
            </Show>
          </div>
        </Show>
        <div class="chips">
          <button type="button" class="cbtn" ref={(el) => (anchors.plus = el)} aria-label="attach and more" title="attach files" aria-haspopup="true" aria-expanded={menu() === "plus"} onClick={() => toggleMenu("plus")}>
            <Icon name="plus" />
          </button>
          <button type="button" class="csel" ref={(el) => (anchors.agent = el)} aria-haspopup="true" aria-expanded={menu() === "agent"} aria-label="agent and approvals" title="agent role and approvals" onClick={() => toggleMenu("agent")}>
            <span>
              {role()?.name ?? "Build"} · {agent().approvals}
            </span>
            <Icon name="chev" size={12} />
          </button>
          <button
            type="button"
            class="ctx"
            ref={(el) => (anchors.ctx = el)}
            aria-haspopup="dialog"
            aria-expanded={menu() === "ctx"}
            title={chat.thread().usage ? `context: ${pct()}% of ${fmtWindow(chat.thread().usage!.window)} tokens used · auto-compacts at ${Math.round(agent().compactAt * 100)}%` : "context used: nothing yet"}
            onClick={() => toggleMenu("ctx")}
          >
            <svg class="ring" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7" fill="none" stroke="var(--line2)" stroke-width="2" />
              <circle
                cx="9"
                cy="9"
                r="7"
                fill="none"
                stroke={pct() >= 90 ? "var(--del)" : "var(--acc)"}
                stroke-width="2"
                stroke-linecap="round"
                stroke-dasharray="44"
                stroke-dashoffset={String(44 - (44 * pct()) / 100)}
                transform="rotate(-90 9 9)"
                style={{ transition: "stroke-dashoffset .6s var(--ease)" }}
              />
            </svg>
            <span style={{ color: pct() >= 90 ? "var(--del)" : undefined }}>{pct()}%</span>
          </button>
          <button type="button" class="csel" ref={(el) => (anchors.model = el)} aria-haspopup="true" aria-expanded={menu() === "model"} aria-label="model and effort" onClick={() => toggleMenu("model")}>
            <span>{cur()?.model.name ?? "no model"}</span>
            <span class="k">{agent().effort}</span>
            <Icon name="chev" size={12} />
          </button>
          <Show when={running()}>
            <button type="button" class="cbtn stop" aria-label="stop the run" title="stop (esc)" onClick={() => void chat.interrupt()}>
              <Icon name="stop" size={14} />
            </button>
          </Show>
          <button type="submit" class="send" aria-label={running() ? "send as a follow-up" : "send"} title={running() ? "queue as a follow-up (runs after this one)" : "send (enter)"}>
            <Icon name="send" />
          </button>
        </div>
      </form>

      <Show when={menu() === "runs"}>
        <div class="pop rpop" ref={position("runs")} role="dialog" aria-label="run on several models">
          <div class="h">run on several models</div>
          <div class="d">Pick 2 to 5. Each runs the next message in its own worktree and branch; you compare and keep one.</div>
          <div class="mlist">
            <For each={allModels()} fallback={<span class="d">Connect a provider first.</span>}>
              {(m) => {
                const on = () => runModels().some((r) => r.provider === m.ref.provider && r.id === m.ref.id);
                return (
                  <label>
                    <input
                      type="checkbox"
                      checked={on()}
                      disabled={!on() && runModels().length >= 5}
                      onChange={() => setRunModels(on() ? runModels().filter((r) => !(r.provider === m.ref.provider && r.id === m.ref.id)) : [...runModels(), m.ref])}
                    />
                    {m.label} <span class="k">{m.provider}</span>
                  </label>
                );
              }}
            </For>
          </div>
          <div class="row">
            <button
              class="btn pri"
              disabled={runModels().length < 2}
              onClick={() => {
                setMenu(null);
                ta.focus();
              }}
            >
              {runModels().length < 2 ? "pick at least 2" : `use ${runModels().length} models`}
            </button>
            <button class="btn" onClick={() => (setRunModels([]), setMenu(null))}>
              single run
            </button>
          </div>
        </div>
      </Show>

      <Show when={menu() === "goal"}>
        <div class="pop gpop" ref={position("goal")} role="dialog" aria-label="set a goal">
          <div class="h">session goal</div>
          <div class="d">After each turn the agent checks the goal and keeps going until it is met, the turn limit is hit, or you stop it.</div>
          <textarea class="sin" aria-label="goal" placeholder="e.g. all tests pass and login is rate limited" value={goalText()} onInput={(e) => setGoalText(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
          <div class="row">
            <span class="d">turn limit</span>
            <input class="sin" aria-label="turn limit" style={{ width: "60px" }} value={goalLimit()} onInput={(e) => setGoalLimit(e.currentTarget.value)} />
            <span style={{ flex: "1" }} />
            <button
              class="btn pri"
              onClick={() => {
                const n = Math.round(Number(goalLimit()));
                if (!goalText().trim()) return toast("Describe the goal first");
                if (!Number.isFinite(n) || n < 1 || n > 100) return toast("Turn limit: 1 to 100");
                chat.startGoal(goalText(), n);
                setMenu(null);
                if (!chat.thread().running && !text().trim() && chat.thread().items.length) void chat.send("Work toward the session goal.");
                else toast("Goal set. It starts with your next message");
                ta.focus();
              }}
            >
              set goal
            </button>
            <Show when={chat.goal()}>
              <button class="btn" onClick={() => (chat.clearGoal(), setMenu(null))}>
                clear
              </button>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={menu() === "plus"}>
        <div class="pop menu" ref={position("plus")} role="menu" aria-label="attach and more">
          <For each={PLUS}>
            {(it) => (
              <button class="it2" role="menuitem" disabled={!!it.later} onClick={() => (it.k === "file" ? void attachFile() : it.k === "folder" ? void attachFolder() : it.k === "runs" ? setMenu("runs") : it.k === "goal" ? (setGoalText(chat.goal()?.text ?? ""), setMenu("goal")) : undefined)}>
                {it.label}
                <span class="k">{it.later ? `arrives in ${it.later}` : it.hint}</span>
              </button>
            )}
          </For>
          <hr />
          <button
            class="it2"
            role="menuitemcheckbox"
            aria-checked={!!app.sessions.meta(chat.sid)?.noMemory}
            onClick={() => {
              app.sessions.toggleNoMemory(chat.sid);
              setMenu(null);
            }}
          >
            No memory in this session
            <span class="k">{app.sessions.meta(chat.sid)?.noMemory ? "on: memory is not read or saved" : "off"}</span>
          </button>
          <hr />
          <div class="h">type / for commands, @ for files</div>
        </div>
      </Show>

      <Show when={menu() === "agent"}>
        <div class="pop menu" ref={position("agent")} role="menu" aria-label="agent and approvals">
          <div class="h">agent</div>
          <For each={app.power.roles()}>
            {(r) => (
              <button
                class="it2"
                role="menuitemradio"
                aria-checked={role()?.id === r.id}
                onClick={() => {
                  app.sessions.setRole(chat.sid, r.id);
                  setMenu(null);
                  toast(`${r.name}: ${r.desc || "custom role"}`);
                }}
              >
                {r.name}
                <span class="k">{r.desc || "custom role"}</span>
              </button>
            )}
          </For>
          <button class="it2" role="menuitem" onClick={() => (setMenu(null), app.actions.openSettings("agents"))}>
            Edit roles…<span class="k">Settings › Agents</span>
          </button>
          <hr />
          <div class="h">approvals</div>
          <For each={[...APPROVALS]}>
            {(m) => (
              <button
                class="it2"
                role="menuitemradio"
                aria-checked={agent().approvals === m}
                onClick={() => {
                  chat.setApprovals(m);
                  setMenu(null);
                }}
              >
                {cap(m)}
                <span class="k">{APPROVAL_DESC[m]}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={menu() === "model"}>
        <div class="pop mpop" ref={position("model", true)} role="menu" aria-label="model">
          <div class="h">model</div>
          <input
            class="sin"
            placeholder="Search models"
            aria-label="search models"
            autocomplete="off"
            value={mq()}
            ref={(el) => queueMicrotask(() => el.focus())}
            onInput={(e) => setMq(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const g = modelGroups()[0];
                if (g) {
                  chat.pickModel(g.p.id, g.ms[0].id);
                  setMenu(null);
                }
              }
            }}
          />
          <div class="mlist">
            <For
              each={modelGroups()}
              fallback={
                <div class="h">
                  {agent().providers.length ? "No model matches." : "No providers yet."}{" "}
                  <button class="lnk2" onClick={() => (setMenu(null), app.actions.openSettings("providers"))}>
                    Connect providers in settings
                  </button>
                </div>
              }
            >
              {(g) => (
                <>
                  <div class="h">{g.p.name}</div>
                  <For each={g.ms}>
                    {(m) => (
                      <button
                        class="opt"
                        role="menuitemradio"
                        aria-checked={cur()?.provider.id === g.p.id && cur()?.model.id === m.id}
                        onClick={() => {
                          chat.pickModel(g.p.id, m.id);
                          setMenu(null);
                        }}
                      >
                        <span>
                          {m.name} <span class="d">{fmtWindow(windowOf(g.p, m))}</span>
                        </span>
                      </button>
                    )}
                  </For>
                </>
              )}
            </For>
          </div>
          <div class="h">effort</div>
          <div class="effort" role="group" aria-label="effort">
            <For each={[...EFFORTS]}>
              {(e) => (
                <button aria-pressed={agent().effort === e} title={EFFORT_TIP[e]} onClick={() => chat.setEffort(e)}>
                  {e}
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>

      <Show when={menu() === "ctx"}>
        <div class="pop menu cbrk" ref={position("ctx", true)} role="dialog" aria-label="context">
          <Show
            when={chat.thread().usage}
            fallback={<div class="h">No context used yet. It fills as the agent reads files and talks.</div>}
          >
            {(u) => (
              <>
                <div class="h">
                  context · {pct()}% of {fmtWindow(u().window)} used
                </div>
                <div class="cr2">
                  <span class="lb">in the context now</span>
                  <span class="bb">{"█".repeat(Math.max(1, Math.round((pct() / 100) * 24)))}</span>
                  <span class="v">{fmtTokens(u().context)}</span>
                </div>
                <div class="cr2">
                  <span class="lb">auto-compacts at</span>
                  <span class="bb rest">{"░".repeat(Math.round(agent().compactAt * 24))}</span>
                  <span class="v">{Math.round(agent().compactAt * 100)}%</span>
                </div>
              </>
            )}
          </Show>
          <div class="row">
            <button
              class="btn"
              onClick={() => {
                setMenu(null);
                void chat.compact();
              }}
            >
              compact now
            </button>
            <button
              class="btn"
              onClick={() => {
                setMenu(null);
                void chat.clear();
              }}
            >
              new conversation
            </button>
          </div>
        </div>
      </Show>
    </>
  );
}

/** A small thumbnail for a chip (a picked element or a screenshot). */
function ExtraThumb(props: { file: string; read: (f: string) => Promise<string> }) {
  const [src] = createThumb(() => props.file, (f) => props.read(f).catch(() => ""));
  return <Show when={src()}>{(u) => <img class="xthumb" src={u()} alt="" />}</Show>;
}

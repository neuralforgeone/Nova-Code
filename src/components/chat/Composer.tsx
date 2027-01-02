// The composer: message box with / and @ menus, the + menu, Agent · approvals,
// the context ring, the model and effort picker, stop and send. Attachments
// and queued follow-ups show as chips above it.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { createResource as createThumb } from "solid-js";
import { APPROVALS, EFFORTS, type Approvals } from "../../../sidecar/protocol.ts";
import { offered, reportedWindow, windowOf } from "../../lib/agentcfg";
import { fmtWindow, isContributor } from "../../../sidecar/modelinfo.ts";
import { carries, chipText } from "../../lib/queue";
import { fuzzyFiles, mentionAt, skillMatches, slashMatches, slashQuery } from "../../lib/slash";
import { cacheHitPct, contextPct, contextTone } from "../../lib/thread";
import { fmtUsd } from "../../lib/usage";
import { runEstimate } from "../../lib/multirun";
import { onDemandMcp, type McpCfg } from "../../lib/powercfg";
import { toast } from "../../lib/toast";
import type { AppState } from "../../state";
import type { Chat } from "../../lib/chat";
import { Icon } from "../Icon";
import { fmtTokens } from "./StatusLine";
import { t, tn } from "../../lib/i18n";
import { displayCombo } from "../../lib/keybindings";
import { errText } from "../../lib/errtext";
import { pickPaths } from "../../lib/picker";
import { providerHint, providerModel } from "../../lib/labels";
import { ctxBlocks } from "../../lib/ctxbar";
import { IMAGE_EXTS, fileBase64, imageApi, imageBlock, imageProblem, imageRoom } from "../../lib/images";

// The tables below hold English (the i18n keys); t() runs where they show.
const APPROVAL_NAME: Record<Approvals, string> = { ask: "Ask", "auto edits": "Auto edits", "full auto": "Full auto" };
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
  /** A slash command that waits for its argument when picked. */
  arg?: boolean;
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
  // A draft set from outside the box (edit the last message after a rewind) shows in it.
  createEffect(
    on(
      chat.draft,
      (d) => {
        if (d === text() || !ta) return;
        setTextRaw(d);
        ta.value = d;
        autosize();
        ta.setSelectionRange(d.length, d.length);
      },
      { defer: true },
    ),
  );
  const [caret, setCaret] = createSignal(0);
  const [sel, setSel] = createSignal(0);
  const [err, setErr] = createSignal("");
  const [mq, setMq] = createSignal("");
  // Each opening of the model menu starts with an empty search.
  createEffect(on(menu, (m) => m === "model" && setMq(""), { defer: true }));
  const [editing, setEditing] = createSignal<string | null>(null);
  let ta!: HTMLTextAreaElement;
  let form!: HTMLFormElement;
  const anchors: Record<string, HTMLElement> = {};
  const pops: Record<string, HTMLElement> = {};

  // The session's own settings: its role's defaults and anything pinned to it.
  const agent = () => app.sessions.effectiveAgent(chat.sid);
  const meta = () => app.sessions.meta(chat.sid);
  const role = () => (meta() ? app.sessions.roleOf(meta()!) : null);
  const roleLabel = () => { const r = role(); return r ? (r.builtin ? t(r.name) : r.name) : t("Build"); };
  /** + › Run on several models: the picked models (2 to 5), until the next message. */
  const [runModels, setRunModels] = createSignal<{ provider: string; id: string }[]>([]);
  const [goalText, setGoalText] = createSignal("");
  const [goalLimit, setGoalLimit] = createSignal(String(app.settings().agent.goalLimit));
  /** The goal popover starts from the goal being edited, else Settings › Agent › Turn limit for session goals. */
  const openGoal = () => (setGoalText(chat.goal()?.text ?? ""), setGoalLimit(String(chat.goal()?.limit ?? app.settings().agent.goalLimit)), setMenu("goal"));
  const allModels = () => app.settings().agent.providers.flatMap((p) => p.models.filter(offered).map((m) => ({ ref: { provider: p.id, id: m.id }, label: m.name, provider: p.name })));
  const runLabel = () => runModels().map((r) => app.modelName(r)).join(", ");
  const usageKey = (r: { provider: string; id: string }) => {
    const p = app.settings().agent.providers.find((x) => x.id === r.provider);
    const m = p?.models.find((x) => x.id === r.id);
    return p && m ? providerModel(p.name, m.name) : "";
  };
  const runCost = () => {
    const e = runEstimate(app.usage.state().models, runModels().map(usageKey));
    return e ? t("about {usd}, from {n} past runs", { usd: fmtUsd(e.usd), n: e.runs }) : t("no estimate yet");
  };
  const cur = () => chat.current();
  const running = () => chat.thread().running;
  const waitingSubagent = () => chat.thread().status?.kind === "agent";
  // The Muse engine takes no steer message mid-turn: those wait for the turn to end.
  const pct = () => contextPct(chat.thread().usage);
  /** The current model reports no window: the ring works against the fallback size. */
  const assumed = () => {
    const c = cur();
    return !!c && reportedWindow(c.model) === undefined;
  };

  // Ask the map a moment after typing stops.
  createEffect(
    on([chat.draft, chat.attached, chat.mapEdit, chat.goal, running, () => app.settings().agent.projectMap], ([draft, , , , busy]) => {
      if (!draft.trim() || busy) return void untrack(chat.askMap);
      const timer = setTimeout(() => void chat.askMap(), 350);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  /** The user turned the map off for this message. */
  const mapOff = () => !!chat.mapEdit().off;
  /** The clicked button disappears, so give the focus back. */
  const switchMap = (off: boolean) => (chat.setMapOff(off), ta.focus());
  const mapShown = () => (mapOff() ? !!text().trim() : chat.mapFiles().length > 0 || !!chat.mapPick()?.notes) && runModels().length < 2;
  const mapLabel = () => {
    const files = chat.mapFiles().length;
    const notes = chat.mapPick()?.notes ?? 0;
    return `${t("map")} · ${[...(files ? [tn(files, "{n} file", "{n} files")] : []), ...(notes ? [tn(notes, "{n} note", "{n} notes")] : [])].join(", ")}`;
  };
  const mapTip = () => {
    const more = chat.mapPick()?.more ?? 0;
    return [...chat.mapFiles(), ...(more ? [t("and {n} more", { n: more })] : [])].join("\n");
  };

  const suggestions = createMemo((): MenuItem[] => {
    const tx = text();
    const sq = slashQuery(tx);
    if (sq !== null) {
      // Skills follow the commands; picking one fills "/name " so a request can follow.
      const skills = skillMatches(sq, app.power.skills()[app.projectRoot() ?? ""] ?? [], app.power.power().skillsOff);
      return [
        ...slashMatches(sq).map((c) => ({ key: c.name, label: c.name, desc: t(c.desc), arg: c.arg })),
        ...skills.slice(0, 40).map((s) => ({ key: s.name, label: s.name, desc: `${t("skill")} · ${s.desc.length > 90 ? `${s.desc.slice(0, 89)}…` : s.desc}`, arg: true })),
      ];
    }
    const m = mentionAt(tx, caret());
    if (m) return fuzzyFiles(m.query, chat.files(), 8).map((f) => ({ key: "@" + f, label: "@" + f.split("/").pop(), desc: f }));
    return [];
  });
  // Load new files for the @ menu.
  createEffect(on(createMemo(() => !!mentionAt(text(), caret())), (at) => at && void chat.refreshFiles()));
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
    // A slash command runs as soon as it is picked; /effort and /browse wait for their argument.
    if (it.arg) {
      const v = `${it.key} `;
      setText(v);
      ta.value = v;
      setDismissed(v);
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
    // A scrollbar only once the text is taller than the box can grow.
    ta.style.overflowY = ta.scrollHeight > 160 ? "auto" : "hidden";
  }

  /** Sends the box. While a run is going: steer the running agent, or with `later` queue it for after this turn. */
  async function submit(later = false) {
    const msg = text().trim();
    if (!msg) {
      // An empty box during a run does nothing (esc stops the run).
      if (running()) return;
      setErr(t("Type a message first."));
      ta.focus();
      return;
    }
    if (!cur() && !msg.startsWith("/")) {
      setErr("connect");
      return;
    }
    // Images are never dropped quietly: a model without vision stops the send.
    const why = msg.startsWith("/") ? null : imgBlock();
    if (why) {
      setErr(why === "model" ? t("This model does not take images. Pick another model or take the images off.") : t("Images go with a single run. Take them off or go back to one model."));
      return;
    }
    setErr("");
    setText("");
    ta.value = "";
    autosize();
    // Several models picked: the message starts one run per model instead.
    const many = runModels();
    const ok = many.length >= 2 && !msg.startsWith("/") && !running() ? await app.multi.start(chat.sid, msg, many).then((r) => (r && setRunModels([]), r)) : await chat.send(msg, { later, behind: later, box: true });
    if (!ok) {
      // It could not go out: back into the box, before anything typed since.
      const back = [msg, text().trim()].filter(Boolean).join("\n\n");
      setText(back);
      ta.value = back;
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
      // While a run is going, Enter steers the agent and Alt+Enter queues for after this turn.
      void submit(e.altKey);
    }
  }

  function toggleMenu(name: "model" | "agent" | "plus" | "ctx" | "goal" | "runs" | "send") {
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
    // The / menu lists the enabled skills; a session start loads them too.
    if (!app.power.skills()[app.projectRoot() ?? ""]) void app.power.loadSkills(app.projectRoot());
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
      .providers.map((p) => ({ p, ms: p.models.filter((m) => offered(m) && `${m.name} ${m.id} ${p.name}`.toLowerCase().includes(f)) }))
      .filter((g) => g.ms.length);
  });

  /** Attaches a folder: its file list goes to the agent as context. */
  async function attachFolder() {
    setMenu(null);
    const root = app.ws.project()?.root;
    if (!root) return toast(t("Open a folder first"));
    try {
      const r = await pickPaths({ directory: true, defaultPath: root, title: t("Attach a folder from the project") });
      if (!r) return;
      const norm = (x: string) => x.split(String.fromCharCode(92)).join("/").replace(/\/+$/, "");
      const a = norm(r[0]);
      const b = norm(root);
      if (a.toLowerCase() !== b.toLowerCase() && !a.toLowerCase().startsWith(b.toLowerCase() + "/")) return toast(t("Pick a folder inside the project"));
      const rel = a.length > b.length ? a.slice(b.length + 1) : "";
      const inside = chat.files().filter((f) => !rel || f.startsWith(rel + "/"));
      if (!inside.length) return toast(t("That folder has no files the agent can see"));
      for (const f of inside.slice(0, 20)) chat.attach(f);
      if (inside.length > 20) toast(t("Attached the first 20 of {n} files; type @ for others", { n: inside.length }));
    } catch (e) {
      toast(errText(e));
    }
  }

  const imgBlock = () => {
    const c = cur();
    return imageBlock(chat.images().length, c ? { kind: c.provider.kind, id: c.model.id } : null, runModels().length >= 2);
  };
  const tooMany = () => toast(t("Up to {n} images per message", { n: imageRoom(0) }));

  /** + › Attach an image: the open dialog, any folder, several at once. */
  async function attachImage() {
    setMenu(null);
    try {
      const paths = (await pickPaths({ multiple: true, title: t("Attach an image"), filters: [{ name: t("Images"), extensions: IMAGE_EXTS }] })) ?? [];
      if (!paths.length) return;
      const room = imageRoom(chat.images().length);
      if (paths.length > room) tooMany();
      for (const p of paths.slice(0, room)) chat.addImage(await imageApi.import(chat.sid, p));
      ta?.focus();
    } catch (e) {
      toast(t(errText(e)));
    }
  }

  /** An image pasted into the message box; text pastes go through as usual. */
  async function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && i.type.startsWith("image/")).flatMap((i) => i.getAsFile() ?? []);
    // Office apps put text and a picture of it on the clipboard: the text wins.
    if (!files.length || e.clipboardData?.getData("text/plain").trim()) return;
    e.preventDefault();
    const room = imageRoom(chat.images().length);
    if (files.length > room) tooMany();
    for (const f of files.slice(0, room)) {
      const bad = imageProblem(f.type, f.size);
      if (bad) {
        toast(t(bad));
        continue;
      }
      try {
        chat.addImage(await imageApi.paste(chat.sid, f.name || "pasted image.png", await fileBase64(f)));
      } catch (err) {
        toast(t(errText(err)));
      }
    }
  }

  async function attachFile() {
    setMenu(null);
    const root = app.ws.project()?.root;
    if (!root) return toast(t("Open a folder first"));
    try {
      const r = await pickPaths({ defaultPath: root, title: t("Attach a file from the project") });
      if (!r) return;
      const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
      const a = norm(r[0]);
      const b = norm(root);
      if (!a.toLowerCase().startsWith(b.toLowerCase() + "/")) return toast(t("Pick a file inside the project folder"));
      chat.attach(a.slice(b.length + 1));
    } catch (e) {
      toast(errText(e));
    }
  }

  /** + › MCP: the servers this session's project starts only when turned on, and which this session turned on. */
  const onDemand = () => {
    const m = meta();
    return m ? onDemandMcp(app.power.power(), m.project, app.sessions.roleOf(m)) : [];
  };
  const mcpOn = () => meta()?.mcpOn ?? [];
  function toggleMcp(m: McpCfg) {
    const on = !mcpOn().includes(m.id);
    app.sessions.setMcpOn(chat.sid, m.id, on);
    toast(on ? t("{name} starts with your next message.", { name: m.name }) : t("{name} stops with your next message.", { name: m.name }));
  }

  // English labels (i18n keys), shown with t().
  const PLUS: { k: string; label: string; hint: string }[] = [
    { k: "file", label: "Attach a file…", hint: "or type @" },
    { k: "image", label: "Attach an image…", hint: "or paste one" },
    { k: "folder", label: "Attach a folder…", hint: "its files, up to 20" },
    { k: "runs", label: "Run on several models…", hint: "2 to 5, side by side" },
    { k: "goal", label: "Set a goal…", hint: "keeps going until it is met" },
  ];

  return (
    <>
      <div class="qd" aria-live="polite">
        <For each={chat.attached()}>
          {(p) => (
            <button type="button" class="chip att" aria-label={t("remove {name}", { name: p })} data-tip={t("remove")} onClick={() => chat.detach(p)}>
              <Icon name="clip" size={12} />
              {p} <span class="k">×</span>
            </button>
          )}
        </For>
        <For each={chat.images()}>
          {(im) => (
            <span class="chip att xchip imgchip" data-tip={im.name}>
              <img class="xthumb" src={im.url} alt="" />
              <span class="xl">{im.name}</span>
              <button type="button" class="k" aria-label={t("remove {name}", { name: im.name })} onClick={() => chat.removeImage(im.file)}>
                ×
              </button>
            </span>
          )}
        </For>
        <Show when={imgBlock() === "model"}>
          <div class="imgnote" role="status">
            <span>{t("{model} does not take images. Pick a model that does, or take the images off.", { model: cur()?.model.name ?? "" })}</span>
            <button type="button" class="lnk2" onClick={() => setMenu("model")}>
              {t("pick a model")}
            </button>
            <button type="button" class="lnk2" onClick={() => chat.images().forEach((im) => chat.removeImage(im.file))}>
              {t("take the images off")}
            </button>
          </div>
        </Show>
        <For each={chat.extras()}>
          {(x) => (
            <span class="chip att xchip" data-tip={x.text}>
              <Show when={x.image}>
                <ExtraThumb file={x.image!} read={(f) => props.app.browser.shotRead(f)} />
              </Show>
              <span class="xl">{x.label}</span>
              <button type="button" class="k" aria-label={t("remove {name}", { name: x.label })} onClick={() => chat.removeExtra(x.id)}>
                ×
              </button>
            </span>
          )}
        </For>
        <Show when={runModels().length}>
          <span class="chip rchip" data-tip={runLabel()}>
            <button type="button" class="qt" aria-label={t("change the models")} onClick={() => setMenu("runs")}>
              {t("{n} models · {models}", { n: runModels().length, models: runLabel() })}
            </button>
            <button type="button" class="k" aria-label={t("back to a single run")} onClick={() => setRunModels([])}>
              ×
            </button>
          </span>
        </Show>
        <Show when={chat.goal() && chat.goal()!.state !== "met"}>
          <span class="chip gchip" data-tip={chat.goal()!.text}>
            <button type="button" class="qt" aria-label={t("edit the goal")} onClick={openGoal}>
              {t("goal {turns}/{limit}", { turns: String(chat.goal()!.turns), limit: String(chat.goal()!.limit) })}
              {chat.goal()!.state === "stopped" ? ` · ${t("paused")}` : chat.goal()!.state === "limit" ? ` · ${t("at the limit")}` : ""} · {chat.goal()!.text}
            </button>
            <button type="button" class="k" aria-label={t("clear the goal")} onClick={() => chat.clearGoal()}>
              ×
            </button>
          </span>
        </Show>
        <Show when={mapShown()}>
          <span class="chip dchip" classList={{ off: mapOff() }} aria-live="off" data-tip={mapTip()}>
            <Show
              when={!mapOff()}
              fallback={
                <>
                  <span>{t("without the map")}</span>
                  <button type="button" class="lnk2" onClick={() => switchMap(false)}>
                    {t("undo")}
                  </button>
                </>
              }
            >
              <button type="button" class="qt" onClick={() => app.map.open()}>
                {mapLabel()}
              </button>
              <Show when={chat.mapPick()?.tokens}>{(n) => <span class="dn">{t("about {n} tokens", { n: n() })}</span>}</Show>
              <button type="button" class="k" aria-label={t("send without the map")} data-tip={t("send without the map")} onClick={() => switchMap(true)}>
                ×
              </button>
            </Show>
          </span>
        </Show>
        <For each={chat.steers()}>
          {(s) => (
            <span class="chip qchip steer" data-tip={t("The agent reads this after its current step: {text}", { text: s.text })}>
              <span class="qt">{t(waitingSubagent() ? "waits for subagent: {text}" : "next step: {text}", { text: chipText(s.text) })}</span>
              <button type="button" class="k" aria-label={t("take back this message")} onClick={() => chat.cancelSteer(s.id)}>
                ×
              </button>
            </span>
          )}
        </For>
        <Show when={chat.queuePaused() && chat.queue().length && !running()}>
          <button type="button" class="chip qchip qnext" data-tip={t("The queue waits after a stop, an error or a restart")} onClick={() => chat.sendQueued()}>
            {t("paused · Send next")}
          </button>
        </Show>
        <For each={chat.queue()}>
          {(q) => (
            <Show
              when={editing() === q.id}
              fallback={
                <span class="chip qchip" data-tip={q.text}>
                  <button type="button" class="qt" aria-label={t("edit queued message")} onClick={() => setEditing(q.id)}>
                    {t("queued: {text}", { text: chipText(q.text) })}
                    <Show when={carries(q.carry) ? q.carry : undefined}>{(c) => <span class="qatt">{tn(c().files.length + c().extras.length + c().images.length, "+ {n} attachment", "+ {n} attachments")}</span>}</Show>
                  </button>
                  <button type="button" class="k" aria-label={t("remove queued message")} onClick={() => chat.removeQueued(q.id)}>
                    ×
                  </button>
                </span>
              }
            >
              <input
                class="sin qedit"
                value={q.text}
                aria-label={t("edit queued message")}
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
          <div class="slash on" role="listbox" aria-label={t("suggestions")}>
            <For each={suggestions()}>
              {(s, i) => (
                <button
                  type="button"
                  class="si"
                  classList={{ sel: i() === sel() }}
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
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <label class="sr" for="q">
          {t("Message NovaCode")}
        </label>
        <textarea
          id="q"
          spellcheck={true}
          aria-label={t("Message to the agent")}
          ref={(el) => {
            ta = el;
            el.value = chat.draft();
            requestAnimationFrame(autosize);
            // A narrower pane wraps the text (or the placeholder) onto more lines: grow with it.
            let w = 0;
            const ro = new ResizeObserver(() => {
              if (el.clientWidth !== w) {
                w = el.clientWidth;
                autosize();
              }
            });
            ro.observe(el);
            onCleanup(() => ro.disconnect());
          }}
          rows="1"
          placeholder={running() ? t("Enter: the agent reads it after its current step · {keys}: after this turn · esc stops", { keys: displayCombo("alt+enter") }) : t("Ask NovaCode to build, fix, or explain something")}
          onInput={(e) => {
            setText(e.currentTarget.value);
            // Clearing the box by hand also clears the map change.
            if (!e.currentTarget.value.trim()) chat.clearMap();
            setCaret(e.currentTarget.selectionStart ?? 0);
            setSel(0);
            setErr("");
            autosize();
          }}
          onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onClick={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKey}
          onPaste={(e) => void onPaste(e)}
          onBlur={() => setTimeout(() => setDismissed(text()), 150)}
          onFocus={() => setDismissed("")}
        />
        <Show when={err()}>
          <div class="cerr on" role="alert">
            <Show when={err() === "connect"} fallback={err()}>
              {t("Connect a model provider first.")}{" "}
              <button type="button" class="lnk2" onClick={() => app.actions.openSettings("providers")}>
                {t("Open Providers")}
              </button>
            </Show>
          </div>
        </Show>
        <div class="chips">
          <button type="button" class="cbtn" ref={(el) => (anchors.plus = el)} aria-label={t("attach and more")} data-tip={t("attach files")} aria-haspopup="true" aria-expanded={menu() === "plus"} onClick={() => toggleMenu("plus")}>
            <Icon name="plus" />
          </button>
          <button type="button" class="csel" ref={(el) => (anchors.agent = el)} aria-haspopup="true" aria-expanded={menu() === "agent"} data-chip="agent" data-tip={t("agent role {role} · approvals {approvals}", { role: roleLabel(), approvals: t(agent().approvals) })} onClick={() => toggleMenu("agent")}>
            <span class="rico">
              <Icon name="cursor" size={13} />
            </span>
            <span class="rl">
              {roleLabel()}
              <span class="ap"> · {t(agent().approvals)}</span>
            </span>
            <Icon name="chev" size={12} />
          </button>
          <button
            type="button"
            class="ctx"
            ref={(el) => (anchors.ctx = el)}
            aria-label={t("context used: {pct}%", { pct: pct() })}
            aria-haspopup="dialog"
            aria-expanded={menu() === "ctx"}
            data-tip={
              (chat.thread().usage ? t("context: {pct}% of {window} tokens used · auto-compacts at {at}%", { pct: pct(), window: fmtWindow(chat.thread().usage!.window), at: Math.round(agent().compactAt * 100) }) : t("context used: nothing yet")) +
              (assumed() ? " · " + t("size not reported, so NovaCode assumes {window}", { window: fmtWindow(windowOf(cur()!.provider, cur()!.model)) }) : "")
            }
            onClick={() => toggleMenu("ctx")}
          >
            <svg class="ring" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7" fill="none" stroke="var(--line2)" stroke-width="2" />
              <circle
                cx="9"
                cy="9"
                r="7"
                fill="none"
                stroke={contextTone(pct())}
                stroke-width="2"
                stroke-linecap="round"
                stroke-dasharray="44"
                stroke-dashoffset={String(44 - (44 * pct()) / 100)}
                transform="rotate(-90 9 9)"
                style={{ transition: "stroke-dashoffset .6s steps(24)" }}
              />
            </svg>
            <span classList={{ hot: pct() >= 60 }} style={{ color: pct() >= 60 ? contextTone(pct()) : undefined }}>{t("{n}%", { n: pct() })}</span>
          </button>
          <button type="button" class="csel" ref={(el) => (anchors.model = el)} aria-haspopup="true" aria-expanded={menu() === "model"} data-chip="model" data-tip={t("model {model} · effort {effort}", { model: cur()?.model.name ?? t("none"), effort: t(agent().effort) })} onClick={() => toggleMenu("model")}>
            <span>{cur()?.model.name ?? t("no model")}</span>
            <span class="k">{t(agent().effort)}</span>
            <Icon name="chev" size={12} />
          </button>
          <Show when={running()}>
            <button type="button" class="cbtn stop" aria-label={t("stop the run")} data-tip={t("stop (esc)")} onClick={() => void chat.interrupt()}>
              <Icon name="stop" size={14} />
            </button>
          </Show>
          <button
            type="submit"
            class="send"
            ref={(el) => (anchors.send = el)}
            aria-label={running() ? t("send to the running agent") : t("send")}
            aria-haspopup={running() ? "menu" : undefined}
            data-tip={running() ? t("the agent reads it after its current step (enter) · right-click: queue it for after this turn") : t("send (enter)")}
            onContextMenu={(e) => {
              if (!running()) return;
              e.preventDefault();
              toggleMenu("send");
            }}
          >
            <Icon name="send" />
          </button>
        </div>
      </form>

      <Show when={menu() === "send" && running()}>
        <div class="pop menu" ref={position("send", true)} role="menu" aria-label={t("send options")}>
          <button
            class="it2"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              void submit(false);
            }}
          >
            {t("Send now")}
            <span class="k">{t("read after the current step · enter")}</span>
          </button>
          <button
            class="it2"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              void submit(true);
            }}
          >
            {t("Queue for after this turn")}
            <span class="k">{displayCombo("alt+enter")}</span>
          </button>
        </div>
      </Show>
      <Show when={menu() === "runs"}>
        <div class="pop rpop" ref={position("runs")} role="dialog" aria-label={t("run on several models")}>
          <div class="h">{t("run on several models")}</div>
          <div class="d">{t("Pick 2 to 5. Each runs the next message in its own worktree and branch; you compare and keep one.")}</div>
          <div class="mlist">
            <For each={allModels()} fallback={<span class="d">{t("Connect a provider first.")}</span>}>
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
                    {m.label}
                    <Show when={providerHint(m.provider, m.label)}>
                      <span class="k">{m.provider}</span>
                    </Show>
                  </label>
                );
              }}
            </For>
          </div>
          <Show when={runModels().length}>
            <div class="d">{runCost()}</div>
          </Show>
          <div class="row">
            <button
              class="btn pri"
              disabled={runModels().length < 2}
              onClick={() => {
                setMenu(null);
                ta.focus();
              }}
            >
              {runModels().length < 2 ? t("pick at least 2") : t("use {n} models", { n: runModels().length })}
            </button>
            <button class="btn" onClick={() => (setRunModels([]), setMenu(null))}>
              {t("single run")}
            </button>
          </div>
        </div>
      </Show>

      <Show when={menu() === "goal"}>
        <div class="pop gpop" ref={position("goal")} role="dialog" aria-label={t("set a goal")}>
          <div class="h">{t("session goal")}</div>
          <div class="d">{t("After each turn the agent checks the goal and keeps going until it is met, the turn limit is hit, or you stop it.")}</div>
          <textarea class="sin" aria-label={t("goal")} placeholder={t("e.g. all tests pass and login is rate limited")} value={goalText()} onInput={(e) => setGoalText(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
          <div class="row">
            <span class="d">{t("turn limit")}</span>
            <input class="sin" aria-label={t("turn limit")} style={{ width: "60px" }} value={goalLimit()} onInput={(e) => setGoalLimit(e.currentTarget.value)} />
            <span style={{ flex: "1" }} />
            <button
              class="btn pri"
              onClick={() => {
                const n = Math.round(Number(goalLimit()));
                if (!goalText().trim()) return toast(t("Describe the goal first"));
                if (!Number.isFinite(n) || n < 1 || n > 100) return toast(t("Turn limit: 1 to 100"));
                chat.startGoal(goalText(), n);
                setMenu(null);
                if (!chat.thread().running && !text().trim() && chat.thread().items.length) void chat.send("Work toward the session goal.", { about: goalText() });
                else toast(t("Goal set. It starts with your next message"));
                ta.focus();
              }}
            >
              {t("set goal")}
            </button>
            <Show when={chat.goal()}>
              <button class="btn" onClick={() => (chat.clearGoal(), setMenu(null))}>
                {t("clear")}
              </button>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={menu() === "plus"}>
        <div class="pop menu" ref={position("plus")} role="menu" aria-label={t("attach and more")}>
          <For each={PLUS}>
            {(it) => (
              <button class="it2" role="menuitem" onClick={() => (it.k === "file" ? void attachFile() : it.k === "image" ? void attachImage() : it.k === "folder" ? void attachFolder() : it.k === "runs" ? setMenu("runs") : it.k === "goal" ? openGoal() : undefined)}>
                {t(it.label)}
                <span class="k">{it.hint ? t(it.hint) : ""}</span>
              </button>
            )}
          </For>
          <hr />
          <Show when={onDemand().length}>
            <For each={onDemand()}>
              {(m) => (
                <button class="it2" role="menuitemcheckbox" aria-checked={mcpOn().includes(m.id)} onClick={() => (toggleMcp(m), setMenu(null))}>
                  {t("MCP: {name}", { name: m.name })}
                  <span class="k">{mcpOn().includes(m.id) ? "✓" : ""}</span>
                </button>
              )}
            </For>
            <hr />
          </Show>

          <button
            class="it2"
            role="menuitemcheckbox"
            aria-checked={!!app.sessions.meta(chat.sid)?.noMemory}
            onClick={() => {
              app.sessions.toggleNoMemory(chat.sid);
              setMenu(null);
            }}
          >
            {t("No memory in this session")}
            <span class="k">{app.sessions.meta(chat.sid)?.noMemory ? t("on: memory is not read or saved") : t("off")}</span>
          </button>
          <hr />
          <div class="h">{t("type / for commands, @ for files")}</div>
        </div>
      </Show>

      <Show when={menu() === "agent"}>
        <div class="pop menu" ref={position("agent")} role="menu" aria-label={t("agent and approvals")}>
          <div class="h">{t("agent")}</div>
          <For each={app.power.roles()}>
            {(r) => (
              <button
                class="it2"
                role="menuitemradio"
                aria-checked={role()?.id === r.id}
                onClick={() => {
                  const name = r.builtin ? t(r.name) : r.name;
                  const waits = app.sessions.setRole(chat.sid, r.id);
                  setMenu(null);
                  toast(waits ? t("{role} starts when this turn ends", { role: name }) : `${name}: ${r.desc ? t(r.desc) : t("custom role")}`);
                }}
              >
                {r.builtin ? t(r.name) : r.name}
                <span class="k">{r.desc ? t(r.desc) : t("custom role")}</span>
              </button>
            )}
          </For>
          <button class="it2" role="menuitem" onClick={() => (setMenu(null), app.actions.openSettings("agents"))}>
            {t("Edit roles…")}
            <span class="k">{t("Settings › Agents")}</span>
          </button>
          <hr />
          <div class="h">{t("approvals")}</div>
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
                {t(APPROVAL_NAME[m])}
                <span class="k">{t(APPROVAL_DESC[m])}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={menu() === "model"}>
        <div class="pop mpop" ref={position("model", true)} role="menu" aria-label={t("model")}>
          <div class="h">{t("model")}</div>
          <input
            class="sin"
            placeholder={t("Search models")}
            aria-label={t("search models")}
            autocomplete="off"
            value={mq()}
            ref={(el) => queueMicrotask(() => el.focus())}
            onInput={(e) => setMq(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && mq().trim()) {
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
                  {agent().providers.length ? t("No model matches.") : t("No providers yet.")}{" "}
                  <button class="lnk2" onClick={() => (setMenu(null), app.actions.openSettings("providers"))}>
                    {t("Connect providers in settings")}
                  </button>
                </div>
              }
            >
              {(g) => (
                <>
                  <div class="mg">
                    <span>{g.p.name}</span>
                    <span class="n">{g.ms.length}</span>
                  </div>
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
                          {m.name} <span class="d">{reportedWindow(m) === undefined ? t("size not reported") : fmtWindow(reportedWindow(m)!)}</span>
                          <Show when={isContributor(m.id)}>
                            <span class="mnote">{t("contributor tier: Meta may use prompts and code for training")}</span>
                          </Show>
                        </span>
                      </button>
                    )}
                  </For>
                </>
              )}
            </For>
          </div>
          <div class="h">{t("effort")}</div>
          <div class="effort" role="group" aria-label={t("effort")}>
            <For each={[...EFFORTS]}>
              {(e) => (
                <button aria-pressed={agent().effort === e} data-tip={t(EFFORT_TIP[e])} onClick={() => chat.setEffort(e)}>
                  {t(e)}
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>

      <Show when={menu() === "ctx"}>
        <div class="pop menu cbrk" ref={position("ctx", true)} role="dialog" aria-label={t("context")}>
          <Show
            when={chat.thread().usage}
            fallback={<div class="h">{t("No context used yet. It fills as the agent reads files and talks.")}</div>}
          >
            {(u) => (
              <>
                <div class="h">{t("context · {pct}% of {window} used", { pct: pct(), window: fmtWindow(u().window) })}</div>
                <Show when={assumed()}>
                  <div class="d">{t("The provider does not report this model's window, so NovaCode assumes {window} and compacts early.", { window: fmtWindow(u().window) })}</div>
                </Show>
                <div class="cr2">
                  <span class="lb">{t("in the context now")}</span>
                  <span class="bb">{"█".repeat(ctxBlocks(pct()))}</span>
                  <span class="v">{fmtTokens(u().context)}</span>
                </div>
                <div class="cr2">
                  <span class="lb">{t("auto-compacts at")}</span>
                  <span class="bb rest">{"░".repeat(Math.round(agent().compactAt * 24))}</span>
                  <span class="v">{t("{n}%", { n: Math.round(agent().compactAt * 100) })}</span>
                </div>
                <Show when={cacheHitPct(u()) !== null}>
                  <div class="cr2">
                    <span class="lb">{t("cache hit rate")}</span>
                    <span class="v">{t("{n}%", { n: cacheHitPct(u()) ?? 0 })}</span>
                  </div>
                </Show>
                <Show when={chat.thread().parts.length}>
                  <div class="h">{t("what fills the context")}</div>
                  <For each={chat.thread().parts}>
                    {(p) => (
                      <div class="cr2">
                        <span class="lb">{p.name}</span>
                        <span class="v">{fmtTokens(p.tokens)}</span>
                      </div>
                    )}
                  </For>
                </Show>
              </>
            )}
          </Show>
          <Show when={app.sessions.meta(chat.sid)?.spentUsd !== undefined}>
            <div class="cr2">
              <span class="lb">{t("session cost")}</span>
              <span class="v">{fmtUsd(app.sessions.meta(chat.sid)?.spentUsd ?? 0)}</span>
            </div>
            <Show when={cur()?.provider.kind !== "anthropic"}>
              <div class="d">{t("Cost and the spend cap are tracked for Claude models only.")}</div>
            </Show>
          </Show>
          <div class="row">
            <button
              class="btn"
              onClick={() => {
                setMenu(null);
                void chat.compact();
              }}
            >
              {t("compact now")}
            </button>
            <button
              class="btn"
              onClick={() => {
                setMenu(null);
                void chat.clear();
              }}
            >
              {t("new conversation")}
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

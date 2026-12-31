// The conversation: user and agent messages, the trace of tool steps with
// narration between them, thinking, approvals, questions, compaction
// dividers, errors and notes.

import { Index, Match, Show, Switch, createEffect, createMemo, createResource, createSignal, type JSX } from "solid-js";
import type { Chat } from "../../lib/chat";
import { renderMarkdown } from "../../lib/markdown";
import { Markdown } from "./Markdown";
import { onCopyClick } from "../../lib/copycode";
import { createTicker } from "../../lib/motion";
import type { Item } from "../../lib/thread";
import { lastTurnIndex } from "../../lib/sessions";
import { ApprovalCard, DetailCard, ProposalCard, QuestionCard, SubLogCard } from "./Cards";
import { decideInit } from "../../lib/instructions";
import { UserImages } from "./Images";
import { fmtTokens } from "./StatusLine";
import { t } from "../../lib/i18n";
import { errText } from "../../lib/errtext";
import { toast } from "../../lib/toast";
import { goalLabel, threadNote } from "../../lib/notes";
import { absOf, openPathMenu, pathApi, pathError, relOf, splitLine } from "../../lib/pathmenu";
import { stepLabel, stepMeta } from "../../lib/stepmeta";

/** t under another name, for blocks where a callback names its item t. */
const tr = t;

/** Splits translated text at {name} markers and puts elements there (bold names, code). */
export function fill(text: string, el: Record<string, JSX.Element>): (string | JSX.Element)[] {
  return text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? (el[part] ?? `{${part}}`) : part));
}

/** Where an item sits: steps and narration lines form a trace block. */
export interface Pos {
  trace: boolean;
  /** Last step of its block (draws └ instead of ├). */
  lastStep: boolean;
  /** Last item of its block (adds the block's bottom margin). */
  end: boolean;
}

// A narration line sits in the trace block from its first delta, so it never moves when it ends.
const inTrace = (it: Item) => it.k === "step" || (it.k === "text" && it.narration);
/** The item as its kind, or false: rows are kept by position, so a streamed item updates its row in place. */
const is = <K extends Item["k"]>(it: Item, k: K) => (it.k === k ? (it as Extract<Item, { k: K }>) : false);

export function layout(items: Item[]): Map<string, Pos> {
  const out = new Map<string, Pos>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const tr = inTrace(it);
    let lastStep = false;
    let end = false;
    if (tr) {
      let j = i + 1;
      while (j < items.length && inTrace(items[j]) && items[j].k !== "step") j++;
      lastStep = it.k === "step" && !(j < items.length && items[j].k === "step");
      end = !(i + 1 < items.length && inTrace(items[i + 1]));
    }
    out.set(it.id, { trace: tr, lastStep, end });
  }
  return out;
}

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const ENV_FAIL = "Setting up the environment failed:";
const WT_FAIL = "Could not create the worktree: ";
/** English titles (i18n keys), shown with t(). */
const ERR_TITLE: Record<string, string> = {
  model: "This key can't use this model",
  auth: "The provider rejected the key",
  rate: "Rate limited",
  offline: "Could not reach the provider",
  provider: "The provider returned an error",
  internal: "Something went wrong",
};

function Meta(props: { it: Extract<Item, { k: "step" }>; frame: number }): JSX.Element {
  // The stored result is English (the key); the class tests read it, the text shows translated.
  const m = () => props.it.meta;
  return (
    <Switch fallback={<span>{stepMeta(m())}</span>}>
      <Match when={props.it.state === "run"}>
        <span class="spin">{SPIN[props.frame % SPIN.length]}</span>
      </Match>
      <Match when={props.it.state === "fail"}>
        <span class="no">{stepMeta(m())}</span>
      </Match>
      <Match when={/^[+−]/.test(m())}>
        <span innerHTML={m().replace(/(\+\d+)/, '<span class="a">$1</span>').replace(/(−\d+)/, '<span class="d">$1</span>')} />
      </Match>
      <Match when={/passed$/.test(m())}>
        <span class="ok">{stepMeta(m())}</span>
      </Match>
    </Switch>
  );
}

/** A screenshot card: the thumbnail loads from app data; a click opens it full size. */
function ShotCard(props: { file: string; caption: string; url?: string; read: (f: string) => Promise<string>; open: (dataUrl: string) => void }): JSX.Element {
  const [src] = createResource(() => props.file, (f) => props.read(f).catch(() => ""));
  return (
    <figure class="shotc">
      <button class="shotb" aria-label={t("open the screenshot: {caption}", { caption: props.caption })} disabled={!src()} onClick={() => src() && props.open(src()!)}>
        <Show when={src()} fallback={<span class="shotph">{src.loading ? t("loading…") : t("screenshot not found")}</span>}>
          <img src={src()} alt={props.caption} />
        </Show>
      </button>
      <figcaption>
        <span class="shotcap">{props.caption}</span>
        <Show when={props.url}>
          <span class="shoturl">{props.url}</span>
        </Show>
      </figcaption>
    </figure>
  );
}

/** The agent asks to open a site that is not on this computer. */
function SiteCard(props: { id: string; origin: string; decision?: "once" | "always" | "block"; expired?: boolean; decide?: (id: string, d: "once" | "always" | "block") => void }): JSX.Element {
  const label = { once: "allowed once", always: "always allowed", block: "blocked" } as const;
  return (
    <div class="sitec" classList={{ expired: !!props.expired }} data-wait={props.decision || props.expired ? undefined : ""} role="group" aria-label={t("site permission")}>
      <div class="sitet">{fill(t("NovaCode wants to open {origin}"), { origin: <b>{props.origin}</b> })}</div>
      <Show when={props.expired && !props.decision}>
        <div class="sited">{t("This request expired before you answered.")}</div>
      </Show>
      <Show
        when={props.decision || props.expired}
        fallback={
          <div class="sitea">
            <button class="btn pri" onClick={() => props.decide?.(props.id, "once")}>
              {t("allow once")}
            </button>
            <button class="btn" onClick={() => props.decide?.(props.id, "always")}>
              {t("always allow")}
            </button>
            <button class="btn danger" onClick={() => props.decide?.(props.id, "block")}>
              {t("block")}
            </button>
          </div>
        }
      >
        <Show when={props.decision}>
          <div class="sited">{t(label[props.decision!])}</div>
        </Show>
      </Show>
    </div>
  );
}

/** A message's hover actions: copy, fork from its turn, and edit or resend for the last message. */
function MsgActions(props: { chat: Chat; id: string; text: string; last: boolean }): JSX.Element {
  const idle = () => !props.chat.thread().running;
  const copy = () =>
    void navigator.clipboard?.writeText(props.text).then(
      () => toast(t("Copied")),
      () => toast(t("Could not copy")),
    );
  return (
    <div class="macts" role="toolbar" aria-label={t("message actions")}>
      <button type="button" aria-label={t("copy message")} onClick={copy}>
        {t("copy")}
      </button>
      <Show when={props.last && idle()}>
        <button type="button" aria-label={t("edit and resend")} data-tip={t("Rewinds this turn and puts the message back in the box")} onClick={() => props.chat.rewind("edit")}>
          {t("edit")}
        </button>
        <button type="button" aria-label={t("send again")} data-tip={t("Rewinds this turn and sends the message again")} onClick={() => props.chat.rewind("resend")}>
          {t("resend")}
        </button>
      </Show>
      <Show when={idle()}>
        <button type="button" aria-label={t("fork from here")} data-tip={t("A new session with the thread up to the end of this turn")} onClick={() => props.chat.fork(props.id)}>
          {t("fork")}
        </button>
      </Show>
    </div>
  );
}

export function Thread(props: {
  chat: Chat;
  jump: (p: string, line: number) => void;
  openProviders: () => void;
  readShot?: (f: string) => Promise<string>;
  openShot?: (dataUrl: string) => void;
  decideSite?: (id: string, d: "once" | "always" | "block") => void;
  /** The empty session's line: where the agent works and what it may do without asking. */
  start?: string;
  openAgent?: () => void;
  openMap?: (path: string) => void;
}): JSX.Element {
  const chat = props.chat;
  const [finished, setFinished] = createSignal<object | null>(null);
  let wasRunning = chat.thread().running;
  createEffect(() => {
    const th = chat.thread();
    if (wasRunning && !th.running && th.items.at(-1)?.k === "text") setFinished({});
    wasRunning = th.running;
  });
  const pos = createMemo(() => layout(chat.thread().items));
  const P = (id: string): Pos => pos().get(id) ?? { trace: false, lastStep: false, end: false };
  const anyRunning = () => chat.thread().items.some((i) => i.k === "step" && i.state === "run");
  const frame = createTicker(80, anyRunning);
  /** The last turn's message: only it can be edited or sent again (that rewinds the turn). */
  const lastTurn = createMemo(() => {
    const items = chat.thread().items;
    const i = lastTurnIndex(items);
    return i < 0 ? undefined : items[i].id;
  });

  const onClick = (e: MouseEvent) => {
    if (onCopyClick(e)) return;
    const c = (e.target as HTMLElement).closest?.("code.path") as HTMLElement | null;
    // A full path shows in its folder; a project path opens in the editor.
    if (c?.dataset.abs) return void pathApi.reveal(splitLine(c.dataset.abs).path).catch((err) => toast(pathError(err)));
    if (!c?.dataset.path) return;
    const [p, l] = c.dataset.path.split(":");
    if (chat.files().includes(p)) props.jump(p, Number(l) || 1);
  };
  // Right-click on a path: show in folder, open in the editor, VS Code or Notepad, copy.
  const onMenu = (e: MouseEvent) => {
    const c = (e.target as HTMLElement).closest?.("code.path") as HTMLElement | null;
    const root = chat.root();
    if (!c || (!c.dataset.abs && !root)) return;
    e.preventDefault();
    if (c.dataset.abs) {
      const { path, line } = splitLine(c.dataset.abs);
      const rel = relOf(root, path);
      return openPathMenu({ x: e.clientX, y: e.clientY, abs: path, rel: rel && chat.files().includes(rel) ? rel : null, line });
    }
    const { path, line } = splitLine(c.dataset.path ?? "");
    openPathMenu({ x: e.clientX, y: e.clientY, abs: absOf(root!, path), rel: chat.files().includes(path) ? path : null, line });
  };

  const Row = (rp: { it: Extract<Item, { k: "step" }>; last: boolean }) => {
    const def = rp.it.kind === "edit" || rp.it.kind === "write";
    // A subagent's card opens while it still works: its prompt first, then its log.
    const sub = () => !!rp.it.log?.length || !!rp.it.prompt;
    const can = () => (rp.it.state !== "run" && !!rp.it.detail) || sub();
    const open = () => can() && chat.isOpen(rp.it.id, def);
    const toggle = () => can() && chat.toggle(rp.it.id, def);
    return (
      <>
        <div
          class="trow"
          classList={{ exp: can(), on: open() }}
          role={can() ? "button" : undefined}
          tabIndex={can() ? 0 : undefined}
          aria-expanded={can() ? open() : undefined}
          onClick={toggle}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle();
            }
          }}
        >
          <span class="g">{rp.last ? "└" : "├"}</span>
          <span class="v">{t(rp.it.kind)}</span>
          <span class="p" data-tip={rp.it.target}>
            {stepLabel(rp.it.kind, rp.it.target, rp.it.detail?.kind === "run" ? rp.it.detail.output : "")}
          </span>
          <span class="m" data-tip={rp.it.meta ? stepMeta(rp.it.meta) : undefined}>
            <Meta it={rp.it} frame={frame()} />
          </span>
        </div>
        <Show when={rp.it.state === "fail" && !!rp.it.reconnect}>
          <div class="acts">
            <button class="btn" onClick={() => chat.reconnect(rp.it.id, rp.it.reconnect ?? "")}>
              {t("reconnect")}
            </button>
          </div>
        </Show>
        <Show when={open() && sub()}>
          <SubLogCard name={rp.it.target} log={rp.it.log ?? []} running={rp.it.state === "run"} prompt={rp.it.prompt} />
        </Show>
        <Show when={open() && rp.it.state !== "run" && rp.it.detail}>
          {(d) => <DetailCard d={d()} kind={rp.it.kind} jump={props.jump} openMap={props.openMap} />}
        </Show>
      </>
    );
  };

  return (
    <div class="thread" onClick={onClick} onContextMenu={onMenu}>
      <Show when={!chat.thread().items.length}>
        <div class="empty">
          <b>{t("Start with a task")}</b>
          {fill(t("Describe what to build or fix. Type {slash} for commands and {at} to attach a file."), { slash: <code>/</code>, at: <code>@</code> })}
          <Show when={props.start}>
            <div style={{ "margin-top": "12px" }}>
              <button type="button" class="ms" style={{ background: "none", border: "0", padding: "0", cursor: "pointer", "text-align": "left" }} onClick={() => props.openAgent?.()}>
                {props.start}
              </button>
            </div>
          </Show>
        </div>
      </Show>
      <Index each={chat.thread().items}>
        {(item) => (
          <Switch>
            <Match when={is(item(), "step")}>
              {(st) => (
                <div class="ti" classList={{ tend: P(st().id).end }}>
                  <Row it={st()} last={P(st().id).lastStep} />
                </div>
              )}
            </Match>
            <Match when={is(item(), "text") && P(item().id).trace ? is(item(), "text") : false}>
              {(t) => (
                // One box for the text: the line is a flex row (dot, text), and loose text and code would each be an item.
                <div class="ti tsay" classList={{ tend: P(t().id).end, live: t().open }}>
                  <div class="tsx" innerHTML={renderMarkdown(t().text).replace(/^<p>|<\/p>$/g, "")} />
                </div>
              )}
            </Match>
            <Match when={is(item(), "user")}>
              {(u) => (
                <div class="msg user" classList={{ steered: !!u().steered }}>
                  <MsgActions chat={chat} id={u().id} text={u().text} last={lastTurn() === u().id} />
                  <Show when={u().steered}>
                    <div class="sentw">{tr("sent while working")}</div>
                  </Show>
                  {u().text}
                  <Show when={u().atts.length}>
                    <div class="atts">{u().atts.map((a) => "@" + a).join("  ")}</div>
                  </Show>
                  <Show when={u().imgs?.length}>
                    <UserImages imgs={u().imgs!} open={props.openShot} />
                  </Show>
                </div>
              )}
            </Match>
            <Match when={is(item(), "text")}>
              {(t) => (
                <div class="msg agent" classList={{ settle: !!t().settled }}>
                  <Show when={!t().open}>
                    <MsgActions chat={chat} id={t().id} text={t().text} last={false} />
                  </Show>
                  <div class="who">
                    <span class="dot">◇</span>novacode
                  </div>
                  <Markdown class="md" text={t().text} root={chat.root()} />
                  <Show when={t().open}>
                    <span class="cur" />
                  </Show>
                </div>
              )}
            </Match>
            <Match when={is(item(), "think")}>
              {(t) => (
                <>
                  <div
                    class="think"
                    classList={{ exp: !!t().summary }}
                    role={t().summary ? "button" : undefined}
                    tabIndex={t().summary ? 0 : undefined}
                    data-tip={t().summary ? tr("show the plan") : undefined}
                    onClick={() => t().summary && chat.toggle(t().id, false)}
                    onKeyDown={(e) => e.key === "Enter" && t().summary && chat.toggle(t().id, false)}
                  >
                    {tr("thought for {n}s", { n: Math.max(1, Math.round(t().ms / 1000)) })}
                  </div>
                  <Show when={chat.isOpen(t().id, false)}>
                    <div class="tdet think-plan">
                      <div class="txt">{t().summary}</div>
                    </div>
                  </Show>
                </>
              )}
            </Match>
            <Match when={is(item(), "approval")}>
              {(a) => <ApprovalCard title={a().title} tool={a().tool} detail={a().detail} jump={props.jump} onDecide={(d) => chat.approve(a().id, d)} />}
            </Match>
            <Match when={is(item(), "propose")}>
              {(p) => <ProposalCard path={p().path} detail={p().detail} state={p().state} error={p().error} jump={props.jump} onDecide={(ok) => void decideInit(chat, p().id, ok)} />}
            </Match>
            <Match when={is(item(), "question")}>
              {(q) => <QuestionCard question={q().question} options={q().options} multi={q().multi} done={q().done} answer={q().answer} expired={q().expired} onAnswer={(v) => chat.answer(q().id, v)} />}
            </Match>
            <Match when={is(item(), "divider")}>
              {(c) => (
                <div class="cdiv" role="separator">
                  <span>
                    {t(c().auto ? "auto-compacted older turns · {before} → {after}" : "compacted older turns · {before} → {after}", { before: fmtTokens(c().before), after: fmtTokens(c().after) })}
                  </span>
                </div>
              )}
            </Match>
            <Match when={is(item(), "error")}>
              {(e) => (
                <div class="errc" role="alert">
                  <b>{t(e().message.startsWith(ENV_FAIL) ? "Setting up the environment failed" : (ERR_TITLE[e().kind] ?? ERR_TITLE.internal))}</b>
                  <p>
                    {e().message.startsWith(ENV_FAIL)
                      ? e().message.slice(ENV_FAIL.length).trim()
                      : e().message.startsWith(WT_FAIL)
                        ? t("Could not create the worktree: {err}", { err: errText(e().message.slice(WT_FAIL.length)) })
                        : e().kind === "internal"
                          ? errText(e().message)
                          : e().message}
                  </p>
                  <Show when={e().kind === "auth" || e().kind === "model"}>
                    <div class="acts">
                      <button class="btn" onClick={props.openProviders}>
                        {t("open Providers")}
                      </button>
                    </div>
                  </Show>
                </div>
              )}
            </Match>
            <Match when={is(item(), "note")}>
              {(n) => (
                <div class="note">
                  <div class="md" innerHTML={renderMarkdown(threadNote(n().text))} />
                  <Show when={chat.thread().interrupted && chat.thread().items.at(-1) === n()}>
                    <div class="acts">
                      <button class="btn pri" onClick={() => void chat.continueRun()}>
                        {t("continue")}
                      </button>
                    </div>
                  </Show>
                </div>
              )}
            </Match>
            <Match when={is(item(), "shot")}>
              {(s) => <ShotCard file={s().file} caption={s().caption} url={s().url} read={props.readShot ?? (async () => "")} open={props.openShot ?? (() => {})} />}
            </Match>
            <Match when={is(item(), "site")}>
              {(s) => <SiteCard id={s().id} origin={s().origin} decision={s().decision} expired={s().expired} decide={props.decideSite} />}
            </Match>
            <Match when={is(item(), "goalturn")}>
              {(g) => {
                const label = () => goalLabel(g().text);
                return (
                  <div class="gturn" role="note">
                    <b>{label().split(" · ")[0]}</b>
                    <span>{label().split(" · ").slice(1).join(" · ")}</span>
                  </div>
                );
              }}
            </Match>
            <Match when={is(item(), "comment")}>
              {(c) => (
                <div class="cmtc" role="note" aria-label={t("review comment on {path} line {line}", { path: c().path, line: String(c().line) })}>
                  <button class="lnk2 cmtloc" data-tip={t("open this line")} onClick={() => props.jump(c().path, c().line)}>
                    {c().path}:{c().line}
                  </button>
                  <div class="md" innerHTML={renderMarkdown(c().body)} />
                </div>
              )}
            </Match>
            <Match when={is(item(), "memory")}>
              {(m) => (
                <div class="memchip" role="status">
                  <span class="chip mem">
                    ◇ {m().updated ? t("memory updated") : t("memory saved")} · {m().name} <span class="k">{t(m().scope)}</span>
                  </span>
                </div>
              )}
            </Match>
          </Switch>
        )}
      </Index>
      <div class="srlive" role="status">
        <Show when={finished()} keyed>
          {(_done) => <p>{t("reply finished")}</p>}
        </Show>
      </div>
    </div>
  );
}

// The conversation: user and agent messages, the trace of tool steps with
// narration between them, thinking, approvals, questions, compaction
// dividers, errors and notes.

import { For, Match, Show, Switch, createMemo, createResource, type JSX } from "solid-js";
import type { Chat } from "../../lib/chat";
import { renderMarkdown } from "../../lib/markdown";
import { createTicker } from "../../lib/motion";
import type { Item } from "../../lib/thread";
import { ApprovalCard, DetailCard, QuestionCard } from "./Cards";
import { fmtTokens } from "./StatusLine";

/** Where an item sits: steps and narration lines form a trace block. */
export interface Pos {
  trace: boolean;
  /** Last step of its block (draws └ instead of ├). */
  lastStep: boolean;
  /** Last item of its block (adds the block's bottom margin). */
  end: boolean;
}

const inTrace = (it: Item) => it.k === "step" || (it.k === "text" && it.narration && !it.open);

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
const ERR_TITLE: Record<string, string> = {
  auth: "The provider rejected the key",
  rate: "Rate limited",
  offline: "Could not reach the provider",
  provider: "The provider returned an error",
  internal: "Something went wrong",
};

function Meta(props: { it: Extract<Item, { k: "step" }>; frame: number }): JSX.Element {
  const m = () => props.it.meta;
  return (
    <Switch fallback={<span>{m()}</span>}>
      <Match when={props.it.state === "run"}>
        <span class="spin">{SPIN[props.frame % SPIN.length]}</span>
      </Match>
      <Match when={props.it.state === "fail"}>
        <span class="no">{m()}</span>
      </Match>
      <Match when={/^[+−]/.test(m())}>
        <span innerHTML={m().replace(/(\+\d+)/, '<span class="a">$1</span>').replace(/(−\d+)/, '<span class="d">$1</span>')} />
      </Match>
      <Match when={/passed$/.test(m())}>
        <span class="ok">{m()}</span>
      </Match>
    </Switch>
  );
}

/** A screenshot card: the thumbnail loads from app data; a click opens it full size. */
function ShotCard(props: { file: string; caption: string; url?: string; read: (f: string) => Promise<string>; open: (dataUrl: string) => void }): JSX.Element {
  const [src] = createResource(() => props.file, (f) => props.read(f).catch(() => ""));
  return (
    <figure class="shotc">
      <button class="shotb" aria-label={`open the screenshot: ${props.caption}`} disabled={!src()} onClick={() => src() && props.open(src()!)}>
        <Show when={src()} fallback={<span class="shotph">{src.loading ? "loading…" : "screenshot not found"}</span>}>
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
function SiteCard(props: { id: string; origin: string; decision?: "once" | "always" | "block"; decide?: (id: string, d: "once" | "always" | "block") => void }): JSX.Element {
  const label = { once: "allowed once", always: "always allowed", block: "blocked" } as const;
  return (
    <div class="sitec" role="group" aria-label="site permission">
      <div class="sitet">
        NovaCode wants to open <b>{props.origin}</b>
      </div>
      <Show
        when={props.decision}
        fallback={
          <div class="sitea">
            <button class="btn pri" onClick={() => props.decide?.(props.id, "once")}>
              allow once
            </button>
            <button class="btn" onClick={() => props.decide?.(props.id, "always")}>
              always allow
            </button>
            <button class="btn danger" onClick={() => props.decide?.(props.id, "block")}>
              block
            </button>
          </div>
        }
      >
        <div class="sited">{label[props.decision!]}</div>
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
}): JSX.Element {
  const chat = props.chat;
  const pos = createMemo(() => layout(chat.thread().items));
  const P = (id: string): Pos => pos().get(id) ?? { trace: false, lastStep: false, end: false };
  const anyRunning = () => chat.thread().items.some((i) => i.k === "step" && i.state === "run");
  const frame = createTicker(80, anyRunning);

  const onClick = (e: MouseEvent) => {
    const c = (e.target as HTMLElement).closest?.("code.path") as HTMLElement | null;
    if (!c?.dataset.path) return;
    const [p, l] = c.dataset.path.split(":");
    if (chat.files().includes(p)) props.jump(p, Number(l) || 1);
  };

  const Row = (rp: { it: Extract<Item, { k: "step" }>; last: boolean }) => {
    const def = rp.it.kind === "edit" || rp.it.kind === "write";
    const can = () => rp.it.state !== "run" && !!rp.it.detail;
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
          <span class="v">{rp.it.kind}</span>
          <span class="p" title={rp.it.target}>
            {rp.it.target}
          </span>
          <span class="m" title={rp.it.meta || undefined}>
            <Meta it={rp.it} frame={frame()} />
          </span>
        </div>
        <Show when={open()}>
          <DetailCard d={rp.it.detail!} kind={rp.it.kind} jump={props.jump} />
        </Show>
      </>
    );
  };

  return (
    <div class="thread" aria-live="polite" onClick={onClick}>
      <Show when={!chat.thread().items.length}>
        <div class="empty">
          <b>Start with a task</b>
          Describe what to build or fix. Type <code>/</code> for commands and <code>@</code> to attach a file.
        </div>
      </Show>
      <For each={chat.thread().items}>
        {(it) => (
          <Switch>
            <Match when={it.k === "step" && it}>
              {(st) => (
                <div class="ti" classList={{ tend: P(st().id).end }}>
                  <Row it={st()} last={P(st().id).lastStep} />
                </div>
              )}
            </Match>
            <Match when={it.k === "text" && P(it.id).trace && it}>
              {(t) => <div class="ti tsay" classList={{ tend: P(t().id).end }} innerHTML={renderMarkdown(t().text).replace(/^<p>|<\/p>$/g, "")} />}
            </Match>
            <Match when={it.k === "user" && it}>
              {(u) => (
                <div class="msg user">
                  {u().text}
                  <Show when={u().atts.length}>
                    <div class="atts">{u().atts.map((a) => "@" + a).join("  ")}</div>
                  </Show>
                </div>
              )}
            </Match>
            <Match when={it.k === "text" && it}>
              {(t) => (
                <div class="msg agent">
                  <div class="who">
                    <span class="dot">◇</span>novacode
                  </div>
                  <div class="md" innerHTML={renderMarkdown(t().text)} />
                  <Show when={t().open}>
                    <span class="cur" />
                  </Show>
                </div>
              )}
            </Match>
            <Match when={it.k === "think" && it}>
              {(t) => (
                <>
                  <div
                    class="think"
                    classList={{ exp: !!t().summary }}
                    role={t().summary ? "button" : undefined}
                    tabIndex={t().summary ? 0 : undefined}
                    title={t().summary ? "show the plan" : undefined}
                    onClick={() => t().summary && chat.toggle(t().id, false)}
                    onKeyDown={(e) => e.key === "Enter" && t().summary && chat.toggle(t().id, false)}
                  >
                    thought for {Math.max(1, Math.round(t().ms / 1000))}s
                  </div>
                  <Show when={chat.isOpen(t().id, false)}>
                    <div class="tdet think-plan">
                      <div class="txt">{t().summary}</div>
                    </div>
                  </Show>
                </>
              )}
            </Match>
            <Match when={it.k === "approval" && it}>
              {(a) => <ApprovalCard title={a().title} tool={a().tool} detail={a().detail} jump={props.jump} onDecide={(d) => chat.approve(a().id, d)} />}
            </Match>
            <Match when={it.k === "question" && it}>
              {(q) => <QuestionCard question={q().question} options={q().options} done={q().done} answer={q().answer} onAnswer={(v) => chat.answer(q().id, v)} />}
            </Match>
            <Match when={it.k === "divider" && it}>
              {(c) => (
                <div class="cdiv" role="separator">
                  <span>
                    {c().auto ? "auto-compacted" : "compacted"} older turns · {fmtTokens(c().before)} → {fmtTokens(c().after)}
                  </span>
                </div>
              )}
            </Match>
            <Match when={it.k === "error" && it}>
              {(e) => (
                <div class="errc" role="alert">
                  <b>{e().message.startsWith(ENV_FAIL) ? "Setting up the environment failed" : (ERR_TITLE[e().kind] ?? ERR_TITLE.internal)}</b>
                  <p>{e().message.startsWith(ENV_FAIL) ? e().message.slice(ENV_FAIL.length).trim() : e().message}</p>
                  <Show when={e().kind === "auth"}>
                    <div class="acts">
                      <button class="btn" onClick={props.openProviders}>
                        open Providers
                      </button>
                    </div>
                  </Show>
                </div>
              )}
            </Match>
            <Match when={it.k === "note" && it}>
              {(n) => (
                <div class="note">
                  <div class="md" innerHTML={renderMarkdown(n().text)} />
                  <Show when={chat.thread().interrupted && chat.thread().items.at(-1) === n()}>
                    <div class="acts">
                      <button class="btn pri" onClick={() => void chat.continueRun()}>
                        continue
                      </button>
                    </div>
                  </Show>
                </div>
              )}
            </Match>
            <Match when={it.k === "shot" && it}>
              {(s) => <ShotCard file={s().file} caption={s().caption} url={s().url} read={props.readShot ?? (async () => "")} open={props.openShot ?? (() => {})} />}
            </Match>
            <Match when={it.k === "site" && it}>
              {(s) => <SiteCard id={s().id} origin={s().origin} decision={s().decision} decide={props.decideSite} />}
            </Match>
            <Match when={it.k === "comment" && it}>
              {(c) => (
                <div class="cmtc" role="note" aria-label={`review comment on ${c().path} line ${c().line}`}>
                  <button class="lnk2 cmtloc" title="open this line" onClick={() => props.jump(c().path, c().line)}>
                    {c().path}:{c().line}
                  </button>
                  <div class="md" innerHTML={renderMarkdown(c().body)} />
                </div>
              )}
            </Match>
            <Match when={it.k === "memory" && it}>
              {(m) => (
                <div class="memchip" role="status">
                  <span class="chip mem">
                    ◇ memory {m().updated ? "updated" : "saved"} · {m().name} <span class="k">{m().scope}</span>
                  </span>
                </div>
              )}
            </Match>
          </Switch>
        )}
      </For>
    </div>
  );
}

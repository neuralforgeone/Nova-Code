// Tool step rows and the cards they expand into (DESIGN.md "Tool steps in the chat"),
// plus the approval and question cards. Clicking a diff line, read line, match or card
// path opens the real file at that line.

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount, type JSX, type Signal } from "solid-js";
import type { Answer, DiffLine, QuestionOption, StepDetail, SubLine } from "../../../sidecar/protocol.ts";
import type { Decision } from "../../lib/thread";
import { esc, renderMarkdown, withLinks } from "../../lib/markdown";
import { copyFrom } from "../../lib/copycode";
import { t } from "../../lib/i18n";
import type { LinkHost } from "../../lib/chatlinks";
import { imageApi, imageUrl } from "../../lib/images";
import { isRecommended, optionName, previewHtml } from "../../lib/question";
import { absOf, isAbsPath } from "../../lib/pathmenu";
import { isPicture, stepMeta, stepTarget } from "../../lib/stepmeta";
import { StepPicture } from "./Images";
import { toldIn } from "../../lib/mapsession";

/** Light syntax colors for code in cards: keywords, strings, comments. */
const KW =
  /\b(use|fn|let|pub|struct|enum|impl|async|await|return|if|else|for|while|in|mut|self|Self|Ok|Err|Some|None|match|mod|crate|const|static|trait|where|type|import|from|export|function|class|def|var|new|true|false|null|undefined|interface)\b/g;
export function hl(line: string): string {
  const m = /^(.*?)(\/\/.*|#(?![[!]).*)$/.exec(line);
  const code = m ? m[1] : line;
  const comment = m ? m[2] : "";
  const parts = code.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g);
  const body = parts.map((p, i) => (i % 2 ? `<span class="sx">${esc(p)}</span>` : esc(p).replace(KW, '<span class="kw">$1</span>'))).join("");
  return body + (comment ? `<span class="cm">${esc(comment)}</span>` : "");
}

/** The new-file line a diff row points at (for removed rows, the next kept line). */
export function lineFor(lines: DiffLine[], i: number): number | null {
  const l = lines[i];
  if (l[0] === "@") return null;
  if (l[2] !== null) return l[2];
  for (let j = i + 1; j < lines.length; j++) if (lines[j][2] !== null) return lines[j][2];
  for (let j = i - 1; j >= 0; j--) if (lines[j][2] !== null) return lines[j][2];
  return 1;
}

function firstChange(lines: DiffLine[]): number {
  const i = lines.findIndex((l) => l[0] === "+" || l[0] === "-");
  return i >= 0 ? (lineFor(lines, i) ?? 1) : 1;
}

type Jump = (path: string, line: number) => void;

/** Whether a result is shown in full. Kept by result, because a row that is scrolled far away leaves the page. */
const fulls = new WeakMap<object, Signal<boolean>>();
function fullOf(of: object): Signal<boolean> {
  const s = fulls.get(of) ?? createSignal(false);
  fulls.set(of, s);
  return s;
}
/** A closed card shows about 11 lines, so it draws the first 40 and not all of a long file. */
const drawn = <T,>(of: object, list: T[]): T[] => (list.length > 40 && !fullOf(of)[0]() ? list.slice(0, 40) : list);

function Card(props: { head: JSX.Element; lines: number; children?: JSX.Element; /** Pictures above the text. */ pics?: JSX.Element; copy?: { text: string; label: string }; /** The result it shows. */ of?: object }): JSX.Element {
  const [full, setFull] = props.of ? fullOf(props.of) : createSignal(false);
  // A few long lines (a subagent's text, a long result) pass the height cap as surely as many
  // short ones, so the rendered height counts too.
  const [clipped, setClipped] = createSignal(false);
  let body!: HTMLDivElement;
  onMount(() => {
    const ro = new ResizeObserver(() => {
      if (!full()) setClipped(body.scrollHeight > body.clientHeight + 1);
    });
    ro.observe(body);
    onCleanup(() => ro.disconnect());
  });
  const long = () => props.lines > 12 || clipped();
  return (
    <div class="tdet" classList={{ full: full() }}>
      <div class="dh">
        {props.head}
        <Show when={props.copy?.text}>
          <CopyButton text={props.copy!.text} label={props.copy!.label} />
        </Show>
      </div>
      {props.pics}
      <div class="db" ref={body} classList={{ long: long() }}>
        {props.children}
      </div>
      <Show when={long()}>
        <button
          class="more"
          onClick={(e) => {
            e.stopPropagation();
            setFull(!full());
          }}
        >
          {full() ? t("show less") : props.lines > 12 ? t("show all {n} lines", { n: props.lines }) : t("show all")}
        </button>
      </Show>
    </div>
  );
}

const PathLink = (p: { path: string; line: number; jump: Jump }) => (
  <button
    class="plk"
    data-tip={t("open in the editor")}
    onClick={(e) => {
      e.stopPropagation();
      p.jump(p.path, p.line);
    }}
  >
    {p.path}
  </button>
);

/** The note on a write over a file the card cannot show. */
export function replacesText(r: NonNullable<Extract<StepDetail, { kind: "diff" }>["replaces"]>): string {
  const size = r.bytes >= 1024 * 1024 ? `${(r.bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(r.bytes / 1024))} KB`;
  const why = { binary: t("a binary file"), large: t("over 2 MB"), encoding: t("not UTF-8 text"), unreadable: t("could not be read") }[r.why];
  return t("Replaces an existing file ({size}, {why}) that cannot be shown here.", { size, why });
}

export function DiffCard(props: { d: Extract<StepDetail, { kind: "diff" }>; verb: string; jump: Jump }): JSX.Element {
  const d = () => props.d;
  return (
    <Card
      of={props.d}
      lines={d().lines.length}
      head={
        <>
          <b>{props.verb}</b>
          <PathLink path={d().path} line={firstChange(d().lines)} jump={props.jump} />
          <span class="st2">
            <Show when={d().added}>
              <span class="a">{t("{n} added", { n: d().added })}</span>
            </Show>
            {d().added && d().removed ? ", " : ""}
            <Show when={d().removed}>
              <span class="d">{t("{n} removed", { n: d().removed })}</span>
            </Show>
            {!d().added && !d().removed ? t("no change") : ""}
          </span>
        </>
      }
    >
      <Show when={d().replaces}>{(r) => <div class="dl2 h">{replacesText(r())}</div>}</Show>
      <For each={drawn(d(), d().lines)}>
        {(l, i) => {
          const ln = lineFor(d().lines, i());
          return (
            <div
              class={`dl2 ${l[0] === "+" ? "a" : l[0] === "-" ? "d" : l[0] === "@" ? "h" : ""}`}
              classList={{ go: ln !== null }}
              data-tip={ln !== null ? t("open {file} at line {line}", { file: d().path.split("/").pop() ?? "", line: String(ln) }) : undefined}
              onClick={(e) => {
                if (ln === null) return;
                e.stopPropagation();
                props.jump(d().path, ln);
              }}
            >
              <span class="n">{l[0] === "@" ? "" : (l[2] ?? l[1] ?? "")}</span>
              <span class="s">{l[0] === "@" ? "" : l[0] === "-" ? "−" : l[0]}</span>
              <span class="x" innerHTML={l[0] === "@" ? esc(l[3]) : hl(l[3])} />
            </div>
          );
        }}
      </For>
    </Card>
  );
}

/** Pictures from a tool. */
const Pictures = (p: { pics?: string[]; name: string; links?: LinkHost }) => <For each={p.pics}>{(f) => <StepPicture name={p.name} load={() => imageUrl(f)} open={p.links?.large} />}</For>;

/** Pictures the agent read. Falls back to the file on disk. */
function PictureCard(props: { d: Extract<StepDetail, { kind: "read" }>; links?: LinkHost }): JSX.Element {
  const path = () => props.d.path;
  const root = () => props.links?.root();
  const file = async () => (isAbsPath(path()) ? imageApi.show(path()) : root() ? imageApi.show(absOf(root()!, path())) : "");
  return (
    <Card
      lines={0}
      pics={<For each={props.d.pics ?? [""]}>{(kept) => <StepPicture name={path().split("/").pop()!} load={async () => (kept && (await imageUrl(kept))) || file()} open={props.links?.large} />}</For>}
      head={
        <>
          <b>{t("Picture")}</b>
          <button type="button" class="plk" data-tip={path()} onClick={() => props.links?.reveal(isAbsPath(path()) ? path() : absOf(root() ?? "", path()))}>
            {path()}
          </button>
        </>
      }
    />
  );
}

export function DetailCard(props: { d: StepDetail; kind: string; jump: Jump; links?: LinkHost; /** Opens the map at a file. */ openMap?: (path: string) => void }): JSX.Element {
  return (
    <Switch>
      <Match when={isPicture(props.d) && (props.d as Extract<StepDetail, { kind: "read" }>)}>{(d) => <PictureCard d={d()} links={props.links} />}</Match>
      <Match when={props.d.kind === "diff" && (props.d as Extract<StepDetail, { kind: "diff" }>)}>
        {(d) => <DiffCard d={d()} verb={props.kind === "write" || d().created ? t("Write") : t("Edit")} jump={props.jump} />}
      </Match>
      <Match when={props.d.kind === "read" && (props.d as Extract<StepDetail, { kind: "read" }>)}>
        {(d) => (
          <Card
            of={props.d}
            lines={d().lines.length}
            copy={{ text: d().lines.join("\n"), label: t("Copy output") }}
            head={
              <>
                <b>{t("Read")}</b>
                <PathLink path={d().path} line={d().start} jump={props.jump} />
                <span class="st2">{d().lines.length ? t("lines {from}–{to}", { from: String(d().start), to: String(d().start + d().lines.length - 1) }) : t("empty")}</span>
              </>
            }
          >
            <For each={drawn(d(), d().lines)}>
              {(x, i) => (
                <div
                  class="dl2 go"
                  data-tip={t("open at line {line}", { line: String(d().start + i()) })}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.jump(d().path, d().start + i());
                  }}
                >
                  <span class="n">{d().start + i()}</span>
                  <span class="s" />
                  <span class="x" innerHTML={hl(x)} />
                </div>
              )}
            </For>
          </Card>
        )}
      </Match>
      <Match when={props.d.kind === "grep" && (props.d as Extract<StepDetail, { kind: "grep" }>)}>
        {(d) => (
          <Card
            of={props.d}
            lines={d().matches.length}
            copy={{ text: d().matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join("\n"), label: t("Copy output") }}
            head={
              <>
                <b>{t("Search")}</b>
                <span class="pt">{d().pattern}</span>
                <span class="st2">{t(d().truncated ? "{n}+ matches" : "{n} matches", { n: d().matches.length })}</span>
              </>
            }
          >
            <Show when={d().matches.length} fallback={<div class="txt">{t("No matches in the project.")}</div>}>
              <For each={drawn(d(), d().matches)}>
                {(m) => (
                  <div
                    class="dl2 go"
                    data-tip={t("open {file} at line {line}", { file: m.path, line: String(m.line) })}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.jump(m.path, m.line);
                    }}
                  >
                    <span class="n">{m.line}</span>
                    <span class="s" />
                    <span class="x">
                      <span class="lk2">{m.path}</span>
                      {"  "}
                      <span innerHTML={hl(m.text.trim())} />
                    </span>
                  </div>
                )}
              </For>
            </Show>
          </Card>
        )}
      </Match>
      <Match when={props.d.kind === "glob" && (props.d as Extract<StepDetail, { kind: "glob" }>)}>
        {(d) => (
          <Card
            of={props.d}
            lines={d().paths.length}
            copy={{ text: d().paths.join("\n"), label: t("Copy output") }}
            head={
              <>
                <b>{t("Files")}</b>
                <span class="pt">{d().pattern}</span>
                <span class="st2">{t("{n} files", { n: d().paths.length })}</span>
              </>
            }
          >
            <For each={drawn(d(), d().paths)}>
              {(p) => (
                <div
                  class="dl2 go"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.jump(p, 1);
                  }}
                >
                  <span class="n" />
                  <span class="s" />
                  <span class="x">{p}</span>
                </div>
              )}
            </For>
          </Card>
        )}
      </Match>
      <Match when={props.d.kind === "run" && (props.d as Extract<StepDetail, { kind: "run" }>)}>
        {(d) => (
          <Card
            of={props.d}
            lines={Math.max(1, d().output.split("\n").length)}
            head={
              <>
                <b>{t("Command")}</b>
                <span class="pt">{d().command}</span>
                <Show when={d().code !== null}>
                  <span class="st2" classList={{ a: d().code === 0, d: d().code !== 0 }}>
                    {t("exit {code}", { code: String(d().code) })}
                  </span>
                </Show>
              </>
            }
          >
            <div class="io2">
              <b>IN</b>
              <span>{d().command}</span>
              <CopyButton text={d().command} label={t("Copy command")} />
            </div>
            <Show when={d().output || d().code !== null}>
              <div class="io2">
                <b>OUT</b>
                <span innerHTML={d().output ? withLinks(d().output) : esc(t("(no output)"))} />
                <Show when={d().output}>
                  <CopyButton text={d().output} label={t("Copy output")} />
                </Show>
              </div>
            </Show>
          </Card>
        )}
      </Match>
      <Match when={props.d.kind === "text" && (props.d as Extract<StepDetail, { kind: "text" }>)}>
        {(d) => (
          <Card
            of={props.d}
            lines={1}
            pics={<Pictures pics={d().pics} name={t("picture")} links={props.links} />}
            head={
              <>
                <b>{t(props.kind === "agent" ? "Subagent" : props.kind === "skill" ? "Skill" : props.kind === "map" ? "Project map" : "Result")}</b>
                <Show when={props.kind === "map" && props.openMap && toldIn(d().text)[0]}>
                  {(first) => (
                    <button
                      class="ptog st2"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.openMap?.(first());
                      }}
                    >
                      {t("show on the map")}
                    </button>
                  )}
                </Show>
              </>
            }
          >
            <Show when={d().text || !d().pics}>
              {/* Subagents write Markdown. */}
              <div class="txt" classList={{ md: props.kind === "agent" }}>
                <div innerHTML={!d().text ? esc(t("Done.")) : props.kind === "agent" ? renderMarkdown(d().text) : withLinks(d().text)} />
                <Show when={d().text}>
                  <CopyButton text={d().text} label={t("Copy output")} />
                </Show>
              </div>
            </Show>
          </Card>
        )}
      </Match>
    </Switch>
  );
}

/** Copies `text` as it is, from a step card (lib/copycode.ts). */
function CopyButton(props: { text: string; label: string }): JSX.Element {
  return (
    <button
      type="button"
      class="cpy"
      aria-label={props.label}
      onClick={(e) => {
        e.stopPropagation();
        void copyFrom(e.currentTarget, props.text);
      }}
    >
      {t("copy")}
    </button>
  );
}

/** What a subagent was asked, then what it wrote and did, oldest first. `running`: its agent step is still going. */
export function SubLogCard(props: { name: string; log: SubLine[]; running: boolean; prompt?: string }): JSX.Element {
  // The task opens with the card until the subagent has something to show.
  const [asked, setAsked] = createSignal(!props.log.length);
  return (
    <Card
      lines={props.log.length}
      head={
        <>
          <b>{t("Subagent")}</b>
          <span class="pt">{props.name}</span>
          <Show when={props.prompt}>
            <button
              class="ptog"
              aria-pressed={asked()}
              data-tip={t("what the main agent asked it to do")}
              onClick={(e) => {
                e.stopPropagation();
                setAsked(!asked());
              }}
            >
              {t("prompt")}
            </button>
          </Show>
          <Show when={props.running}>
            <span class="st2">{t("working")}</span>
          </Show>
        </>
      }
    >
      <Show when={asked() && props.prompt}>
        <div class="subpr md">
          <b>{t("prompt")}</b>
          <div innerHTML={renderMarkdown(props.prompt!)} />
        </div>
      </Show>
      <Show when={props.log.length} fallback={<div class="txt">{t("The subagent has not written anything yet.")}</div>}>
        <For each={props.log}>
          {(l) =>
            l.k === "text" ? (
              <div class="subtx md" innerHTML={renderMarkdown(l.text)} />
            ) : (
              <div class="subst">
                <span class="v">{t(l.kind)}</span>
                <span class="p" data-tip={l.target}>
                  {stepTarget(l.kind, l.target)}
                </span>
                <span class="m" classList={{ no: l.state === "fail" }}>
                  {l.state === "run" ? (props.running ? "…" : stepMeta("not finished")) : stepMeta(l.meta)}
                </span>
              </div>
            )
          }
        </For>
      </Show>
    </Card>
  );
}

/** Inline `code` in card titles. */
/** The sidecar writes approval titles in English; the known shapes are shown in the UI language. */
const TITLE_SHAPES: [RegExp, string][] = [
  [/^NovaCode wants to edit `([^`]+)`$/, "NovaCode wants to edit {x}"],
  [/^NovaCode wants to create `([^`]+)`$/, "NovaCode wants to create {x}"],
  [/^NovaCode wants to run `([^`]+)`$/, "NovaCode wants to run {x}"],
  [/^NovaCode wants to read `([^`]+)`$/, "NovaCode wants to read {x}"],
  [/^NovaCode wants to connect to `([^`]+)`$/, "NovaCode wants to connect to {x}"],
  [/^NovaCode wants to use `([^`]+)` from the (.+) MCP server$/, "NovaCode wants to use {x} from the {y} MCP server"],
  [/^NovaCode wants to start the dev server: `([^`]+)`$/, "NovaCode wants to start the dev server: {x}"],
  [/^NovaCode wants to use (.+)$/, "NovaCode wants to use {x}"],
];
export function localTitle(title: string): string {
  for (const [re, key] of TITLE_SHAPES) {
    const m = re.exec(title);
    if (m) return t(key, { x: "\u0000" + m[1] + "\u0001", y: m[2] ?? "" });
  }
  return title;
}
/** One line of agent text with code and bold, without links. */
const inline = (s: string) => esc(s).replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, (_, code?: string, bold?: string) => (code ? `<code>${code}</code>` : `<b>${bold}</b>`));
const titleHtml = (s: string) => {
  const l = localTitle(s);
  // Placeholders are marked so the file or command shows as code in any language.
  return l === s ? inline(s) : esc(l).replace(/\u0000([^\u0001]*)\u0001/g, "<code>$1</code>");
};

export function ApprovalCard(props: { title: string; tool: "edit" | "command" | "mcp"; detail?: StepDetail; jump: Jump; onDecide: (d: Decision) => void }): JSX.Element {
  let first!: HTMLButtonElement;
  // Someone typing (the composer) keeps the keyboard; Tab still reaches the buttons.
  onMount(() => {
    const active = document.activeElement;
    const typing = active instanceof HTMLElement && (active.isContentEditable || active.matches("input, textarea, select"));
    if (!typing) first?.focus({ preventScroll: true });
  });
  const since = performance.now();
  /** A key held down, or meant for what was there just before the card, allows nothing. */
  const notMeant = (e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.repeat || performance.now() - since < 700) && e.preventDefault();
  return (
    <div class="approve" data-wait="" role="group" aria-label={t("approval needed")} onKeyDown={notMeant}>
      <div class="q" innerHTML={titleHtml(props.title)} />
      <Show when={props.detail && props.detail.kind === "diff"}>
        <div class="apdiff">
          <DetailCard d={props.detail!} kind="edit" jump={props.jump} />
        </div>
      </Show>
      <Show when={props.detail && props.detail.kind === "text"}>
        <div class="apwrap">
          <pre class="apargs">{(props.detail as { text: string }).text}</pre>
          <CopyButton text={(props.detail as { text: string }).text} label={t("Copy command")} />
        </div>
      </Show>
      <div class="acts">
        <button ref={first} class="btn pri" onClick={() => props.onDecide("once")}>
          {t("allow once")}
        </button>
        <button class="btn" onClick={() => props.onDecide("always")} data-tip={props.tool === "command" ? t("this exact command runs without asking until the chat is cleared") : t("edits apply without asking until the chat is cleared")}>
          {t("always for this session")}
        </button>
        <Show when={props.tool !== "mcp"}>
          <button class="btn" onClick={() => props.onDecide("project")} data-tip={props.tool === "command" ? t("this exact command runs without asking in this project, in every session") : t("edits apply without asking in this project, in every session")}>
            {t("always in this project")}
          </button>
        </Show>
        <button class="btn" onClick={() => props.onDecide("deny")}>
          {t("deny")}
        </button>
      </div>
    </div>
  );
}

function newDraft() {
  const [own, setOwn] = createSignal(false);
  const [text, setText] = createSignal("");
  const [picked, setPicked] = createSignal<string[]>([]);
  return { own, setOwn, text, setText, picked, setPicked };
}
/** What was picked and typed for an open question. It stays when its card leaves the page. */
const drafts = new WeakMap<object, ReturnType<typeof newDraft>>();
function draftOf(question: object) {
  const d = drafts.get(question) ?? newDraft();
  drafts.set(question, d);
  return d;
}

export function QuestionCard(props: { question: string; options: QuestionOption[]; multi?: boolean; done: boolean; answer?: string | null; expired?: boolean; onAnswer: (a: Answer | null) => void }): JSX.Element {
  // Each question has its own list of options, so a new one starts with nothing picked or typed.
  const draft = createMemo(() => draftOf(props.options));
  const own = () => draft().own();
  const text = () => draft().text();
  const picked = () => draft().picked();
  const toggle = (label: string) => draft().setPicked(picked().includes(label) ? picked().filter((l) => l !== label) : [...picked(), label]);
  // The option whose preview shows.
  const [at, setAt] = createSignal(0);
  const previews = () => props.options.some((o) => o.preview);
  createEffect(on(() => props.question, () => setAt(0), { defer: true }));
  // In the options' order, whatever order they were clicked in.
  const picks = () => props.options.map((o) => o.label).filter((l) => picked().includes(l));
  const sendPicked = () => props.onAnswer({ picks: picks(), text: "" });
  let input!: HTMLInputElement;
  // Ticked options go with the own answer too.
  const sendOwn = () => {
    const v = text().trim();
    if (!v) {
      input.placeholder = t("Type an answer first");
      input.focus();
      return;
    }
    props.onAnswer({ picks: props.multi ? picks() : [], text: v });
  };
  return (
    <div class="ask" classList={{ expired: !!props.expired, wide: previews() && !props.done }} data-wait={props.done ? undefined : ""} role="group" aria-label={t("question from the agent")}>
      <div class="q md" style={props.done ? { "margin-bottom": "4px" } : undefined} innerHTML={renderMarkdown(props.question)} />
      <Show
        when={!props.done}
        fallback={
          <div class="ans">
            {props.expired ? (
              t("This question expired: NovaCode closed before you answered. Send a message to go on.")
            ) : props.answer === null || props.answer === undefined ? (
              t("You declined; NovaCode picks the most common choice and says which.")
            ) : (
              <>
                {t("You answered:")} <b>{props.answer}</b>
              </>
            )}
          </div>
        }
      >
        <div class="askb" classList={{ two: previews() }}>
          <div class="opts">
            <For each={props.options}>
              {(o, i) => (
                <button
                  class="opt2"
                  classList={{ at: previews() && at() === i() }}
                  aria-pressed={props.multi ? picked().includes(o.label) : undefined}
                  onMouseEnter={() => setAt(i())}
                  onFocus={() => setAt(i())}
                  onClick={() => (props.multi ? toggle(o.label) : props.onAnswer({ picks: [o.label], text: "" }))}
                >
                  <span innerHTML={inline(optionName(o))} />
                  <Show when={isRecommended(o)}>
                    <span class="k">{t("recommended")}</span>
                  </Show>
                  <Show when={o.description}>
                    <span class="od" innerHTML={inline(o.description!)} />
                  </Show>
                </button>
              )}
            </For>
            <button
              class="opt2"
              onClick={() => {
                draft().setOwn(true);
                queueMicrotask(() => input?.focus());
              }}
            >
              {t("Write my own answer")}
            </button>
          </div>
          <Show when={previews()}>
            {/* All previews share one place, so the card keeps its height. */}
            <div class="pvs" role="group" aria-label={t("preview")}>
              <For each={props.options}>
                {(o, i) => (
                  <Show when={o.preview} fallback={<div class="pv none" classList={{ on: at() === i() }}>{t("No preview for this one.")}</div>}>
                    <div class="pv md" classList={{ on: at() === i() }} innerHTML={previewHtml(o.preview!)} />
                  </Show>
                )}
              </For>
            </div>
          </Show>
        </div>
        <Show when={props.multi}>
          <div class="pick">
            <button class="btn pri" disabled={!picked().length} onClick={sendPicked}>
              {t("send selected")}
            </button>
            <span>{t("Pick one or more, then send.")}</span>
          </div>
        </Show>
        <Show when={own()}>
          <div class="own">
            <input
              ref={input}
              class="sin"
              placeholder={t("Your answer")}
              aria-label={t("your answer")}
              value={text()}
              onInput={(e) => draft().setText(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && sendOwn()}
            />
            <button class="btn pri" onClick={sendOwn}>
              {t("send answer")}
            </button>
          </div>
        </Show>
        <button class="lnk" onClick={() => props.onAnswer(null)}>
          {t("decline to answer")}
        </button>
      </Show>
    </div>
  );
}

/** A file NovaCode drafted itself (/init): the diff, then Approve writes it or Discard drops it. */
export function ProposalCard(props: { path: string; detail: StepDetail; state: "open" | "written" | "discarded"; error?: string; jump: Jump; onDecide: (approve: boolean) => void }): JSX.Element {
  return (
    <div class="approve" data-wait={props.state === "open" ? "" : undefined} role="group" aria-label={t("new file to approve")}>
      <div class="q" innerHTML={esc(t("NovaCode drafted {x} from this repo", { x: "\u0000" })).replace("\u0000", `<code>${esc(props.path)}</code>`)} />
      <div class="apdiff">
        <DetailCard d={props.detail} kind="write" jump={props.jump} />
      </div>
      <Show when={props.error}>
        <p class="d" role="alert">
          {t(props.error!)}
        </p>
      </Show>
      <Show
        when={props.state === "open"}
        fallback={<div class="d">{props.state === "written" ? t("Written to {path}.", { path: props.path }) : t("Discarded.")}</div>}
      >
        <div class="acts">
          <button class="btn pri" onClick={() => props.onDecide(true)}>
            {t("approve")}
          </button>
          <button class="btn" onClick={() => props.onDecide(false)}>
            {t("discard")}
          </button>
        </div>
      </Show>
    </div>
  );
}

// Tool step rows and the cards they expand into (DESIGN.md "Tool steps in the
// chat"): diff cards for edits and writes, read, search, file list and command
// cards, plus the approval and question cards. Clicking a diff line, read line,
// match or card path opens the real file at that line.

import { For, Match, Show, Switch, createSignal, onMount, type JSX } from "solid-js";
import type { DiffLine, QuestionOption, StepDetail } from "../../../sidecar/protocol.ts";
import type { Decision } from "../../lib/thread";
import { esc } from "../../lib/markdown";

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

function Card(props: { head: JSX.Element; lines: number; children: JSX.Element }): JSX.Element {
  const [full, setFull] = createSignal(false);
  const long = () => props.lines > 12;
  return (
    <div class="tdet" classList={{ full: full() }}>
      <div class="dh">{props.head}</div>
      <div class="db" classList={{ long: long() }}>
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
          {full() ? "show less" : `show all ${props.lines} lines`}
        </button>
      </Show>
    </div>
  );
}

const PathLink = (p: { path: string; line: number; jump: Jump }) => (
  <button
    class="plk"
    title="open in the editor"
    onClick={(e) => {
      e.stopPropagation();
      p.jump(p.path, p.line);
    }}
  >
    {p.path}
  </button>
);

export function DiffCard(props: { d: Extract<StepDetail, { kind: "diff" }>; verb: string; jump: Jump }): JSX.Element {
  const d = () => props.d;
  return (
    <Card
      lines={d().lines.length}
      head={
        <>
          <b>{props.verb}</b>
          <PathLink path={d().path} line={firstChange(d().lines)} jump={props.jump} />
          <span class="st2">
            <Show when={d().added}>
              <span class="a">{d().added} added</span>
            </Show>
            {d().added && d().removed ? ", " : ""}
            <Show when={d().removed}>
              <span class="d">{d().removed} removed</span>
            </Show>
            {!d().added && !d().removed ? "no change" : ""}
          </span>
        </>
      }
    >
      <For each={d().lines}>
        {(l, i) => {
          const ln = lineFor(d().lines, i());
          return (
            <div
              class={`dl2 ${l[0] === "+" ? "a" : l[0] === "-" ? "d" : l[0] === "@" ? "h" : ""}`}
              classList={{ go: ln !== null }}
              title={ln !== null ? `open ${d().path.split("/").pop()} at line ${ln}` : undefined}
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

export function DetailCard(props: { d: StepDetail; kind: string; jump: Jump }): JSX.Element {
  return (
    <Switch>
      <Match when={props.d.kind === "diff" && (props.d as Extract<StepDetail, { kind: "diff" }>)}>
        {(d) => <DiffCard d={d()} verb={props.kind === "write" || d().created ? "Write" : "Edit"} jump={props.jump} />}
      </Match>
      <Match when={props.d.kind === "read" && (props.d as Extract<StepDetail, { kind: "read" }>)}>
        {(d) => (
          <Card
            lines={d().lines.length}
            head={
              <>
                <b>Read</b>
                <PathLink path={d().path} line={d().start} jump={props.jump} />
                <span class="st2">{d().lines.length ? `lines ${d().start}–${d().start + d().lines.length - 1}` : "empty"}</span>
              </>
            }
          >
            <For each={d().lines}>
              {(x, i) => (
                <div
                  class="dl2 go"
                  title={`open at line ${d().start + i()}`}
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
            lines={d().matches.length}
            head={
              <>
                <b>Search</b>
                <span class="pt">{d().pattern}</span>
                <span class="st2">
                  {d().matches.length}
                  {d().truncated ? "+" : ""} matches
                </span>
              </>
            }
          >
            <Show when={d().matches.length} fallback={<div class="txt">No matches in the project.</div>}>
              <For each={d().matches}>
                {(m) => (
                  <div
                    class="dl2 go"
                    title={`open ${m.path} at line ${m.line}`}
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
            lines={d().paths.length}
            head={
              <>
                <b>Files</b>
                <span class="pt">{d().pattern}</span>
                <span class="st2">{d().paths.length} files</span>
              </>
            }
          >
            <For each={d().paths}>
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
            lines={Math.max(1, d().output.split("\n").length)}
            head={
              <>
                <b>Command</b>
                <span class="pt">{d().command}</span>
                <Show when={d().code !== null}>
                  <span class="st2" classList={{ a: d().code === 0, d: d().code !== 0 }}>
                    exit {d().code}
                  </span>
                </Show>
              </>
            }
          >
            <div class="io2">
              <b>IN</b>
              <span>{d().command}</span>
            </div>
            <Show when={d().output || d().code !== null}>
              <div class="io2">
                <b>OUT</b>
                <span>{d().output || "(no output)"}</span>
              </div>
            </Show>
          </Card>
        )}
      </Match>
      <Match when={props.d.kind === "text" && (props.d as Extract<StepDetail, { kind: "text" }>)}>
        {(d) => (
          <Card lines={1} head={<b>{props.kind === "agent" ? "Subagent" : props.kind === "skill" ? "Skill" : "Result"}</b>}>
            <div class="txt">{d().text || "Done."}</div>
          </Card>
        )}
      </Match>
    </Switch>
  );
}

/** Inline `code` in card titles. */
const titleHtml = (t: string) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>");

export function ApprovalCard(props: { title: string; tool: "edit" | "command" | "mcp"; detail?: StepDetail; jump: Jump; onDecide: (d: Decision) => void }): JSX.Element {
  let first!: HTMLButtonElement;
  onMount(() => first?.focus({ preventScroll: true }));
  return (
    <div class="approve" role="group" aria-label="approval needed">
      <div class="q" innerHTML={titleHtml(props.title)} />
      <Show when={props.detail && props.detail.kind === "diff"}>
        <div class="apdiff">
          <DetailCard d={props.detail!} kind="edit" jump={props.jump} />
        </div>
      </Show>
      <Show when={props.detail && props.detail.kind === "text"}>
        <pre class="apargs">{(props.detail as { text: string }).text}</pre>
      </Show>
      <div class="acts">
        <button ref={first} class="btn pri" onClick={() => props.onDecide("once")}>
          allow once
        </button>
        <button class="btn" onClick={() => props.onDecide("always")} title={props.tool === "command" ? "this exact command runs without asking until the chat is cleared" : "edits apply without asking until the chat is cleared"}>
          always for this session
        </button>
        <Show when={props.tool !== "mcp"}>
          <button class="btn" onClick={() => props.onDecide("project")} title={props.tool === "command" ? "this exact command runs without asking in this project, in every session" : "edits apply without asking in this project, in every session"}>
            always in this project
          </button>
        </Show>
        <button class="btn" onClick={() => props.onDecide("deny")}>
          deny
        </button>
      </div>
    </div>
  );
}

export function QuestionCard(props: { question: string; options: QuestionOption[]; done: boolean; answer?: string | null; onAnswer: (a: string | null) => void }): JSX.Element {
  const [own, setOwn] = createSignal(false);
  const [text, setText] = createSignal("");
  let input!: HTMLInputElement;
  const sendOwn = () => {
    const v = text().trim();
    if (!v) {
      input.placeholder = "Type an answer first";
      input.focus();
      return;
    }
    props.onAnswer(v);
  };
  return (
    <div class="ask" role="group" aria-label="question from the agent">
      <div class="q" style={props.done ? { "margin-bottom": "4px" } : undefined}>
        {props.question}
      </div>
      <Show
        when={!props.done}
        fallback={
          <div class="ans">
            {props.answer === null || props.answer === undefined ? (
              "You declined; NovaCode picks the most common choice and says which."
            ) : (
              <>
                You answered: <b>{props.answer}</b>
              </>
            )}
          </div>
        }
      >
        <div class="opts">
          <For each={props.options}>
            {(o) => (
              <button class="opt2" onClick={() => props.onAnswer(o.label)} title={o.description}>
                {o.label}
                <Show when={o.recommended}>
                  <span class="k">recommended</span>
                </Show>
                <Show when={o.description}>
                  <span class="od">{o.description}</span>
                </Show>
              </button>
            )}
          </For>
          <button
            class="opt2"
            onClick={() => {
              setOwn(true);
              queueMicrotask(() => input?.focus());
            }}
          >
            Write my own answer
          </button>
        </div>
        <Show when={own()}>
          <div class="own">
            <input
              ref={input}
              class="sin"
              placeholder="Your answer"
              aria-label="your answer"
              value={text()}
              onInput={(e) => setText(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && sendOwn()}
            />
            <button class="btn pri" onClick={sendOwn}>
              send answer
            </button>
          </div>
        </Show>
        <button class="lnk" onClick={() => props.onAnswer(null)}>
          decline to answer
        </button>
      </Show>
    </div>
  );
}

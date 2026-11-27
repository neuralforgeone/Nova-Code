// The multi-run compare view: every run side by side with its diff, test
// result, tokens and time. "keep" makes one run the session (the others are
// discarded after one confirm); "fusion review" has a chosen model merge the
// diffs into one more run, with its reasoning.

import { For, Show, createMemo, createResource, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { renderMarkdown } from "../lib/markdown";
import type { RunView } from "../lib/multirun";
import type { AppState } from "../state";
import { modelOptions } from "./AgentsSettings";
import { StatusLine } from "./chat/StatusLine";

const fmtMs = (ms: number) => (ms <= 0 ? "—" : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const fmtTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function DiffText(props: { text: string }): JSX.Element {
  const lines = () => props.text.split("\n").slice(0, 600);
  return (
    <pre class="rdiff" aria-label="diff">
      <For each={lines()} fallback={<span class="h">no changes</span>}>
        {(l) => (
          <>
            <span classList={{ a: l.startsWith("+") && !l.startsWith("+++"), r: l.startsWith("-") && !l.startsWith("---"), h: l.startsWith("@@") || l.startsWith("diff ") || l.startsWith("+++") || l.startsWith("---") || l.startsWith("index ") }}>{l}</span>
            {"\n"}
          </>
        )}
      </For>
    </pre>
  );
}

function RunCol(props: { app: AppState; r: RunView; picked: boolean; canKeep: boolean; onKeep: () => void }): JSX.Element {
  const app = props.app;
  const r = () => props.r;
  // The diff loads once the run is done (and again when it finishes later).
  const [diff] = createResource(
    () => (r().running ? null : `${r().meta.id}|${r().meta.updatedAt}`),
    async () => (r().meta.worktree ? await app.multi.diffOf(r().meta).catch((e) => `could not read the diff: ${e}`) : ""),
  );
  const why = () => {
    if (!r().meta.fusion) return "";
    const t = [...(r().chat?.thread().items ?? [])].reverse().find((i) => i.k === "text") as { text: string } | undefined;
    return t?.text ?? "";
  };
  const state = () => (r().running ? (r().chat?.thread().status?.kind === "approve" || r().chat?.thread().status?.kind === "ask" ? "waiting for you" : "running") : r().failed ? "failed" : r().meta.last === "stopped" ? "stopped" : "done");
  return (
    <section class="rcol" classList={{ fu: !!r().meta.fusion }} aria-label={`${r().label} ${r().model}`}>
      <header>
        <b>{r().label}</b>
        <span>{r().model}</span>
        <span class="pst" classList={{ wait: r().running, bad: r().failed, ok: state() === "done" }}>
          {state()}
        </span>
      </header>
      <div class="rstats">
        <span>branch</span>
        <b title={r().meta.branch ?? ""}>{r().meta.branch ?? "making the worktree…"}</b>
        <span>changes</span>
        <b>
          <span class="ok">+{r().meta.changes.added}</span> <span class="bad">−{r().meta.changes.removed}</span>
        </b>
        <span>tests</span>
        <Show when={r().test} fallback={<b>{r().running ? "not yet" : "not run"}</b>}>
          {(t) => (
            <b classList={{ ok: t().ok, bad: !t().ok }} title={t().command}>
              {t().ok ? "pass" : "fail"} · {t().meta}
            </b>
          )}
        </Show>
        <span>tokens</span>
        <b>{fmtTok(r().tokens)}</b>
        <span>time</span>
        <b>{fmtMs(r().ms)}</b>
      </div>
      <Show when={why()}>
        <div class="rwhy md" innerHTML={renderMarkdown(why())} />
      </Show>
      <Show when={!r().running} fallback={<pre class="rdiff"><span class="h">the diff shows when the run is done</span></pre>}>
        <DiffText text={diff() ?? ""} />
      </Show>
      <footer>
        <button class="btn" onClick={() => void app.sessions.open(r().meta.id)}>
          open the thread
        </button>
        <button class="btn pri" disabled={!props.canKeep || r().running} title={r().running ? "wait for it to finish" : ""} onClick={props.onKeep}>
          keep {r().label.split(" ")[0]}
        </button>
      </footer>
    </section>
  );
}

export function RunsPanel(props: { app: AppState; parentId: string }): JSX.Element {
  const app = props.app;
  const meta = () => app.sessions.meta(props.parentId);
  const runs = () => app.multi.runs(props.parentId);
  const going = createMemo(() => runs().filter((r) => r.running));
  const [fuseModel, setFuseModel] = createSignal("");
  const models = () => modelOptions(app);
  const since = performance.now();
  const status = () => (going().length ? { kind: "multi" as const, target: going().map((r) => r.model).join(", "), since } : { kind: "pick" as const, target: "", since });
  const tokens = () => runs().reduce((a, r) => a + r.tokens, 0);
  const fusing = () => runs().some((r) => r.meta.fusion && r.running);
  // Side by side needs the room: the chat expands while the compare view shows.
  let expanded = false;
  onMount(() => {
    if (!app.chatFocus()) {
      app.setChatFocus(true);
      expanded = true;
    }
  });
  onCleanup(() => expanded && app.setChatFocus(false));
  return (
    <div class="runs" role="region" aria-label="compare runs">
      <div class="rhead">
        <h3>{meta()?.multi?.text}</h3>
        <span class="pst">
          {runs().length} runs · each in its own worktree from {meta()?.base ?? "main"}
        </span>
      </div>
      <div class="rgrid">
        <For each={runs()}>{(r) => <RunCol app={app} r={r} picked={false} canKeep={!going().length} onKeep={() => void app.multi.keep(props.parentId, r.meta.id)} />}</For>
      </div>
      <div class="rfuse">
        <b>fusion review</b>
        <span>a model reads every diff and writes one merged result as a new run, with its reasoning</span>
        <select class="sin" aria-label="fusion model" value={fuseModel()} onChange={(e) => setFuseModel(e.currentTarget.value)}>
          <option value="">pick a model</option>
          <For each={models()}>{(m) => <option value={`${m.ref.provider}|${m.ref.id}`}>{m.label}</option>}</For>
        </select>
        <button
          class="btn"
          disabled={!fuseModel() || !!going().length || fusing()}
          title={going().length ? "wait for the runs to finish" : ""}
          onClick={() => {
            const [provider, id] = fuseModel().split("|");
            void app.multi.fusion(props.parentId, { provider, id });
          }}
        >
          start fusion review
        </button>
      </div>
      <StatusLine status={status()} tokens={tokens()} mine={going().length > 0} />
    </div>
  );
}

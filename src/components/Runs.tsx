// The multi-run compare view: every run side by side. "keep" makes one run the
// session (the others are discarded after one confirm); "fusion review" has a chosen
// model merge the diffs into one more run.

import { For, Show, createMemo, createResource, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { renderMarkdown } from "../lib/markdown";
import type { RunView } from "../lib/multirun";
import type { AppState } from "../state";
import { modelOptions } from "./AgentsSettings";
import { Select } from "./Select";
import { StatusLine } from "./chat/StatusLine";
import { linkHost, textEvents } from "./chat/links";
import { fmtNumber, t, tn } from "../lib/i18n";
import { stepMeta } from "../lib/stepmeta";
import { errText } from "../lib/errtext";

const fmtMs = (ms: number) => (ms <= 0 ? "—" : ms < 60_000 ? t("{s} s", { s: Math.round(ms / 1000) }) : t("{m} min {s} s", { m: Math.floor(ms / 60_000), s: Math.round((ms % 60_000) / 1000) }));
const fmtTok = (n: number) => (n >= 1000 ? `${fmtNumber(n / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}k` : fmtNumber(n));

function DiffText(props: { text: string }): JSX.Element {
  const lines = () => props.text.split("\n").slice(0, 600);
  return (
    <pre class="rdiff" tabIndex={0} aria-label={t("diff")}>
      <For each={lines()} fallback={<span class="h">{t("no changes")}</span>}>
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
  const links = linkHost(app, () => r().meta.folder, () => r().chat?.files() ?? []);
  // The diff loads once the run is done (and again when it finishes later).
  const [diff] = createResource(
    () => (r().running ? null : `${r().meta.id}|${r().meta.updatedAt}`),
    async () => (r().meta.worktree ? await app.multi.diffOf(r().meta).catch((e) => t("could not read the diff: {err}", { err: errText(e) })) : ""),
  );
  const why = () => {
    if (!r().meta.fusion) return "";
    const last = [...(r().chat?.thread().items ?? [])].reverse().find((i) => i.k === "text") as { text: string } | undefined;
    return last?.text ?? "";
  };
  const state = () => (r().running ? (r().chat?.thread().status?.kind === "approve" || r().chat?.thread().status?.kind === "ask" ? "waiting for you" : "running") : r().failed ? "failed" : r().meta.last === "stopped" ? "stopped" : r().meta.last === "interrupted" ? "interrupted" : "done");
  return (
    <section class="rcol" classList={{ fu: !!r().meta.fusion }} aria-label={`${r().label} ${r().model}`}>
      <header>
        <b>{r().label}</b>
        <span>{r().model}</span>
        <span class="pst" classList={{ wait: r().running, bad: r().failed, ok: state() === "done" }}>
          {t(state())}
        </span>
      </header>
      <div class="rstats">
        <span>{t("branch")}</span>
        <b data-tip={r().meta.branch ?? ""}>{r().meta.branch ?? t("making the worktree…")}</b>
        <span>{t("changes")}</span>
        <b>
          <span class="ok">+{r().meta.changes.added}</span> <span class="bad">−{r().meta.changes.removed}</span>
        </b>
        <span>{t("tests")}</span>
        <Show when={r().test} fallback={<b>{r().running ? t("not yet") : t("not run")}</b>}>
          {(ts) => (
            <b classList={{ ok: ts().ok, bad: !ts().ok }} data-tip={ts().command}>
              {ts().ok ? t("pass") : t("fail")} · {stepMeta(ts().meta)}
            </b>
          )}
        </Show>
        <span>{t("tokens")}</span>
        <b>{fmtTok(r().tokens)}</b>
        <span>{t("time")}</span>
        <b>{fmtMs(r().ms)}</b>
      </div>
      <Show when={why()}>
        <div class="rwhy md" {...textEvents(links)} innerHTML={renderMarkdown(why())} />
      </Show>
      <Show when={!r().running} fallback={<pre class="rdiff"><span class="h">{t("the diff shows when the run is done")}</span></pre>}>
        <DiffText text={diff() ?? ""} />
      </Show>
      <footer>
        <Show when={!r().running && r().meta.last === "interrupted"}>
          <button class="btn pri" data-tip={t("NovaCode closed during this run; pick it up where it stopped")} onClick={() => void app.sessions.chatFor(r().meta.id).continueRun()}>
            {t("continue")}
          </button>
        </Show>
        <button class="btn" onClick={() => void app.sessions.open(r().meta.id)}>
          {t("open the thread")}
        </button>
        <button class="btn pri" disabled={!props.canKeep || r().running} data-tip={r().running ? t("wait for it to finish") : ""} onClick={props.onKeep}>
          {t("keep {run}", { run: r().label.split(" ")[0] })}
        </button>
      </footer>
    </section>
  );
}

export function RunsPanel(props: { app: AppState; parentId: string }): JSX.Element {
  const app = props.app;
  const meta = () => app.sessions.meta(props.parentId);
  const runs = createMemo(() => app.multi.runs(props.parentId));
  const going = createMemo(() => runs().filter((r) => r.running));
  const [fuseModel, setFuseModel] = createSignal("");
  const models = () => modelOptions(app);
  const since = performance.now();
  const waiting = createMemo(() => going().filter((r) => r.waiting));
  // Runs stopped on an approval or question come first: they need the user. The run
  // labels (r1, r2) stand in for the model names, which the run columns show in full.
  const status = () =>
    waiting().length
      ? { kind: "hold" as const, target: tn(waiting().length, "{n} run waits for you: {runs}", "{n} runs wait for you: {runs}", { runs: waiting().map((r) => r.label).join(", ") }), since }
      : going().length
        ? { kind: "multi" as const, target: going().map((r) => r.label).join(", "), since }
        : { kind: "pick" as const, target: "", since };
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
    <div class="runs" role="region" aria-label={t("compare runs")}>
      <div class="rhead">
        <h2 class="rtitle">{meta()?.multi?.text}</h2>
        <span class="pst">
          {t("{n} runs · each in its own worktree from {base}", { n: runs().length, base: meta()?.base ?? "main" })}
        </span>
      </div>
      <div class="rgrid">
        {/* By id: a new column for every word would read every diff again. */}
        <For each={runs().map((r) => r.meta.id)}>
          {(id) => {
            const r = createMemo<RunView>((was) => runs().find((x) => x.meta.id === id) ?? was!);
            return <RunCol app={app} r={r()} picked={false} canKeep={!going().length} onKeep={() => void app.multi.keep(props.parentId, id)} />;
          }}
        </For>
      </div>
      <div class="rfuse">
        <b>{t("fusion review")}</b>
        <span>{t("a model reads every diff and writes one merged result as a new run, with its reasoning")}</span>
        <Select aria-label={t("fusion model")} value={fuseModel()} onChange={setFuseModel} options={[{ value: "", label: t("pick a model") }, ...models().map((m) => ({ value: `${m.ref.provider}|${m.ref.id}`, label: m.label }))]} />
        <button
          class="btn"
          disabled={!fuseModel() || !!going().length || fusing()}
          data-tip={going().length ? t("wait for the runs to finish") : ""}
          onClick={() => {
            const [provider, id] = fuseModel().split("|");
            void app.multi.fusion(props.parentId, { provider, id });
          }}
        >
          {t("start fusion review")}
        </button>
      </div>
      <StatusLine
        status={status()}
        tokens={tokens()}
        mine={false}
        meta={waiting().length ? t("open a run to answer · {going} of {all} going · {tokens} tokens", { going: going().length, all: runs().length, tokens: fmtTok(tokens()) }) : going().length ? t("{going} of {all} going · {tokens} tokens · stop a run from its thread", { going: going().length, all: runs().length, tokens: fmtTok(tokens()) }) : t("runs took {time} · {tokens} tokens in all", { time: fmtMs(Math.max(0, ...runs().map((r) => r.ms))), tokens: fmtTok(tokens()) })}
      />
    </div>
  );
}

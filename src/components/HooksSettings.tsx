// Settings › Hooks: commands that run around the agent's work (session start,
// prompt submit, before tool, after tool, stop). A before-tool or
// prompt-submit hook that exits with code 2 blocks the call, and its message
// is the reason the agent sees. Output shows as a hook step in the thread.
// Hooks you add here are off until you turn them on. A project's
// .nova/hooks.json never runs until you trust its exact commands; a change
// asks again.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import { HOOK_EVENTS, type HookEvent } from "../../sidecar/protocol.ts";
import { folderName } from "../lib/paths";
import { trustText } from "../lib/power";
import { newCfgId, type HookCfg } from "../lib/powercfg";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

const EVENT_TEXT: Record<HookEvent, string> = {
  session_start: "session start",
  prompt_submit: "prompt submit",
  before_tool: "before tool",
  after_tool: "after tool",
  stop: "stop",
};

function HookForm(props: { app: AppState; hook?: HookCfg; onDone: () => void }): JSX.Element {
  const app = props.app;
  const h = props.hook;
  const [event, setEvent] = createSignal<HookEvent>(h?.event ?? "after_tool");
  const [matcher, setMatcher] = createSignal(h?.matcher ?? "");
  const [command, setCommand] = createSignal(h?.command ?? "");
  const [timeout, setTimeoutS] = createSignal(String(h?.timeout ?? 30));
  const [scope, setScope] = createSignal<"all" | "project">(h?.project ? "project" : "all");
  const project = () => app.projectRoot();
  const tool = () => event() === "before_tool" || event() === "after_tool";
  const save = () => {
    const p = app.power.power();
    if (!command().trim()) return toast("Add the command the hook runs");
    const t = Math.round(Number(timeout()));
    if (!Number.isFinite(t) || t < 1 || t > 600) return toast("Timeout: 1 to 600 seconds");
    const cfg: HookCfg = { id: h?.id ?? newCfgId(`${event()}-hook`, p.hooks), event: event(), matcher: tool() ? matcher().trim() : "", command: command().trim(), timeout: t, enabled: h?.enabled ?? false, project: scope() === "project" ? project() : null };
    app.power.setPower({ hooks: h ? p.hooks.map((x) => (x.id === h.id ? cfg : x)) : [...p.hooks, cfg] });
    toast(h ? "Hook saved" : "Hook added. It is off until you turn it on");
    props.onDone();
  };
  return (
    <div class="envf pform">
      <span>event</span>
      <select class="sin" aria-label="hook event" value={event()} onChange={(e) => setEvent(e.currentTarget.value as HookEvent)}>
        <For each={[...HOOK_EVENTS]}>{(x) => <option value={x}>{EVENT_TEXT[x]}</option>}</For>
      </select>
      <Show when={tool()}>
        <span>tool matcher</span>
        <input class="sin" aria-label="tool matcher" value={matcher()} onInput={(e) => setMatcher(e.currentTarget.value)} placeholder="edit_file|write_file, run_command, mcp__*, Edit… (empty: every tool)" />
      </Show>
      <span>command</span>
      <input class="sin" aria-label="hook command" value={command()} onInput={(e) => setCommand(e.currentTarget.value)} placeholder="cargo fmt" />
      <span>timeout (s)</span>
      <input class="sin" aria-label="hook timeout" value={timeout()} onInput={(e) => setTimeoutS(e.currentTarget.value)} style={{ width: "90px" }} />
      <span>for</span>
      <div class="seg" role="group" aria-label="hook scope">
        <button aria-pressed={scope() === "all"} onClick={() => setScope("all")}>
          all projects
        </button>
        <button aria-pressed={scope() === "project"} disabled={!project()} onClick={() => setScope("project")}>
          {project() ? folderName(project()!) : "this project"}
        </button>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={save}>
          {h ? "save" : "add hook"}
        </button>
        <button class="btn" onClick={props.onDone}>
          cancel
        </button>
      </div>
    </div>
  );
}

export function HooksSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const p = () => app.power.power();
  const project = () => app.projectRoot();
  const [form, setForm] = createSignal<string | null>(null);
  const repo = () => (project() ? app.power.repo()[project()!]?.hooks : null);
  const trusted = () => !!project() && app.power.trusted(project()!, "hooks");
  const mine = () => p().hooks.filter((h) => h.project === null || h.project === project());
  onMount(() => {
    if (project()) void app.power.loadRepo(project()!);
  });
  return (
    <>
      <h2>Hooks</h2>
      <p class="sub">
        A hook gets the event as JSON on stdin (tool, input, result) and runs in the session folder. Exit code 2 from a before-tool or prompt-submit hook blocks it; its stderr is the reason the agent sees. Output shows as a hook step. New hooks are off until you turn them on.
      </p>
      <Show when={repo()}>
        <div class="ptrust" role="group" aria-label="project hooks">
          <b>{folderName(project()!)}/.nova/hooks.json</b> {trusted() ? "is trusted: these run in every session of this project." : "is not trusted. None of these runs until you trust them."}
          <Show when={repo()!.error}>
            <div class="perr">{repo()!.error}</div>
          </Show>
          <pre>{trustText("hooks", repo()!) || "(no hooks in the file)"}</pre>
          <div class="acts">
            <Show
              when={trusted()}
              fallback={
                <button class="btn pri" onClick={() => (app.power.trust(project()!, "hooks", true), toast("Trusted. They run from the next message"))}>
                  trust these commands
                </button>
              }
            >
              <button class="btn" onClick={() => (app.power.trust(project()!, "hooks", false), toast("No longer trusted"))}>
                stop trusting
              </button>
            </Show>
          </div>
        </div>
      </Show>
      <div class="tbl">
        <For each={mine()} fallback={<div class="noresult">No hooks yet. Example: after tool, matcher edit_file|write_file, command cargo fmt.</div>}>
          {(h) => (
            <>
              <div class="tr2 prow">
                <span class="a1">
                  <code>{h.command}</code>
                  <small>
                    {EVENT_TEXT[h.event]}
                    {h.matcher ? ` · ${h.matcher}` : ""} · {h.timeout} s · {h.project ? folderName(h.project) : "all projects"}
                  </small>
                </span>
                <span class="pst">{h.enabled ? "on" : "off"}</span>
                <span class="racts">
                  <button class="btn" onClick={() => setForm(form() === h.id ? null : h.id)}>
                    edit
                  </button>
                  <button class="btn danger" onClick={() => (app.power.setPower({ hooks: p().hooks.filter((x) => x.id !== h.id) }), toast("Hook deleted"))}>
                    delete
                  </button>
                  <button class="tg" role="switch" aria-checked={h.enabled} aria-label={`turn on hook ${h.command}`} onClick={() => app.power.setPower({ hooks: p().hooks.map((x) => (x.id === h.id ? { ...x, enabled: !x.enabled } : x)) })} />
                </span>
              </div>
              <Show when={form() === h.id}>
                <HookForm app={app} hook={h} onDone={() => setForm(null)} />
              </Show>
            </>
          )}
        </For>
      </div>
      <Show when={form() === "new"} fallback={<div class="acts" style={{ "margin-top": "10px" }}><button class="btn" onClick={() => setForm("new")}>add hook</button></div>}>
        <HookForm app={app} onDone={() => setForm(null)} />
      </Show>
    </>
  );
}

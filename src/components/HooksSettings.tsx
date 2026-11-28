// Settings › Hooks. A before-tool or prompt-submit hook that exits with code 2 blocks
// the call, and its message is the reason the agent sees. New hooks start off, and a
// project's .nova/hooks.json runs only once its exact commands are trusted (a change asks again).

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import { HOOK_EVENTS, type HookEvent } from "../../sidecar/protocol.ts";
import { folderName } from "../lib/paths";
import { trustText } from "../lib/power";
import { newCfgId, type HookCfg } from "../lib/powercfg";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import type { AppState } from "../state";
import { Select } from "./Select";

// English keys; shown through t() so the stored event ids never change.
const EVENT_TEXT: Record<HookEvent, string> = {
  session_start: "session start",
  prompt_submit: "prompt submit",
  before_tool: "before tool",
  after_tool: "after tool",
  stop: "when the agent stops",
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
    if (!command().trim()) return toast(t("Add the command the hook runs"));
    const secs = Math.round(Number(timeout()));
    if (!Number.isFinite(secs) || secs < 1 || secs > 600) return toast(t("Timeout: 1 to 600 seconds"));
    const cfg: HookCfg = { id: h?.id ?? newCfgId(`${event()}-hook`, p.hooks), event: event(), matcher: tool() ? matcher().trim() : "", command: command().trim(), timeout: secs, enabled: h?.enabled ?? false, project: scope() === "project" ? project() : null };
    app.power.setPower({ hooks: h ? p.hooks.map((x) => (x.id === h.id ? cfg : x)) : [...p.hooks, cfg] });
    toast(h ? t("Hook saved") : t("Hook added. It is off until you turn it on"));
    props.onDone();
  };
  return (
    <div class="envf pform">
      <span>{t("event")}</span>
      <Select aria-label={t("hook event")} value={event()} onChange={(v) => setEvent(v as HookEvent)} options={HOOK_EVENTS.map((x) => ({ value: x, label: t(EVENT_TEXT[x]) }))} />
      <Show when={tool()}>
        <span>{t("tool matcher")}</span>
        <input class="sin" aria-label={t("tool matcher")} value={matcher()} onInput={(e) => setMatcher(e.currentTarget.value)} placeholder={t("edit_file|write_file, run_command, mcp__*, Edit… (empty: every tool)")} />
      </Show>
      <span>{t("command")}</span>
      <input class="sin" aria-label={t("hook command")} value={command()} onInput={(e) => setCommand(e.currentTarget.value)} placeholder="cargo fmt" />
      <span>{t("timeout (s)")}</span>
      <input class="sin" aria-label={t("hook timeout")} value={timeout()} onInput={(e) => setTimeoutS(e.currentTarget.value)} style={{ width: "90px" }} />
      <span>{t("for")}</span>
      <div class="seg" role="group" aria-label={t("hook scope")}>
        <button aria-pressed={scope() === "all"} onClick={() => setScope("all")}>
          {t("all projects")}
        </button>
        <button aria-pressed={scope() === "project"} disabled={!project()} onClick={() => setScope("project")}>
          {project() ? folderName(project()!) : t("this project")}
        </button>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={save}>
          {h ? t("save") : t("add hook")}
        </button>
        <button class="btn" onClick={props.onDone}>
          {t("cancel")}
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
      <h2>{t("Hooks")}</h2>
      <p class="sub">
        {t(
          "A hook gets the event as JSON on stdin (tool, input, result) and runs in the session folder. Exit code 2 from a before-tool or prompt-submit hook blocks it; its stderr is the reason the agent sees. Output shows as a hook step. New hooks are off until you turn them on.",
        )}
      </p>
      <Show when={repo()}>
        <div class="ptrust" role="group" aria-label={t("project hooks")}>
          <b>{folderName(project()!)}/.nova/hooks.json</b> {trusted() ? t("is trusted: these run in every session of this project.") : t("is not trusted. None of these runs until you trust them.")}
          <Show when={repo()!.error}>
            <div class="perr">{repo()!.error}</div>
          </Show>
          <pre>{trustText("hooks", repo()!) || t("(no hooks in the file)")}</pre>
          <div class="acts">
            <Show
              when={trusted()}
              fallback={
                <button class="btn pri" onClick={() => (app.power.trust(project()!, "hooks", true), toast(t("Trusted. They run from the next message")))}>
                  {t("trust these commands")}
                </button>
              }
            >
              <button class="btn" onClick={() => (app.power.trust(project()!, "hooks", false), toast(t("No longer trusted")))}>
                {t("stop trusting")}
              </button>
            </Show>
          </div>
        </div>
      </Show>
      <div class="tbl">
        <For each={mine()} fallback={<div class="noresult">{t("No hooks yet. Example: after tool, matcher edit_file|write_file, command cargo fmt.")}</div>}>
          {(h) => (
            <>
              <div class="tr2 prow">
                <span class="a1">
                  <code>{h.command}</code>
                  <small>
                    {t(EVENT_TEXT[h.event])}
                    {h.matcher ? ` · ${h.matcher}` : ""} · {t("{n} s", { n: h.timeout })} · {h.project ? folderName(h.project) : t("all projects")}
                  </small>
                </span>
                <span class="pst">{h.enabled ? t("on") : t("off")}</span>
                <span class="racts">
                  <button class="btn" onClick={() => setForm(form() === h.id ? null : h.id)}>
                    {t("edit")}
                  </button>
                  <button class="btn danger" onClick={() => (app.power.setPower({ hooks: p().hooks.filter((x) => x.id !== h.id) }), toast(t("Hook deleted")))}>
                    {t("delete")}
                  </button>
                  <button class="tg" role="switch" aria-checked={h.enabled} aria-label={t("turn on hook {command}", { command: h.command })} onClick={() => app.power.setPower({ hooks: p().hooks.map((x) => (x.id === h.id ? { ...x, enabled: !x.enabled } : x)) })} />
                </span>
              </div>
              <Show when={form() === h.id}>
                <HookForm app={app} hook={h} onDone={() => setForm(null)} />
              </Show>
            </>
          )}
        </For>
      </div>
      <Show when={form() === "new"} fallback={<div class="acts" style={{ "margin-top": "10px" }}><button class="btn" onClick={() => setForm("new")}>{t("add hook")}</button></div>}>
        <HookForm app={app} onDone={() => setForm(null)} />
      </Show>
    </>
  );
}

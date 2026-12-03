// First-run onboarding: look, provider, project, trust. Shown once after the boot
// animation; Settings › General › "Show the welcome steps" opens it again. Every
// step can be skipped. Keys go to the OS keychain through the providers store.

import { For, Show, createEffect, createSignal, onMount, type JSX } from "solid-js";
import { APPROVALS, type Approvals } from "../../sidecar/protocol.ts";
import { noModelsText } from "../lib/agentcfg";
import { LANGS, t, type Lang } from "../lib/i18n";
import { layer } from "../lib/layers";
import { errText } from "../lib/errtext";
import { ACCENTS, LOOKS } from "../lib/theme";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

type Step = "look" | "provider" | "project" | "trust";
const STEPS: Step[] = ["look", "provider", "project", "trust"];

export function Onboarding(props: { app: AppState; onDone: () => void }): JSX.Element {
  const app = props.app;
  const [step, setStep] = createSignal<Step>("look");
  const [busy, setBusy] = createSignal(false);
  const [msg, setMsg] = createSignal("");
  const [key, setKey] = createSignal("");
  const [metaKey, setMetaKey] = createSignal("");
  const [url, setUrl] = createSignal("");
  const prefs = () => app.settings().prefs;
  const agent = () => app.settings().agent;
  const i = () => STEPS.indexOf(step());
  let panel!: HTMLDivElement;

  const go = (d: number) => {
    setMsg("");
    const n = i() + d;
    if (n >= STEPS.length) return finish();
    if (n >= 0) setStep(STEPS[n]);
    queueMicrotask(() => panel?.querySelector<HTMLElement>("[data-first]")?.focus());
  };
  const finish = () => {
    app.actions.setPrefs({ onboarded: true });
    props.onDone();
  };
  onMount(() => panel.querySelector<HTMLElement>("[data-first]")?.focus());

  // The trust step offers the open project's AGENTS.md / NOVA.md (when it asks per project).
  createEffect(() => {
    const p = app.projectRoot();
    if (step() === "trust" && p) void app.power.loadInstructions(p);
  });
  const instrFiles = () => {
    const p = app.projectRoot();
    return p && agent().instructions.mode === "ask" ? (app.power.instr()[p] ?? null) : null;
  };
  const instrState = () => (app.projectRoot() ? app.power.instructionsNow(app.projectRoot()!) : null);
  const names = () => (instrFiles()?.files ?? []).map((f) => f.name).join(` ${t("and")} `);
  const projName = () => (app.projectRoot() ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

  const addProvider = async (preset: string, o: { key?: string } = {}) => {
    setBusy(true);
    setMsg("");
    const had = new Set(agent().providers.map((p) => p.id));
    const err = await app.providers.addProvider(preset, o).catch((e) => String(e));
    if (err) {
      setBusy(false);
      return setMsg(errText(err));
    }
    // A local engine with no models cannot run a session: say so and stay here.
    const added = agent().providers.find((p) => !had.has(p.id));
    const none = added ? noModelsText(preset, added.models.length) : null;
    if (added && none) {
      await app.providers.removeProvider(added.id);
      setBusy(false);
      return setMsg(t(none));
    }
    setBusy(false);
    setKey("");
    toast(t("Provider added"));
    go(1);
  };

  const openFolder = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const r = await open({ directory: true, multiple: false, title: t("Open a project folder") });
      if (typeof r !== "string") return;
      if (await app.actions.openProjectPath(r)) go(1);
    } catch (e) {
      setMsg(errText(e));
    }
  };

  const clone = async () => {
    if (!url().trim()) return setMsg(t("Paste a repository URL first"));
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const parent = await open({ directory: true, multiple: false, title: t("Pick the folder to clone into") });
      if (typeof parent !== "string") return;
      setBusy(true);
      setMsg(t("Cloning…"));
      const dest = await app.power.api.projectClone(url().trim(), parent);
      setBusy(false);
      setMsg("");
      if (await app.actions.openProjectPath(dest)) go(1);
    } catch (e) {
      setBusy(false);
      setMsg(errText(e));
    }
  };

  return (
    <div class="onb" ref={(el) => layer(el)} role="dialog" aria-modal="true" aria-labelledby="onbh" onKeyDown={(e) => {
        if (e.key === "Escape") return finish();
        // Keep keyboard focus inside the dialog.
        if (e.key !== "Tab") return;
        const f = [...panel.querySelectorAll<HTMLElement>("button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex=\"-1\"])")].filter((x) => x.offsetParent !== null);
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}>
      <div class="onbp" ref={panel}>
        <ol class="onbsteps" aria-label={t("Setup steps")}>
          <For each={STEPS}>
            {(s, n) => (
              <li aria-current={step() === s ? "step" : undefined} classList={{ done: n() < i() }}>
                {t({ look: "Look", provider: "Provider", project: "Project", trust: "Trust" }[s])}
              </li>
            )}
          </For>
        </ol>

        <Show when={step() === "look"}>
          <h2 id="onbh">{t("Welcome to NovaCode")}</h2>
          <p class="sub">{t("Pick how it looks. You can change all of this later in Settings.")}</p>
          <div class="onbrow">
            <span>{t("Language")}</span>
            <div class="seg" role="group" aria-label={t("Language")}>
              <For each={LANGS}>
                {(l, n) => (
                  <button data-first={n() === 0 ? "" : undefined} aria-pressed={prefs().language === l.id} onClick={() => app.actions.setPrefs({ language: l.id as Lang })}>
                    {l.name}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="onbrow">
            <span>{t("Theme")}</span>
            <div class="seg" role="group" aria-label={t("Theme")}>
              <For each={[...LOOKS]}>
                {(l) => (
                  <button aria-pressed={app.settings().look === l} onClick={() => app.actions.setLook(l)}>
                    {t(l)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="onbrow">
            <span>{t("Accent")}</span>
            <div class="seg" role="group" aria-label={t("Accent")}>
              <For each={[...ACCENTS]}>
                {(a) => (
                  <button aria-pressed={app.settings().accent === a} onClick={() => app.actions.setAccent(a)}>
                    {t(a)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="onbrow">
            <span>{t("Density")}</span>
            <div class="seg" role="group" aria-label={t("Density")}>
              <button aria-pressed={prefs().density === "comfortable"} onClick={() => app.actions.setPrefs({ density: "comfortable" })}>
                {t("comfortable")}
              </button>
              <button aria-pressed={prefs().density === "compact"} onClick={() => app.actions.setPrefs({ density: "compact" })}>
                {t("compact")}
              </button>
            </div>
          </div>
        </Show>

        <Show when={step() === "provider"}>
          <h2 id="onbh">{t("Connect a model")}</h2>
          <p class="sub">{t("Keys go to your system keychain, never to a file. You can add more providers later.")}</p>
          <div class="onbcard">
            <b>Anthropic</b>
            <span class="d">{t("Claude models with your API key")}</span>
            <div class="onbin">
              <input class="sin" type="password" data-first="" autocomplete="off" aria-label={t("Anthropic API key")} placeholder="sk-ant-…" value={key()} onInput={(e) => setKey(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && void addProvider("anthropic", { key: key() })} />
              <button class="btn pri" disabled={busy() || !key().trim()} onClick={() => void addProvider("anthropic", { key: key() })}>
                {t("add")}
              </button>
            </div>
          </div>
          <div class="onbcard">
            <b>Meta</b>
            <span class="d">{t("Muse Spark models with your API key from dev.meta.ai")}</span>
            <div class="onbin">
              <input class="sin" type="password" autocomplete="off" aria-label={t("Meta API key")} placeholder="LLM_…" value={metaKey()} onInput={(e) => setMetaKey(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && void addProvider("meta", { key: metaKey() })} />
              <button class="btn pri" disabled={busy() || !metaKey().trim()} onClick={() => void addProvider("meta", { key: metaKey() })}>
                {t("add")}
              </button>
            </div>
          </div>
          <div class="onbcard">
            <b>{t("A model on this computer")}</b>
            <span class="d">{t("Ollama on localhost:11434, or the Muse app")}</span>
            <div class="onbin">
              <button class="btn" disabled={busy()} onClick={() => void addProvider("ollama")}>
                Ollama
              </button>
              <button class="btn" disabled={busy()} onClick={() => void addProvider("muse")}>
                {t("Muse app on this PC")}
              </button>
            </div>
          </div>
          <div class="onbcard">
              <b>{t("Try the scripted demo")}</b>
              <span class="d">{t("No model or key: a demo that runs a real task on the sample project")}</span>
              <div class="onbin">
                <button class="btn" disabled={busy()} onClick={() => void addProvider("scripted")}>
                  {t("use the demo")}
                </button>
              </div>
            </div>
          <Show when={agent().providers.length}>
            <p class="d">{t("Connected: {list}", { list: agent().providers.map((p) => p.name).join(", ") })}</p>
          </Show>
        </Show>

        <Show when={step() === "project"}>
          <h2 id="onbh">{t("Open a project")}</h2>
          <p class="sub">{t("A folder on this computer, or a git repository to clone.")}</p>
          <div class="onbcard">
            <b>{t("Open a folder")}</b>
            <div class="onbin">
              <button class="btn pri" data-first="" disabled={busy()} onClick={() => void openFolder()}>
                {t("choose a folder…")}
              </button>
            </div>
          </div>
          <div class="onbcard">
            <b>{t("Clone a repository")}</b>
            <span class="d">{t("Uses your own git setup for private repositories; NovaCode adds no credentials.")}</span>
            <div class="onbin">
              <input class="sin" aria-label={t("Repository URL")} placeholder="https://… or C:\\repos\\project.git" value={url()} onInput={(e) => setUrl(e.currentTarget.value)} />
              <button class="btn" disabled={busy()} onClick={() => void clone()}>
                {t("clone…")}
              </button>
            </div>
          </div>
          <div class="onbcard">
            <b>{t("Open the sample project")}</b>
            <span class="d">{t("A small Rust sign-in service the scripted demo knows. NovaCode copies it to Documents/NovaCode.")}</span>
            <div class="onbin">
              <button
                class="btn"
                disabled={busy()}
                onClick={async () => {
                  try {
                    setBusy(true);
                    const p = await app.power.api.sampleProject();
                    setBusy(false);
                    if (await app.actions.openProjectPath(p)) go(1);
                  } catch (e) {
                    setBusy(false);
                    setMsg(errText(e));
                  }
                }}
              >
                {t("open the sample")}
              </button>
            </div>
          </div>
          <Show when={app.projectRoot()}>
            <p class="d">{t("Open: {path}", { path: app.projectRoot()! })}</p>
          </Show>
        </Show>

        <Show when={step() === "trust"}>
          <h2 id="onbh">{t("What the agent may do")}</h2>
          <p class="sub">{t("You can change this for any session from the composer, and per role in Settings › Agents.")}</p>
          <Show when={instrFiles()}>
            {(f) => (
              <div class="onbcard">
                <b>{t("Trust {name}?", { name: projName() })}</b>
                <span class="d">
                  {(f().files.length > 1 ? t("This project has {files} files with instructions for the agent.", { files: names() }) : t("This project has an {files} file with instructions for the agent.", { files: names() })) +
                    " " +
                    t("Instructions can change what the agent does, so only trust projects you know.")}
                </span>
                <div class="onbin">
                  <button class="btn" data-first="" aria-pressed={instrState() === "load"} onClick={() => app.power.trustInstructions(app.projectRoot()!, true, f())}>
                    {t("Trust and load {files}", { files: names() })}
                  </button>
                  <button class="btn" aria-pressed={instrState() === "skip"} onClick={() => app.power.trustInstructions(app.projectRoot()!, false, f())}>
                    {t("Open without instructions")}
                  </button>
                </div>
                <span class="d">{t("Trust it for your own projects. You can change this later in Settings › Agent.")}</span>
              </div>
            )}
          </Show>
          <div class="onbrow">
            <span>{t("Approvals")}</span>
            <div class="seg" role="group" aria-label={t("Default approvals")}>
              <For each={[...APPROVALS]}>
                {(a, n) => (
                  <button data-first={n() === 0 ? "" : undefined} aria-pressed={agent().approvals === a} onClick={() => app.setAgent({ ...agent(), approvals: a as Approvals })}>
                    {t(a)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <p class="d onbnote">{t({ ask: "Every edit and command asks first.", "auto edits": "Edits apply; commands ask first.", "full auto": "Nothing asks. Use it in a worktree you can throw away." }[agent().approvals])}</p>
          <p class="d onbnote">{t("A project's own MCP servers and hooks (.nova/mcp.json, .nova/hooks.json) never run until you trust their exact commands. A changed file asks again.")}</p>
          <div class="onbrow">
            <span>{t("Crash reports")}</span>
            <div class="seg" role="group" aria-label={t("Crash reports")}>
              <button aria-pressed={!prefs().crash.enabled} onClick={() => app.actions.setPrefs({ crash: { ...prefs().crash, enabled: false } })}>
                {t("off")}
              </button>
              <button aria-pressed={prefs().crash.enabled} onClick={() => app.actions.setPrefs({ crash: { ...prefs().crash, enabled: true } })}>
                {t("send, after I see each one")}
              </button>
            </div>
          </div>
          <p class="d onbnote">{t("Off by default. When on, you see each report before it is sent; home-folder paths, keys, tokens and file contents are removed. Nothing is sent until an endpoint is set in Settings › Privacy.")}</p>
        </Show>

        <Show when={msg()}>
          <p class="onbmsg" role="alert">
            {msg()}
          </p>
        </Show>
        <div class="onbfoot">
          <button class="btn" disabled={i() === 0} onClick={() => go(-1)}>
            {t("back")}
          </button>
          <span class="sp" />
          <button class="lnk2" onClick={finish}>
            {t("skip setup")}
          </button>
          <button class="btn" onClick={() => go(1)}>
            {t("skip this step")}
          </button>
          <button class="btn pri" onClick={() => go(1)}>
            {i() === STEPS.length - 1 ? t("start") : t("next")}
          </button>
        </div>
      </div>
    </div>
  );
}

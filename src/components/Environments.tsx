// Settings › Environments: where sessions run and how they get ready.
// Secret variables go to the OS keychain; settings keep only their names and
// the page shows them as ••••.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import type { EnvType } from "../../sidecar/protocol.ts";
import { envApi } from "../lib/agentapi";
import { ENV_TYPES, describeVars, looksSecret, newEnvId, type EnvConfig } from "../lib/envcfg";
import { inTauri, isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

const keychainName = () => (navigator.userAgent.includes("Windows") ? "Windows Credential Manager" : isMac() ? "the macOS Keychain" : "the system keyring");
type Tools = { git: boolean; docker: boolean; devcontainer: boolean; ssh: boolean };

function EnvForm(props: { app: AppState; env: EnvConfig; isNew: boolean; tools: Tools | null; onDone: () => void }): JSX.Element {
  const app = props.app;
  const e0 = props.env;
  const [name, setName] = createSignal(e0.name);
  const [type, setType] = createSignal<EnvType>(e0.type);
  const [setup, setSetup] = createSignal(e0.setup);
  const [dev, setDev] = createSignal(e0.dev ?? "");
  const [container, setContainer] = createSignal(e0.container ?? ".devcontainer/devcontainer.json");
  const [host, setHost] = createSignal(e0.ssh?.host ?? "");
  const [folder, setFolder] = createSignal(e0.ssh?.folder ?? "");
  const [vars, setVars] = createSignal<Record<string, string>>({ ...e0.vars });
  const [secrets, setSecrets] = createSignal<string[]>([...e0.secrets]);
  // Secret values typed in this form, waiting for "save" to go to the keychain.
  const pending = new Map<string, string>();
  const removed = new Set<string>();
  const [entry, setEntry] = createSignal("");
  const [asSecret, setAsSecret] = createSignal(false);
  const [msg, setMsg] = createSignal("");

  const addVar = () => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(entry().trim());
    if (!m) return setMsg("Use KEY=value");
    const [, k, v] = m;
    setMsg("");
    if (asSecret() || looksSecret(k)) {
      if (!v) return setMsg(`Type the value for ${k}; it goes to ${keychainName()}`);
      pending.set(k, v);
      removed.delete(k);
      setSecrets((s) => (s.includes(k) ? s : [...s, k]));
      setVars((x) => {
        const n = { ...x };
        delete n[k];
        return n;
      });
    } else {
      setVars((x) => ({ ...x, [k]: v }));
      setSecrets((s) => s.filter((n) => n !== k));
    }
    setEntry("");
    setAsSecret(false);
  };

  const save = async () => {
    const n = name().trim();
    if (!n) return setMsg("Give the environment a name");
    if (type() === "ssh" && !/^[A-Za-z0-9_.@-]+$/.test(host().trim())) return setMsg("Name an SSH host from your ssh config, like devbox or user@host");
    const all = app.settings().environments;
    const id = props.isNew ? newEnvId(n, all) : e0.id;
    try {
      for (const [k, v] of pending) await envApi.secretSet(id, k, v);
      for (const k of removed) await envApi.secretDelete(id, k).catch(() => {});
    } catch (e) {
      return setMsg(`Could not save a secret in the keychain: ${e instanceof Error ? e.message : e}`);
    }
    const next: EnvConfig = {
      id,
      name: n,
      type: type(),
      setup: setup().trim(),
      dev: dev().trim() || undefined,
      vars: vars(),
      secrets: secrets(),
      container: type() === "container" ? container().trim() || undefined : undefined,
      ssh: type() === "ssh" ? { host: host().trim(), folder: folder().trim() } : undefined,
      builtin: e0.builtin,
    };
    app.actions.setEnvironments(props.isNew ? [...all, next] : all.map((x) => (x.id === id ? next : x)));
    toast("Environment saved");
    props.onDone();
  };

  return (
    <div class="envf">
      <span>name</span>
      <input class="sin" value={name()} onInput={(e) => setName(e.currentTarget.value)} disabled={e0.builtin} />
      <span>runs in</span>
      <select class="sin" value={type()} onChange={(e) => setType(e.currentTarget.value as EnvType)} disabled={e0.builtin}>
        <For each={Object.entries(ENV_TYPES)}>{([k, v]) => <option value={k}>{`${v[0]} · ${v[1]}`}</option>}</For>
      </select>
      <Show when={type() === "container"}>
        <span>container config</span>
        <div>
          <input class="sin" value={container()} onInput={(e) => setContainer(e.currentTarget.value)} placeholder=".devcontainer/devcontainer.json" />
          <div class="envnote">
            {props.tools === null
              ? ""
              : props.tools.devcontainer
                ? "devcontainer CLI found. Sessions build the container on their first message, in their own worktree."
                : props.tools.docker
                  ? "Docker is installed, but the devcontainer CLI is not; sessions in this environment will say so when they start."
                  : "Neither Docker nor the devcontainer CLI was found on this computer; sessions in this environment cannot start here."}
          </div>
        </div>
      </Show>
      <Show when={type() === "ssh"}>
        <span>SSH host</span>
        <div>
          <input class="sin" value={host()} onInput={(e) => setHost(e.currentTarget.value)} placeholder="devbox, or user@host" spellcheck={false} />
          <div class="envnote">Uses your system ssh and the keys in your ssh agent. NovaCode never stores SSH keys or passwords.{props.tools && !props.tools.ssh ? " ssh was not found on this computer." : ""}</div>
        </div>
        <span>folder on the host</span>
        <input class="sin" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} placeholder="/home/you/code/nova-api" spellcheck={false} />
      </Show>
      <span>setup script</span>
      <textarea value={setup()} onInput={(e) => setSetup(e.currentTarget.value)} placeholder="cargo fetch" spellcheck={false} />
      <span>dev server</span>
      <div>
        <input class="sin" value={dev()} onInput={(e) => setDev(e.currentTarget.value)} placeholder="npm run dev" spellcheck={false} aria-label="dev-server command" />
        <div class="envnote">Started per session from the Browser tab, in the session's folder. Its output goes to the Dev server tab.</div>
      </div>
      <span>variables</span>
      <div>
        <div class="lc">
          <For each={Object.keys(vars())}>
            {(k) => (
              <button
                type="button"
                class="chip"
                aria-label={`remove ${k}`}
                onClick={() =>
                  setVars((x) => {
                    const n = { ...x };
                    delete n[k];
                    return n;
                  })
                }
              >
                {k}={vars()[k]} <span class="k">×</span>
              </button>
            )}
          </For>
          <For each={secrets()}>
            {(k) => (
              <button
                type="button"
                class="chip secret"
                aria-label={`remove secret ${k}`}
                onClick={() => {
                  pending.delete(k);
                  removed.add(k);
                  setSecrets((s) => s.filter((n) => n !== k));
                }}
              >
                {k}=•••• <span class="kk">keychain</span> <span class="k">×</span>
              </button>
            )}
          </For>
        </div>
        <div class="varrow">
          <input
            class="sin"
            value={entry()}
            placeholder="KEY=value, then enter"
            aria-label="add variable"
            spellcheck={false}
            autocomplete="off"
            type={asSecret() || looksSecret(entry().split("=")[0] ?? "") ? "password" : "text"}
            onInput={(e) => setEntry(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addVar();
              }
            }}
          />
          <label class="secretbox">
            <input type="checkbox" checked={asSecret()} onChange={(e) => setAsSecret(e.currentTarget.checked)} /> secret
          </label>
        </div>
      </div>
      <div class="row3">
        <span class="envnote">Secret values go to {keychainName()}, never into files; commands and terminals get them as environment variables.</span>
        <span style={{ display: "flex", gap: "6px", "align-items": "center" }}>
          <span class="stt err">{msg()}</span>
          <button class="btn" onClick={props.onDone}>
            cancel
          </button>
          <button class="btn pri" onClick={() => void save()}>
            save environment
          </button>
        </span>
      </div>
    </div>
  );
}

export function Environments(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const [editing, setEditing] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal<EnvConfig | null>(null);
  const [tools, setTools] = createSignal<Tools | null>(null);
  const [detecting, setDetecting] = createSignal(false);
  onMount(() => {
    if (inTauri()) void envApi.tools().then(setTools).catch(() => {});
  });
  const envs = () => app.settings().environments;

  const detect = async () => {
    const root = app.projectRoot();
    if (!root) return toast("Open a folder first");
    setDetecting(true);
    try {
      const d = await envApi.detect(root);
      const vars: Record<string, string> = {};
      for (const v of d.vars) if (!d.secrets.includes(v)) vars[v] = "";
      setDraft({ id: "", name: d.name, type: d.kind === "container" ? "container" : "worktree", setup: d.setup, dev: d.dev || undefined, vars, secrets: [], container: d.target || undefined });
      setEditing("new");
      toast(
        d.sources.length
          ? `Read ${d.sources.join(", ")}.${d.secrets.length ? ` Add values for ${d.secrets.join(", ")} as secrets.` : ""}`
          : "Found nothing to detect; fill the environment in by hand",
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setDetecting(false);
    }
  };

  return (
    <>
      <h2>Environments</h2>
      <p class="sub">Where sessions run and how they get ready. Every new session picks one; the default is used when you do not.</p>
      <div class="tbl">
        <For each={envs()}>
          {(e) => (
            <>
              <div class="tr2 envrow">
                <span class="a1">
                  <span class="envn">
                    {e.name}
                    {/* The type chip only when the name does not already say it. */}
                    <Show when={e.name.trim().toLowerCase() !== ENV_TYPES[e.type][0].toLowerCase()}>
                      <span class="envtype">{ENV_TYPES[e.type][0]}</span>
                    </Show>
                    <Show when={e.id === app.settings().defaultEnv}>
                      <span class="tag2">default</span>
                    </Show>
                  </span>
                  <small class="envdesc">{ENV_TYPES[e.type][1]}</small>
                </span>
                <span class="envsum">
                  {e.setup ? `setup: ${e.setup}` : "no setup script"}
                  {describeVars(e).length ? ` · ${describeVars(e).join(", ")}` : ""}
                  {e.type === "ssh" && e.ssh ? ` · ${e.ssh.host}:${e.ssh.folder}` : ""}
                </span>
                <span class="envacts">
                  <Show when={e.id !== app.settings().defaultEnv}>
                    <button class="btn" onClick={() => app.actions.setDefaultEnv(e.id)}>
                      set default
                    </button>
                  </Show>
                  <button class="btn" onClick={() => setEditing(editing() === e.id ? null : e.id)}>
                    edit
                  </button>
                  <Show when={!e.builtin}>
                    <button
                      class="btn danger"
                      onClick={() => {
                        for (const s of e.secrets) void envApi.secretDelete(e.id, s).catch(() => {});
                        app.actions.setEnvironments(envs().filter((x) => x.id !== e.id));
                        toast("Environment deleted; its secrets were removed from the keychain");
                      }}
                    >
                      delete
                    </button>
                  </Show>
                </span>
              </div>
              <Show when={editing() === e.id}>
                <EnvForm app={app} env={e} isNew={false} tools={tools()} onDone={() => setEditing(null)} />
              </Show>
            </>
          )}
        </For>
      </div>
      <Show when={editing() === "new" && draft()}>
        {(d) => (
          <EnvForm
            app={app}
            env={d()}
            isNew
            tools={tools()}
            onDone={() => {
              setEditing(null);
              setDraft(null);
            }}
          />
        )}
      </Show>
      <div class="envbtns">
        <button
          class="btn pri"
          onClick={() => {
            setDraft({ id: "", name: "New environment", type: "worktree", setup: "", vars: {}, secrets: [] });
            setEditing("new");
          }}
        >
          + new environment
        </button>
        <button class="btn" disabled={detecting()} onClick={() => void detect()}>
          {detecting() ? "reading the repo…" : "detect from repo"}
        </button>
      </div>
    </>
  );
}

// Settings › Environments: where sessions run and how they get ready.
// Secret variables go to the OS keychain; settings keep only their names and
// the page shows them as ••••.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import type { EnvType } from "../../sidecar/protocol.ts";
import { envApi } from "../lib/agentapi";
import { ENV_TYPES, describeVars, envFromDetect, looksSecret, newEnvId, sanitizeCopyFiles, type EnvConfig } from "../lib/envcfg";
import { inTauri, isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import { errText } from "../lib/errtext";
import type { AppState } from "../state";
import { Select } from "./Select";

const keychainName = () => t(navigator.userAgent.includes("Windows") ? "Windows Credential Manager" : isMac() ? "the macOS Keychain" : "the system keyring");
/** A built-in environment's name in the UI language; a user's own name as typed. */
const envName = (e: EnvConfig) => (e.builtin ? t(e.name) : e.name);
type Tools = { git: boolean; docker: boolean; devcontainer: boolean; ssh: boolean };

function EnvForm(props: { app: AppState; env: EnvConfig; isNew: boolean; tools: Tools | null; onDone: () => void }): JSX.Element {
  const app = props.app;
  const e0 = props.env;
  const [name, setName] = createSignal(e0.name);
  const [type, setType] = createSignal<EnvType>(e0.type);
  const [setup, setSetup] = createSignal(e0.setup);
  const [copy, setCopy] = createSignal(e0.copyFiles.join("\n"));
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
    if (!m) return setMsg(t("Use KEY=value"));
    const [, k, v] = m;
    setMsg("");
    if (asSecret() || looksSecret(k)) {
      if (!v) return setMsg(t("Type the value for {key}; it goes to {keychain}", { key: k, keychain: keychainName() }));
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
    if (!n) return setMsg(t("Give the environment a name"));
    if (type() === "ssh" && !/^[A-Za-z0-9_.@-]+$/.test(host().trim())) return setMsg(t("Name an SSH host from your ssh config, like devbox or user@host"));
    const all = app.settings().environments;
    const id = props.isNew ? newEnvId(n, all) : e0.id;
    // All or nothing: a secret that fails takes back the new ones saved before it. New ones go
    // first, because the old value of a changed one cannot be put back.
    const added: string[] = [];
    try {
      for (const [k, v] of [...pending].sort(([a], [b]) => +e0.secrets.includes(a) - +e0.secrets.includes(b))) {
        await envApi.secretSet(id, k, v);
        if (!e0.secrets.includes(k)) added.push(k);
      }
    } catch (e) {
      for (const k of added) await envApi.secretDelete(id, k).catch(() => {});
      return setMsg(t("Could not save a secret in the keychain: {error}", { error: errText(e) }));
    }
    for (const k of removed) await envApi.secretDelete(id, k).catch(() => {});
    const next: EnvConfig = {
      id,
      name: n,
      type: type(),
      setup: setup().trim(),
      copyFiles: sanitizeCopyFiles(copy().split("\n")),
      dev: dev().trim() || undefined,
      vars: vars(),
      secrets: secrets(),
      container: type() === "container" ? container().trim() || undefined : undefined,
      ssh: type() === "ssh" ? { host: host().trim(), folder: folder().trim() } : undefined,
      builtin: e0.builtin,
    };
    app.actions.setEnvironments(props.isNew ? [...all, next] : all.map((x) => (x.id === id ? next : x)));
    toast(t("Environment saved"));
    props.onDone();
  };

  return (
    <div class="envf">
      <span>{t("name")}</span>
      <input class="sin" value={e0.builtin ? t(name()) : name()} onInput={(e) => setName(e.currentTarget.value)} disabled={e0.builtin} />
      <span>{t("runs in")}</span>
      <Select aria-label={t("runs in")} value={type()} onChange={(v) => setType(v as EnvType)} disabled={e0.builtin} options={Object.entries(ENV_TYPES).map(([k, v]) => ({ value: k, label: `${t(v[0])} · ${t(v[1])}` }))} />
      <Show when={type() === "container"}>
        <span>{t("container config")}</span>
        <div>
          <input class="sin" value={container()} onInput={(e) => setContainer(e.currentTarget.value)} placeholder=".devcontainer/devcontainer.json" />
          <div class="envnote">
            {props.tools === null
              ? ""
              : props.tools.devcontainer
                ? t("devcontainer CLI found. Sessions build the container on their first message, in their own worktree.")
                : props.tools.docker
                  ? t("Docker is installed, but the devcontainer CLI is not; sessions in this environment will say so when they start.")
                  : t("Neither Docker nor the devcontainer CLI was found on this computer; sessions in this environment cannot start here.")}
          </div>
        </div>
      </Show>
      <Show when={type() === "ssh"}>
        <span>{t("SSH host")}</span>
        <div>
          <input class="sin" value={host()} onInput={(e) => setHost(e.currentTarget.value)} placeholder={t("devbox, or user@host")} spellcheck={false} />
          <div class="envnote">
            {t("Uses your system ssh and the keys in your ssh agent. NovaCode never stores SSH keys or passwords.")}
            {props.tools && !props.tools.ssh ? ` ${t("ssh was not found on this computer.")}` : ""}
          </div>
        </div>
        <span>{t("folder on the host")}</span>
        <input class="sin" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} placeholder="/home/you/code/nova-api" spellcheck={false} />
      </Show>
      <span>{t("setup script")}</span>
      <textarea value={setup()} onInput={(e) => setSetup(e.currentTarget.value)} placeholder="cargo fetch" spellcheck={false} />
      <Show when={type() === "worktree"}>
        <span>{t("Copy into new worktrees")}</span>
        <div>
          <textarea value={copy()} onInput={(e) => setCopy(e.currentTarget.value)} placeholder=".env*" spellcheck={false} aria-label={t("Copy into new worktrees")} />
          <div class="envnote">{t("Files git ignores, like .env, copied from the project folder into each new worktree.")}</div>
        </div>
      </Show>
      <span>{t("dev server")}</span>
      <div>
        <input class="sin" value={dev()} onInput={(e) => setDev(e.currentTarget.value)} placeholder="npm run dev" spellcheck={false} aria-label={t("dev-server command")} />
        <div class="envnote">{t("Started per session from the Browser tab, in the session's folder. Its output goes to the Dev server tab.")}</div>
      </div>
      <span>{t("variables")}</span>
      <div>
        <div class="lc">
          <For each={Object.keys(vars())}>
            {(k) => (
              <button
                type="button"
                class="chip"
                aria-label={t("remove {name}", { name: k })}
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
                aria-label={t("remove secret {name}", { name: k })}
                onClick={() => {
                  pending.delete(k);
                  removed.add(k);
                  setSecrets((s) => s.filter((n) => n !== k));
                }}
              >
                {k}=•••• <span class="kk">{t("keychain")}</span> <span class="k">×</span>
              </button>
            )}
          </For>
        </div>
        <div class="varrow">
          <input
            class="sin"
            value={entry()}
            placeholder={t("KEY=value, then enter")}
            aria-label={t("add variable")}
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
            <input type="checkbox" checked={asSecret()} onChange={(e) => setAsSecret(e.currentTarget.checked)} /> {t("secret")}
          </label>
        </div>
      </div>
      <div class="row3">
        <span class="envnote">{t("Secret values go to {keychain}, never into files; commands and terminals get them as environment variables.", { keychain: keychainName() })}</span>
        <span style={{ display: "flex", gap: "6px", "align-items": "center" }}>
          <span class="stt err">{msg()}</span>
          <button class="btn" onClick={props.onDone}>
            {t("cancel")}
          </button>
          <button class="btn pri" onClick={() => void save()}>
            {t("save environment")}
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
    if (!root) return toast(t("Open a folder first"));
    setDetecting(true);
    try {
      const d = await envApi.detect(root);
      setDraft(envFromDetect(d));
      setEditing("new");
      toast(
        d.sources.length
          ? d.secrets.length
            ? t("Read {files}. Add values for {names} as secrets.", { files: d.sources.join(", "), names: d.secrets.join(", ") })
            : t("Read {files}.", { files: d.sources.join(", ") })
          : t("Found nothing to detect; fill the environment in by hand"),
      );
    } catch (e) {
      toast(errText(e));
    } finally {
      setDetecting(false);
    }
  };

  return (
    <>
      <h2>{t("Environments")}</h2>
      <p class="sub">{t("Where sessions run and how they get ready. Every new session picks one; the default is used when you do not.")}</p>
      <div class="tbl">
        <For each={envs()}>
          {(e) => (
            <>
              <div class="tr2 envrow">
                <span class="a1">
                  <span class="envn">
                    {envName(e)}
                    {/* The type chip only when the name does not already say it. */}
                    <Show when={e.name.trim().toLowerCase() !== ENV_TYPES[e.type][0].toLowerCase()}>
                      <span class="envtype">{t(ENV_TYPES[e.type][0])}</span>
                    </Show>
                    <Show when={e.id === app.settings().defaultEnv}>
                      <span class="tag2">{t("default")}</span>
                    </Show>
                  </span>
                  <small class="envdesc">{t(ENV_TYPES[e.type][1])}</small>
                </span>
                <span class="envsum">
                  {e.setup ? t("setup: {script}", { script: e.setup }) : t("no setup script")}
                  {describeVars(e).length ? ` · ${describeVars(e).map((v) => v.replace(" (keychain)", ` (${t("keychain")})`)).join(", ")}` : ""}
                  {e.type === "ssh" && e.ssh ? ` · ${e.ssh.host}:${e.ssh.folder}` : ""}
                </span>
                <span class="envacts">
                  <Show when={e.id !== app.settings().defaultEnv}>
                    <button class="btn" onClick={() => app.actions.setDefaultEnv(e.id)}>
                      {t("set default")}
                    </button>
                  </Show>
                  <button class="btn" onClick={() => setEditing(editing() === e.id ? null : e.id)}>
                    {t("edit")}
                  </button>
                  <Show when={!e.builtin}>
                    <button
                      class="btn danger"
                      onClick={() => {
                        for (const s of e.secrets) void envApi.secretDelete(e.id, s).catch(() => {});
                        app.actions.setEnvironments(envs().filter((x) => x.id !== e.id));
                        toast(t("Environment deleted; its secrets were removed from the keychain"));
                      }}
                    >
                      {t("delete")}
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
            setDraft({ id: "", name: t("New environment"), type: "worktree", setup: "", vars: {}, secrets: [], copyFiles: [] });
            setEditing("new");
          }}
        >
          {t("+ new environment")}
        </button>
        <button class="btn" disabled={detecting()} onClick={() => void detect()}>
          {detecting() ? t("reading the repo…") : t("detect from repo")}
        </button>
      </div>
    </>
  );
}

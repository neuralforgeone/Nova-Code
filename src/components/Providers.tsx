// Settings › Providers: add and remove model providers. Keys go straight to
// the OS keychain; the models load from each provider automatically.

import { For, Show, createSignal, onCleanup, type JSX } from "solid-js";
import { CATALOG, catalogEntry, offered, reportedWindow, type CatalogEntry, type ModelEntry, type ProviderConfig } from "../lib/agentcfg";
import { fmtWindow, isChatModel, isContributor } from "../../sidecar/modelinfo.ts";
import { isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import { Icon } from "./Icon";
import { t, tn } from "../lib/i18n";
import type { AppState } from "../state";

const keychainName = () => t(navigator.userAgent.includes("Windows") ? "Windows Credential Manager" : isMac() ? "the macOS Keychain" : "the system keyring");
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

function Spinner(): JSX.Element {
  const [i, setI] = createSignal(0);
  const timer = setInterval(() => setI((x) => x + 1), 80);
  onCleanup(() => clearInterval(timer));
  return (
    <span class="spin" style={{ color: "var(--acc)" }}>
      {SPIN[i() % SPIN.length]}
    </span>
  );
}

function KeyField(props: { onInput: (v: string) => void; onEnter: () => void }): JSX.Element {
  const [show, setShow] = createSignal(false);
  return (
    <div class="keyw">
      <input
        class="sin"
        type={show() ? "text" : "password"}
        placeholder={t("paste an API key")}
        autocomplete="off"
        spellcheck={false}
        aria-label={t("API key")}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && props.onEnter()}
      />
      <button class="btn" type="button" onClick={() => setShow(!show())}>
        {show() ? t("hide") : t("show")}
      </button>
    </div>
  );
}

/** The form for a provider that is not connected yet (or a key being replaced). */
function ConnectForm(props: { app: AppState; entry: CatalogEntry; replacing?: ProviderConfig; onDone: () => void }): JSX.Element {
  const chat = props.app.providers;
  const [key, setKey] = createSignal("");
  const [url, setUrl] = createSignal(props.entry.baseUrl ?? "");
  const [name, setName] = createSignal("");
  const [msg, setMsg] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const e = props.entry;
  const connect = async () => {
    setMsg("");
    setBusy(true);
    const err = props.replacing
      ? await chat.replaceKey(props.replacing.id, key())
      : await chat.addProvider(e.preset, { key: key() || undefined, baseUrl: e.auth === "url+key" ? url() : e.baseUrl, name: name() || undefined });
    setBusy(false);
    if (err) setMsg(err);
    else {
      toast(props.replacing ? t("Key replaced") : t("{name} connected", { name: t(e.name) }));
      props.onDone();
    }
  };
  return (
    <div class="pc">
      <div class="ph">
        <b>
          {props.replacing?.name ?? t(e.name)} <span class="pd">{t(e.desc)}</span>
        </b>
        <span class="stt">
          <Show when={busy()} fallback={props.replacing ? t("replace the key") : t("not connected")}>
            <Spinner /> {t("loading models from {name}…", { name: t(e.name) })}
          </Show>
        </span>
      </div>
      <div class="fl2">
        <Show when={e.auth === "url+key" && !props.replacing}>
          <span>{t("name")}</span>
          <input class="sin" placeholder={t(e.name)} value={name()} onInput={(ev) => setName(ev.currentTarget.value)} />
          <span>{t("base URL")}</span>
          <input class="sin" placeholder="https://api.example.com/v1" value={url()} spellcheck={false} onInput={(ev) => setUrl(ev.currentTarget.value)} />
        </Show>
        <Show when={e.auth === "local" && !props.replacing}>
          <span>{t("address")}</span>
          <span class="mid">{e.kind === "muse" ? t("the Muse engine installed on this computer") : e.kind === "scripted" ? t("built in (no network)") : t("{url} · no key needed", { url: e.baseUrl ?? "" })}</span>
        </Show>
        <Show when={e.auth !== "local" || props.replacing}>
          <span>{e.auth === "url+key" ? t("API key (if needed)") : t("API key")}</span>
          <KeyField onInput={setKey} onEnter={() => void connect()} />
        </Show>
      </div>
      <div class="acts2">
        <button class="btn pri" disabled={busy()} onClick={() => void connect()}>
          {props.replacing ? t("save key and reload models") : t("connect and load models")}
        </button>
        <button class="btn" disabled={busy()} onClick={props.onDone}>
          {t("cancel")}
        </button>
        <span class="stt err">{msg()}</span>
      </div>
      <Show when={e.kind === "anthropic"}>
        <div class="nt">{t("Use an API key from the Anthropic Console. Signing in with a Claude account is not supported.")}</div>
      </Show>
      <Show when={e.preset === "meta"}>
        <div class="nt">{t("Use an API key from dev.meta.ai (it starts with LLM_). The models load from Meta's list when you connect.")}</div>
      </Show>
      <Show when={e.auth !== "local"}>
        <div class="nt">{t("Keys go to {keychain}. NovaCode never writes them to a file.", { keychain: keychainName() })}</div>
      </Show>
    </div>
  );
}

/** A model's context window as detected, read-only; "refresh models" detects it again. */
function WindowSize(props: { m: ModelEntry }): JSX.Element {
  const w = () => reportedWindow(props.m);
  return (
    <span class="mwin" classList={{ none: w() === undefined }} data-tip={w() === undefined ? t("the provider does not report this model's context window") : t("context window")}>
      {w() === undefined ? t("size not reported") : fmtWindow(w()!)}
    </span>
  );
}

function ProviderCard(props: { app: AppState; p: ProviderConfig }): JSX.Element {
  const chat = props.app.providers;
  const [filter, setFilter] = createSignal("");
  const [rekey, setRekey] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const [err, setErr] = createSignal("");
  const p = () => props.p;
  const shown = () => p().models.filter(offered).length;
  const matching = () => p().models.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(filter()));
  const chatModels = () => matching().filter((m) => isChatModel(m.id));
  const otherModels = () => matching().filter((m) => !isChatModel(m.id));
  const [others, setOthers] = createSignal(false);
  const entry = () => catalogEntry(p().preset) ?? CATALOG[0];
  const refresh = async () => {
    setErr("");
    const e = await chat.loadModels(p().id);
    if (e) setErr(e);
    else toast(tn(p().models.length, "{name}: {n} model", "{name}: {n} models", { name: p().name }));
  };
  return (
    <Show when={!rekey()} fallback={<ConnectForm app={props.app} entry={entry()} replacing={p()} onDone={() => setRekey(false)} />}>
      <div class="pc">
        <div class="ph">
          <b>
            {p().name}{" "}
            <span class="pd">
              {p().kind === "anthropic" ? "Claude Agent SDK" : p().baseUrl ?? t(entry().desc)}
              {p().hasKey ? ` · ${t("key in {keychain}", { keychain: keychainName() })}` : ""}
            </span>
          </b>
          <span class="stt ok">
            <Show when={!chat.loading()[p().id]} fallback={<><Spinner /> {t("loading models…")}</>}>
              {tn(p().models.length, "connected · {n} model, {shown} in the picker", "connected · {n} models, {shown} in the picker", { shown: shown() })}
            </Show>
          </span>
        </div>
        <Show when={p().models.length > 4}>
          <input class="sin mfilter" placeholder={t("filter models")} aria-label={t("filter models")} onInput={(e) => setFilter(e.currentTarget.value.toLowerCase())} />
        </Show>
        <Show when={!p().models.length && !chat.loading()[p().id]}>
          <div class="nt">
            {p().kind === "muse"
              ? t("The Muse engine answered but listed no models. Set up a model in Muse, then refresh.")
              : t("The provider listed no models. Check the address or key, then refresh.")}
          </div>
        </Show>
        <div class="mtab">
          <For each={chatModels()}>
            {(m) => (
              <div class="mrow">
                <span class="mn">
                  {m.name}
                  <Show when={isContributor(m.id)}>
                    <span class="mnote">{t("contributor tier: Meta may use prompts and code for training")}</span>
                  </Show>
                </span>
                <span class="mi">{m.id}</span>
                <WindowSize m={m} />
                <button class="tg" role="switch" aria-checked={m.on} aria-label={t("show {model} in the model picker", { model: m.name })} onClick={() => chat.toggleModel(p().id, m.id)} />
              </div>
            )}
          </For>
          <Show when={otherModels().length}>
            <button class="mother" aria-expanded={others()} onClick={() => setOthers(!others())}>
              <Icon name="chev" size={12} />
              {tn(otherModels().length, "{n} model not for chat (image, voice, embedding)", "{n} models not for chat (image, voice, embedding)")}
            </button>
            <Show when={others()}>
              <For each={otherModels()}>
                {(m) => (
                  <div class="mrow off">
                    <span class="mn">{m.name}</span>
                    <span class="mi">{m.id}</span>
                  </div>
                )}
              </For>
            </Show>
          </Show>
        </div>
        <div class="acts2">
          <button class="btn" disabled={!!chat.loading()[p().id]} onClick={() => void refresh()}>
            {t("refresh models")}
          </button>
          <Show when={p().hasKey || entry().auth !== "local"}>
            <button class="btn" onClick={() => setRekey(true)}>
              {t("replace key")}
            </button>
          </Show>
          <button
            class="btn danger"
            classList={{ arm: armed() }}
            onClick={() => {
              if (!armed()) {
                setArmed(true);
                setTimeout(() => setArmed(false), 3000);
                return;
              }
              void chat.removeProvider(p().id).then(() =>
                toast(p().hasKey ? t("{name} disconnected; its key was removed from {keychain}", { name: p().name, keychain: keychainName() }) : t("{name} disconnected", { name: p().name })),
              );
            }}
          >
            {armed() ? t("click again to disconnect") : t("disconnect")}
          </button>
          <span class="stt err">{err()}</span>
        </div>
      </div>
    </Show>
  );
}

export function Providers(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const [adding, setAdding] = createSignal<CatalogEntry | null>(null);
  const [cat, setCat] = createSignal(false);
  const [q, setQ] = createSignal("");
  const providers = () => app.settings().agent.providers;
  const catalog = () => CATALOG.filter((c) => !c.devOnly || import.meta.env.DEV).filter((c) => `${c.name} ${c.desc}`.toLowerCase().includes(q().toLowerCase()));
  return (
    <>
      <h2>{t("Providers")}</h2>
      <p class="sub">
        {t("Models load from each provider as soon as it connects. Anthropic models run on the Claude Agent SDK; the others run on NovaCode's own agent loop with the same tools.")}
      </p>
      <For each={providers()}>{(p) => <ProviderCard app={app} p={p} />}</For>
      <Show when={adding()}>{(e) => <ConnectForm app={app} entry={e()} onDone={() => setAdding(null)} />}</Show>
      <Show when={!adding()}>
        <button class="btn addp" onClick={() => setCat(!cat())}>
          {cat() ? t("close") : t("+ add provider")}
        </button>
        <Show when={cat()}>
          <div>
            <input class="sin catq" placeholder={t("search providers")} aria-label={t("search providers")} ref={(el) => queueMicrotask(() => el.focus())} onInput={(e) => setQ(e.currentTarget.value)} />
            <div class="cat">
              <For each={catalog()}>
                {(c) => {
                  const has = () => c.preset !== "custom" && providers().some((p) => p.preset === c.preset);
                  return (
                    <button
                      class="ce"
                      classList={{ on: has() }}
                      disabled={has()}
                      onClick={() => {
                        setCat(false);
                        setAdding(c);
                      }}
                    >
                      <b>{t(c.name)}</b>
                      <span>{has() ? t("connected") : t(c.desc)}</span>
                    </button>
                  );
                }}
              </For>
            </div>
          </div>
        </Show>
      </Show>
    </>
  );
}

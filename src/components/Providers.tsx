// Settings › Providers: add and remove model providers. Keys go straight to
// the OS keychain; the models load from each provider automatically.

import { For, Show, createSignal, onCleanup, type JSX } from "solid-js";
import { CATALOG, catalogEntry, windowOf, type CatalogEntry, type ProviderConfig } from "../lib/agentcfg";
import { isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

const keychainName = () => (navigator.userAgent.includes("Windows") ? "Windows Credential Manager" : isMac() ? "the macOS Keychain" : "the system keyring");
const fmtWindow = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

function Spinner(): JSX.Element {
  const [i, setI] = createSignal(0);
  const t = setInterval(() => setI((x) => x + 1), 80);
  onCleanup(() => clearInterval(t));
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
        placeholder="paste an API key"
        autocomplete="off"
        spellcheck={false}
        aria-label="API key"
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && props.onEnter()}
      />
      <button class="btn" type="button" onClick={() => setShow(!show())}>
        {show() ? "hide" : "show"}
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
      toast(props.replacing ? "Key replaced" : `${e.name} connected`);
      props.onDone();
    }
  };
  return (
    <div class="pc">
      <div class="ph">
        <b>
          {props.replacing?.name ?? e.name} <span class="pd">{e.desc}</span>
        </b>
        <span class="stt">
          <Show when={busy()} fallback={props.replacing ? "replace the key" : "not connected"}>
            <Spinner /> loading models from {e.name}…
          </Show>
        </span>
      </div>
      <div class="fl2">
        <Show when={e.auth === "url+key" && !props.replacing}>
          <span>name</span>
          <input class="sin" placeholder={e.name} value={name()} onInput={(ev) => setName(ev.currentTarget.value)} />
          <span>base URL</span>
          <input class="sin" placeholder="https://api.example.com/v1" value={url()} spellcheck={false} onInput={(ev) => setUrl(ev.currentTarget.value)} />
        </Show>
        <Show when={e.auth === "local" && !props.replacing}>
          <span>address</span>
          <span class="mid">{e.kind === "muse" ? "the Muse engine installed on this PC" : e.kind === "scripted" ? "built in (no network)" : `${e.baseUrl} · no key needed`}</span>
        </Show>
        <Show when={e.auth !== "local" || props.replacing}>
          <span>API key{e.auth === "url+key" ? " (if needed)" : ""}</span>
          <KeyField onInput={setKey} onEnter={() => void connect()} />
        </Show>
      </div>
      <div class="acts2">
        <button class="btn pri" disabled={busy()} onClick={() => void connect()}>
          {props.replacing ? "save key and reload models" : "connect and load models"}
        </button>
        <button class="btn" disabled={busy()} onClick={props.onDone}>
          cancel
        </button>
        <span class="stt err">{msg()}</span>
      </div>
      <Show when={e.kind === "anthropic"}>
        <div class="nt">Use an API key from the Anthropic Console. Signing in with a Claude account is not supported.</div>
      </Show>
      <Show when={e.auth !== "local"}>
        <div class="nt">Keys go to {keychainName()}. NovaCode never writes them to a file.</div>
      </Show>
    </div>
  );
}

function ProviderCard(props: { app: AppState; p: ProviderConfig }): JSX.Element {
  const chat = props.app.providers;
  const [filter, setFilter] = createSignal("");
  const [rekey, setRekey] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const [err, setErr] = createSignal("");
  const p = () => props.p;
  const shown = () => p().models.filter((m) => m.on).length;
  const entry = () => catalogEntry(p().preset) ?? CATALOG[0];
  const refresh = async () => {
    setErr("");
    const e = await chat.loadModels(p().id);
    if (e) setErr(e);
    else toast(`${p().name}: ${p().models.length} models`);
  };
  return (
    <Show when={!rekey()} fallback={<ConnectForm app={props.app} entry={entry()} replacing={p()} onDone={() => setRekey(false)} />}>
      <div class="pc">
        <div class="ph">
          <b>
            {p().name}{" "}
            <span class="pd">
              {p().kind === "anthropic" ? "Claude Agent SDK" : p().baseUrl ?? entry().desc}
              {p().hasKey ? ` · key in ${keychainName()}` : ""}
            </span>
          </b>
          <span class="stt ok">
            <Show when={!chat.loading()[p().id]} fallback={<><Spinner /> loading models…</>}>
              connected · {p().models.length} model{p().models.length === 1 ? "" : "s"}, {shown()} in the picker
            </Show>
          </span>
        </div>
        <Show when={p().models.length > 4}>
          <input class="sin mfilter" placeholder="filter models" aria-label="filter models" onInput={(e) => setFilter(e.currentTarget.value.toLowerCase())} />
        </Show>
        <Show when={!p().models.length && !chat.loading()[p().id]}>
          <div class="nt">
            {p().kind === "muse"
              ? "The Muse engine answered but listed no models. Set up a model in Muse, then refresh."
              : "The provider listed no models. Check the address or key, then refresh."}
          </div>
        </Show>
        <div class="mtab">
          <For each={p().models.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(filter()))}>
            {(m) => (
              <div class="mrow">
                <span class="mn">{m.name}</span>
                <span class="mi">{m.id}</span>
                <span class="mc">{fmtWindow(windowOf(p(), m))}</span>
                <button class="tg" role="switch" aria-checked={m.on} aria-label={`show ${m.name} in the model picker`} onClick={() => chat.toggleModel(p().id, m.id)} />
              </div>
            )}
          </For>
        </div>
        <div class="acts2">
          <button class="btn" disabled={!!chat.loading()[p().id]} onClick={() => void refresh()}>
            refresh models
          </button>
          <Show when={p().hasKey || entry().auth !== "local"}>
            <button class="btn" onClick={() => setRekey(true)}>
              replace key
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
              void chat.removeProvider(p().id).then(() => toast(`${p().name} disconnected${p().hasKey ? `; its key was removed from ${keychainName()}` : ""}`));
            }}
          >
            {armed() ? "click again to disconnect" : "disconnect"}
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
      <h2>Providers</h2>
      <p class="sub">
        Models load from each provider as soon as it connects. Anthropic models run on the Claude Agent SDK; the others run on NovaCode's own agent loop with the same tools.
      </p>
      <For each={providers()}>{(p) => <ProviderCard app={app} p={p} />}</For>
      <Show when={adding()}>{(e) => <ConnectForm app={app} entry={e()} onDone={() => setAdding(null)} />}</Show>
      <Show when={!adding()}>
        <button class="btn addp" onClick={() => setCat(!cat())}>
          {cat() ? "close" : "+ add provider"}
        </button>
        <Show when={cat()}>
          <div>
            <input class="sin catq" placeholder="search providers" aria-label="search providers" ref={(el) => queueMicrotask(() => el.focus())} onInput={(e) => setQ(e.currentTarget.value)} />
            <div class="cat">
              <For each={catalog()}>
                {(c) => {
                  const has = () => c.preset !== "custom" && c.preset !== "astra" && providers().some((p) => p.preset === c.preset);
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
                      <b>{c.name}</b>
                      <span>{has() ? "connected" : c.desc}</span>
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

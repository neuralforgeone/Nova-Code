// Settings sections: General, Editor, Notifications, Remote, Network, Usage, Privacy
// and About. What 1.0 does not do says so in one line instead of a dead switch.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import { LANGS, fmtDate, fmtNumber, t, tn, type Lang } from "../lib/i18n";
import { isMac } from "../lib/os";
import { cleanUrl, type Motion } from "../lib/prefs";
import { toast } from "../lib/toast";
import { feedUrl } from "../lib/updates";
import { errText } from "../lib/errtext";
import { ask } from "../lib/dialog";
import { inventoryText, knownAccounts, type Inventory } from "../lib/wipe";
import type { AppState } from "../state";

const Row = (p: { label: string; desc?: string; children: JSX.Element }) => (
  <div class="sr2">
    <div>
      <div class="l">{p.label}</div>
      <Show when={p.desc}>
        <div class="d">{p.desc}</div>
      </Show>
    </div>
    {p.children}
  </div>
);

const Toggle = (p: { on: boolean; label: string; set: (v: boolean) => void; disabled?: boolean }) => <button class="tg" role="switch" aria-checked={p.on} aria-label={p.label} disabled={p.disabled} onClick={() => p.set(!p.on)} />;

function Seg<T extends string>(p: { label: string; value: T; options: { id: T; name: string }[]; set: (v: T) => void }): JSX.Element {
  return (
    <div class="seg" role="group" aria-label={p.label}>
      <For each={p.options}>
        {(o) => (
          <button aria-pressed={p.value === o.id} onClick={() => p.set(o.id)}>
            {o.name}
          </button>
        )}
      </For>
    </div>
  );
}

export function GeneralSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const p = () => app.settings().prefs;
  const set = app.actions.setPrefs;
  const keepRunning = () => (isMac() ? t("Keep running in the menu bar when closed") : t("Keep running in the tray when closed"));
  return (
    <>
      <h2>{t("General")}</h2>
      <p class="sub">{isMac() ? t("Language, motion, the menu bar icon and the first-run steps. Changes apply at once.") : t("Language, motion, the tray and the first-run steps. Changes apply at once.")}</p>
      <Row label={t("Language")} desc={t("The whole interface, dates and numbers. No restart needed.")}>
        <Seg label={t("Language")} value={p().language} options={LANGS.map((l) => ({ id: l.id, name: l.name }))} set={(v) => set({ language: v as Lang })} />
      </Row>
      <Row label={t("Motion")} desc={t("System follows your OS setting. Reduce turns every animation off, including the boot animation.")}>
        <Seg<Motion>
          label={t("Motion")}
          value={p().motion}
          options={[
            { id: "system", name: t("system") },
            { id: "reduce", name: t("reduce") },
            { id: "full", name: t("full") },
          ]}
          set={(v) => set({ motion: v })}
        />
      </Row>
      <Row label={t("Boot animation")} desc={t("The blueprint drawing when NovaCode starts. Any key skips it.")}>
        <Toggle on={p().boot} label={t("Boot animation")} set={(v) => set({ boot: v })} />
      </Row>
      <Row label={keepRunning()} desc={isMac() ? t("Closing the window hides it and sessions keep running. Open or quit from the menu bar icon or the Dock.") : t("Closing the window hides it and sessions keep running. Open or quit from the tray icon.")}>
        <Toggle on={p().closeToTray} label={keepRunning()} set={(v) => set({ closeToTray: v })} />
      </Row>
      <Row label={t("Density")} desc={t("Compact makes the whole interface a little smaller.")}>
        <Seg
          label={t("Density")}
          value={p().density}
          options={[
            { id: "comfortable", name: t("comfortable") },
            { id: "compact", name: t("compact") },
          ]}
          set={(v) => set({ density: v as "comfortable" | "compact" })}
        />
      </Row>
      <Row label={t("Welcome steps")} desc={t("Look, provider, project and trust, as on the first run.")}>
        <button
          class="btn"
          onClick={() => {
            app.actions.closeSettings();
            app.setOnboardingOpen(true);
          }}
        >
          {t("show the welcome steps")}
        </button>
      </Row>
    </>
  );
}

export function EditorSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const e = () => app.settings().prefs.editor;
  const set = (x: Partial<ReturnType<typeof e>>) => app.actions.setPrefs({ editor: { ...e(), ...x } });
  const step = (k: "fontSize" | "tabSize", d: number, lo: number, hi: number) => set({ [k]: Math.min(hi, Math.max(lo, e()[k] + d)) });
  const Stepper = (p: { k: "fontSize" | "tabSize"; lo: number; hi: number; label: string; unit?: string }) => (
    <div class="stepper" role="group" aria-label={p.label}>
      <button class="btn" aria-label={t("smaller")} disabled={e()[p.k] <= p.lo} onClick={() => step(p.k, -1, p.lo, p.hi)}>
        −
      </button>
      <span aria-live="polite">
        {fmtNumber(e()[p.k])}
        {p.unit ?? ""}
      </span>
      <button class="btn" aria-label={t("larger")} disabled={e()[p.k] >= p.hi} onClick={() => step(p.k, 1, p.lo, p.hi)}>
        +
      </button>
    </div>
  );
  return (
    <>
      <h2>{t("Editor")}</h2>
      <p class="sub">{t("The code editor in the middle column. Open files update at once.")}</p>
      <Row label={t("Font size")}>
        <Stepper k="fontSize" lo={10} hi={24} label={t("Font size")} unit=" px" />
      </Row>
      <Row label={t("Tab width")} desc={t("How wide a tab character looks. Indentation for new lines follows each file's own style.")}>
        <Stepper k="tabSize" lo={1} hi={8} label={t("Tab width")} />
      </Row>
      <Row label={t("Word wrap")} desc={t("Long lines wrap at the edge instead of scrolling sideways.")}>
        <Toggle on={e().wordWrap} label={t("Word wrap")} set={(v) => set({ wordWrap: v })} />
      </Row>
      <Row label={t("Line numbers")}>
        <Toggle on={e().lineNumbers} label={t("Line numbers")} set={(v) => set({ lineNumbers: v })} />
      </Row>
      <p class="d notin">{t("Not in 1.0: custom editor themes and fonts (the editor follows Appearance), and editor extensions.")}</p>
    </>
  );
}

export function NotifySettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const n = () => app.settings().prefs.notify;
  const set = (x: Partial<ReturnType<typeof n>>) => app.actions.setPrefs({ notify: { ...n(), ...x } });
  const win = /Windows/.test(navigator.userAgent);
  const flash = () => (isMac() ? t("Bounce the Dock icon") : t("Flash the taskbar"));
  return (
    <>
      <h2>{t("Notifications")}</h2>
      <p class="sub">{win ? t("While NovaCode is in the background, a Windows notification tells you. Click it to open the session.") : isMac() ? t("While NovaCode is in the background, a macOS notification tells you. Click it to open the session.") : t("While NovaCode is in the background, its taskbar button flashes.")}</p>
      <Row label={t("When a session needs you")} desc={t("A question, an approval or a run to pick.")}>
        <Toggle on={n().needsYou} label={t("When a session needs you")} set={(v) => set({ needsYou: v })} />
      </Row>
      <Row label={t("When a session finishes")}>
        <Toggle on={n().finished} label={t("When a session finishes")} set={(v) => set({ finished: v })} />
      </Row>
      <Row label={t("When a session fails")}>
        <Toggle on={n().failed} label={t("When a session fails")} set={(v) => set({ failed: v })} />
      </Row>
      <Row label={flash()} desc={isMac() ? t("The NovaCode icon in the Dock bounces once.") : t("The NovaCode taskbar button flashes until you switch to it.")}>
        <Toggle on={n().attention} label={flash()} set={(v) => set({ attention: v })} />
      </Row>
      <Row label={t("Play a sound")} desc={t("A short tone.")}>
        <div class="racts">
          <button class="btn" onClick={() => app.notify.beep()}>
            {t("test")}
          </button>
          <Toggle on={n().sound} label={t("Play a sound")} set={(v) => set({ sound: v })} />
        </div>
      </Row>
    </>
  );
}

export function RemoteSettings(): JSX.Element {
  return (
    <>
      <h2>{t("Remote")}</h2>
      <p class="sub">{t("Run sessions on another computer over SSH: add an SSH environment in Settings › Environments.")}</p>
      <p class="d notin">{t("Not in 1.0: controlling NovaCode from your phone or another computer, and sharing a session with someone else.")}</p>
    </>
  );
}

export function NetworkSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = () => app.settings();
  const hosts = () => {
    const out: { what: string; where: string }[] = [];
    for (const p of s().agent.providers) out.push({ what: t("Model provider: {name}", { name: p.name }), where: p.baseUrl ?? (p.kind === "anthropic" ? "api.anthropic.com" : p.kind === "scripted" ? t("none (on this computer)") : p.kind === "muse" ? t("this computer") : "") });
    out.push({ what: t("GitHub (pull requests, checks)"), where: s().git.api ? s().git.api! : t("only after you connect GitHub") });
    for (const m of s().agent.power.mcp.filter((x) => x.enabled && x.type === "http")) out.push({ what: t("MCP server: {name}", { name: m.name }), where: m.url });
    const up = s().prefs.updates;
    out.push({ what: up.endpoint.includes("{{channel}}") ? t("Updates ({channel} channel)", { channel: t(up.channel === "beta" ? "beta" : "stable") }) : t("Updates"), where: up.endpoint ? feedUrl(up.endpoint, up.channel) : t("none set") });
    out.push({ what: t("Crash reports"), where: s().prefs.crash.enabled ? s().prefs.crash.endpoint || t("on, no endpoint set: nothing is sent") : t("off") });
    return out;
  };
  return (
    <>
      <h2>{t("Network")}</h2>
      <p class="sub">{t("Everything NovaCode connects to, from your current settings. It sends nothing else: no telemetry, no analytics.")}</p>
      <div class="tbl">
        <For each={hosts()}>
          {(h) => (
            <div class="tr2">
              <span class="a1">{h.what}</span>
              <span class="rmeta">{h.where}</span>
            </div>
          )}
        </For>
      </div>
      <p class="d notin">{t("Not in 1.0: a proxy setting and custom certificates inside NovaCode. Model calls use your system's network setup.")}</p>
    </>
  );
}

export function UsageSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const st = () => app.usage.state();
  const rows = () => Object.entries(st().models).sort((a, b) => b[1].tokens - a[1].tokens);
  return (
    <>
      <h2>{t("Usage")}</h2>
      <p class="sub">{t("Output tokens and runs per model since {date}, counted on this computer. Your provider's dashboard is the source for billing.", { date: fmtDate(st().since, { day: "numeric", month: "long", year: "numeric" }) })}</p>
      <div class="tbl">
        <For each={rows()} fallback={<div class="noresult">{t("No finished runs yet.")}</div>}>
          {([model, u]) => (
            <div class="tr2">
              <span class="a1">{model}</span>
              <span class="rmeta">{tn(u.runs, "{n} run · {tokens} output tokens", "{n} runs · {tokens} output tokens", { tokens: u.tokens })}</span>
            </div>
          )}
        </For>
      </div>
      <div class="acts" style={{ "margin-top": "10px" }}>
        <span class="d">{tn(app.usage.total().runs, "Total: {n} run · {tokens} output tokens", "Total: {n} runs · {tokens} output tokens", { tokens: app.usage.total().tokens })}</span>
        <button class="btn" onClick={() => (app.usage.reset(), toast(t("Usage counts reset")))}>
          {t("reset")}
        </button>
      </div>
    </>
  );
}

export function PrivacySettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const c = () => app.settings().prefs.crash;
  const set = (x: Partial<ReturnType<typeof c>>) => app.actions.setPrefs({ crash: { ...c(), ...x } });
  const [ep, setEp] = createSignal(c().endpoint);
  const [preview, setPreview] = createSignal<string | null>(null);
  // Two confirmations: the first lists exactly what goes, the second says it cannot be undone.
  const wipeAll = async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const args = { known: knownAccounts(app.settings()), githubBases: [app.settings().git.api] };
    let inv: Inventory;
    try {
      inv = await invoke<Inventory>("data_inventory", args);
    } catch (e) {
      return toast(errText(e));
    }
    const first = await ask({ title: t("Delete all NovaCode data?"), body: inventoryText(inv), options: [{ id: "cancel", label: t("cancel"), primary: true }, { id: "next", label: t("continue"), danger: true }], cancelId: "cancel" });
    if (first !== "next") return;
    const second = await ask({
      title: t("This cannot be undone"),
      body: t("NovaCode deletes the files and keychain entries listed before, then restarts as on first run."),
      options: [{ id: "cancel", label: t("keep my data"), primary: true }, { id: "wipe", label: t("delete everything"), danger: true }],
      cancelId: "cancel",
    });
    if (second !== "wipe") return;
    try {
      await invoke("data_wipe", args);
    } catch (e) {
      toast(errText(e));
    }
  };
  // A Rust-core panic saved while this page was closed shows up here at once.
  onMount(() => {
    if (c().enabled) void import("@tauri-apps/api/core").then(({ invoke }) => app.crash.takeCore(() => invoke("crash_take_pending")));
  });
  return (
    <>
      <h2>{t("Privacy")}</h2>
      <p class="sub">{t("NovaCode keeps your code, chats, keys and memories on this computer. Keys live in the system keychain. There is no telemetry.")}</p>
      <Row label={t("Crash reports")} desc={t("Off by default. When an error happens you see the exact report and choose to send it or not.")}>
        <Toggle on={c().enabled} label={t("Crash reports")} set={(v) => set({ enabled: v })} />
      </Row>
      <Row label={t("Report endpoint")} desc={t("Where reports go. None ships with NovaCode; set your own server.")}>
        <div class="racts">
          <input class="sin" aria-label={t("Report endpoint")} placeholder="https://…" value={ep()} onInput={(e) => setEp(e.currentTarget.value)} style={{ "min-width": "240px" }} />
          <button
            class="btn"
            onClick={() => {
              const u = cleanUrl(ep());
              if (ep().trim() && !u) return toast(t("Use an http(s) address"));
              set({ endpoint: u });
              toast(u ? t("Endpoint saved") : t("Endpoint cleared"));
            }}
          >
            {t("save")}
          </button>
        </div>
      </Row>
      <Row label={t("What a report holds")} desc={t("App version, OS and web view version, the error and where in NovaCode it happened. Paths keep only the part inside the project, or just the file name; keys, tokens and file contents are removed.")}>
        <button class="btn" onClick={() => setPreview(preview() ? null : JSON.stringify(app.crash.preview("ui-error", "Example: Cannot read properties of undefined (reading 'title')", "TypeError: Cannot read properties of undefined\n    at SessionRow (C:\\Users\\you\\AppData\\Local\\NovaCode\\assets\\index.js:12:345)"), null, 2))}>
          {preview() ? t("hide the example") : t("show an example")}
        </button>
      </Row>
      <Show when={preview()}>
        <pre class="skview">{preview()}</pre>
      </Show>
      <Row label={t("Delete all NovaCode data")} desc={t("Chats, memory, settings, screenshots, browser data, worktrees and the keys NovaCode stored. It shows the exact list and asks twice.")}>
        <button class="btn danger" onClick={() => void wipeAll()}>
          {t("delete all data…")}
        </button>
      </Row>
      <For each={app.crash.pending()}>
        {(r) => (
          <div class="ptrust" role="group" aria-label={t("Crash report waiting for you")}>
            <b>{t("A report is waiting for your decision")}</b>
            <pre>{JSON.stringify(r, null, 2)}</pre>
            <div class="acts">
              <button
                class="btn pri"
                onClick={async () => {
                  const err = await app.crash.sendReport(r.id);
                  toast(err ? errText(err) : t("Report sent. Thank you."));
                }}
              >
                {t("send this report")}
              </button>
              <button class="btn" onClick={() => app.crash.discard(r.id)}>
                {t("don't send")}
              </button>
            </div>
          </div>
        )}
      </For>
      <p class="d notin">{t("Chats, memories and screenshots are files in NovaCode's app data folder; deleting a session deletes its chat.")}</p>
    </>
  );
}

export function AboutSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const u = () => app.settings().prefs.updates;
  const set = (x: Partial<ReturnType<typeof u>>) => app.actions.setPrefs({ updates: { ...u(), ...x } });
  const [ep, setEp] = createSignal(u().endpoint);
  const up = app.updates;
  return (
    <>
      <h2>{t("About")}</h2>
      <p class="sub">
        NovaCode {up.version()} · {t("parallel AI coding sessions on your desktop")}
      </p>
      <Row label={t("Updates")} desc={up.state() === "error" ? errText(up.error()) : up.statusText()}>
        <div class="racts">
          <Show when={up.state() === "available"}>
            <button class="btn pri" onClick={() => void up.download()}>
              {t("download {version}", { version: up.info()?.version ?? "" })}
            </button>
          </Show>
          <Show when={up.state() === "ready"}>
            <button class="btn pri" onClick={() => void up.installNow()}>
              {t("restart to update")}
            </button>
          </Show>
          <button class="btn" disabled={up.state() === "checking" || up.state() === "downloading"} onClick={() => void up.check()}>
            {t("check for updates")}
          </button>
        </div>
      </Row>
      <Row label={t("Channel")}>
        <Seg
          label={t("Channel")}
          value={u().channel}
          options={[
            { id: "stable", name: t("stable") },
            { id: "beta", name: t("beta") },
          ]}
          set={(v) => set({ channel: v as "stable" | "beta" })}
        />
      </Row>
      <Row label={t("Update endpoint")} desc={t("The address of your update feed (latest.json). {channel} in it becomes the channel. None ships with NovaCode.", { channel: "{{channel}}" })}>
        <div class="racts">
          <input class="sin" aria-label={t("Update endpoint")} placeholder="https://…/{{channel}}/latest.json" value={ep()} onInput={(e) => setEp(e.currentTarget.value)} style={{ "min-width": "260px" }} />
          <button
            class="btn"
            onClick={() => {
              const v = cleanUrl(ep());
              if (ep().trim() && !v) return toast(t("Use an http(s) address"));
              set({ endpoint: v });
              toast(v ? t("Endpoint saved") : t("Endpoint cleared"));
            }}
          >
            {t("save")}
          </button>
        </div>
      </Row>
      <Show when={u().endpoint}>
        <p class="d notin">{t("Checks {url}", { url: feedUrl(u().endpoint, u().channel) })}</p>
      </Show>
      <Row label={t("Check when NovaCode starts")}>
        <Toggle on={u().checkOnStart} label={t("Check when NovaCode starts")} set={(v) => set({ checkOnStart: v })} />
      </Row>
      <p class="d notin">{t("Updates are signed. This build only installs updates signed with its own key, and it asks before it restarts.")}</p>
    </>
  );
}

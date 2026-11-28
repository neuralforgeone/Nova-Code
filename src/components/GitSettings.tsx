// Settings › Git & GitHub: the OAuth device flow (when a client ID is set) or a
// fine-grained token, the API base URL, and branch, pull request and merge options.
// The token goes to the OS keychain through the core and never comes back to the UI.

import { For, Show, createResource, createSignal, onCleanup, type JSX } from "solid-js";
import { MERGE_METHODS, apiOk, prefixOk, webBase, type GitSettings as Git } from "../lib/gitcfg";
import { inTauri } from "../lib/platform";
import { shipApi, type DeviceStart } from "../lib/shipapi";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import { errText } from "../lib/errtext";
import type { AppState } from "../state";

export function GitSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const g = () => app.settings().git;
  const set = (p: Partial<Git>) => app.actions.setGit({ ...g(), ...p });
  const api = shipApi();

  const [status, { refetch }] = createResource(
    () => (inTauri() ? g().api : null),
    (base) => api.ghStatus(base).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }) as const),
  );
  const login = () => {
    const s = status();
    return s && "login" in s ? s.login : null;
  };
  const statusError = () => {
    const s = status();
    return s && "error" in s ? s.error : null;
  };

  const [apiText, setApiText] = createSignal(g().api);
  const [prefixText, setPrefixText] = createSignal(g().prefix);
  const [token, setToken] = createSignal("");
  const [showTok, setShowTok] = createSignal(false);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [err, setErr] = createSignal("");
  const [device, setDevice] = createSignal<DeviceStart | null>(null);
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    clearTimeout(pollTimer);
    if (device()) void api.ghDeviceCancel();
  });

  const saveToken = async () => {
    if (!token().trim()) return;
    setBusy("token");
    setErr("");
    try {
      const me = await api.ghTokenSet(g().api, token().trim());
      setToken("");
      toast(t("Connected to GitHub as @{login}", { login: me.login }));
      void refetch();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    await api.ghTokenDelete(g().api).catch(() => {});
    toast(t("Disconnected. The token was removed from the keychain"));
    void refetch();
  };

  const poll = (interval: number) => {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      try {
        const r = await api.ghDevicePoll();
        if (r.status === "done") {
          setDevice(null);
          toast(t("Connected to GitHub as @{login}", { login: r.login ?? "" }));
          void refetch();
          return;
        }
        if (r.status === "pending" || r.status === "slow_down") return poll(r.interval ?? interval);
        setDevice(null);
        setErr(r.message ? errText(r.message) : t("The sign-in did not finish."));
      } catch (e) {
        setDevice(null);
        setErr(errText(e));
      }
    }, interval * 1000);
  };

  const startDevice = async () => {
    setErr("");
    setBusy("device");
    try {
      const d = await api.ghDeviceStart(g().api, g().clientId);
      setDevice(d);
      poll(d.interval);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const copyPage = async (url: string) => {
    await navigator.clipboard?.writeText(url).catch(() => {});
    toast(t("Copied the sign-in page address. Open it in your browser"));
  };

  return (
    <>
      <h2>{t("Git & GitHub")}</h2>
      <p class="sub">
        {t(
          "How sessions commit, push and open pull requests. The GitHub token is kept in {keychain}, filed under the API address it was saved for, and only ever sent there. NovaCode never reads the login of gh, Git Credential Manager or any other tool.",
          { keychain: t(navigator.userAgent.includes("Windows") ? "Windows Credential Manager" : "the system keychain") },
        )}
      </p>

      <h3 class="memgh">GitHub</h3>
      <div class="ghcard">
        <Show
          when={login()}
          fallback={
            <>
              <div class="ghs">
                <span class="st idle" aria-hidden="true" /> {t("not connected")}
                {statusError() ? ` · ${errText(statusError())}` : ""}
              </div>
              <div class="ghblock">
                <div class="l">{t("Sign in with GitHub")}</div>
                <Show
                  when={g().clientId}
                  fallback={
                    <div class="d">
                      {t(
                        "Signing in with a browser needs NovaCode's GitHub OAuth app. None is registered for this build yet, so there is no client ID to use. Paste the app's client ID below once it exists, or use a fine-grained token for now.",
                      )}
                    </div>
                  }
                >
                  <Show
                    when={device()}
                    fallback={
                      <button class="btn pri" disabled={busy() === "device"} onClick={() => void startDevice()}>
                        {busy() === "device" ? t("starting…") : t("sign in with GitHub")}
                      </button>
                    }
                  >
                    {(d) => (
                      <div class="devc">
                        <div class="d">{t("Open this page in your browser and enter the code. NovaCode waits here.")}</div>
                        <div class="code" aria-label={t("device code")}>
                          {d().userCode}
                        </div>
                        <div class="row">
                          <span class="devurl">{d().verificationUri}</span>
                          <button class="btn pri" onClick={() => void copyPage(d().verificationUri)}>
                            {t("copy page address")}
                          </button>
                          <button class="btn" onClick={() => void navigator.clipboard?.writeText(d().userCode).then(() => toast(t("Code copied")))}>
                            {t("copy code")}
                          </button>
                          <button
                            class="btn"
                            onClick={() => {
                              clearTimeout(pollTimer);
                              setDevice(null);
                              void api.ghDeviceCancel();
                            }}
                          >
                            {t("cancel")}
                          </button>
                        </div>
                      </div>
                    )}
                  </Show>
                </Show>
              </div>
              <div class="ghblock">
                <div class="l">{t("Or a fine-grained personal access token")}</div>
                <div class="d">{t("Give it access to the repositories you work on, with Contents, Pull requests and Checks (read and write).")}</div>
                <div class="keyw">
                  <input
                    class="sin"
                    type={showTok() ? "text" : "password"}
                    placeholder="github_pat_…"
                    autocomplete="off"
                    spellcheck={false}
                    aria-label={t("GitHub token")}
                    value={token()}
                    onInput={(e) => setToken(e.currentTarget.value)}
                    onKeyDown={(e) => e.key === "Enter" && void saveToken()}
                  />
                  <button class="btn" type="button" onClick={() => setShowTok(!showTok())}>
                    {showTok() ? t("hide") : t("show")}
                  </button>
                  <button class="btn pri" disabled={!token().trim() || busy() === "token"} onClick={() => void saveToken()}>
                    {busy() === "token" ? t("checking…") : t("connect")}
                  </button>
                </div>
              </div>
            </>
          }
        >
          <div class="ghs">
            <span class="st done" aria-hidden="true" /> {t("connected as")} <b>@{login()}</b> · {webBase(g().api).replace(/^https?:\/\//, "")} · {t("token in the keychain")}
            <span class="sp" />
            <button class="btn danger" onClick={() => void disconnect()}>
              {t("disconnect")}
            </button>
          </div>
        </Show>
        <Show when={err()}>
          <div class="ce2" role="alert">
            {err()}
          </div>
        </Show>
      </div>

      <div class="sr2">
        <div>
          <div class="l">{t("OAuth app client ID")}</div>
          <div class="d">{t('For "sign in with GitHub". It is public, not a secret.')}</div>
        </div>
        <input class="sin" placeholder="Iv1.…" spellcheck={false} value={g().clientId} aria-label={t("OAuth client ID")} onChange={(e) => set({ clientId: e.currentTarget.value.trim() })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("API base URL")}</div>
          <div class="d">{t("https://api.github.com, or your GitHub Enterprise address ending in /api/v3. A token is saved per address.")}</div>
        </div>
        <div class="col2">
          <input
            class="sin"
            spellcheck={false}
            aria-label={t("API base URL")}
            value={apiText()}
            onInput={(e) => setApiText(e.currentTarget.value)}
            onChange={(e) => {
              const v = e.currentTarget.value.trim().replace(/\/+$/, "");
              if (apiOk(v)) set({ api: v });
            }}
          />
          <Show when={apiText().trim() && !apiOk(apiText().trim().replace(/\/+$/, ""))}>
            <span class="ce2">{t("Use https (http only for this computer).")}</span>
          </Show>
        </div>
      </div>

      <h3 class="memgh">{t("Sessions and pull requests")}</h3>
      <div class="sr2">
        <div>
          <div class="l">{t("Branch prefix")}</div>
          <div class="d">{t("New sessions name their branch from the first message, after this prefix.")}</div>
        </div>
        <div class="col2">
          <input
            class="sin"
            spellcheck={false}
            aria-label={t("branch prefix")}
            value={prefixText()}
            onInput={(e) => setPrefixText(e.currentTarget.value)}
            onChange={(e) => prefixOk(e.currentTarget.value.trim()) && set({ prefix: e.currentTarget.value.trim() })}
          />
          <Show when={!prefixOk(prefixText().trim())}>
            <span class="ce2">{t("Letters, digits, - _ . and /, ending in / or -.")}</span>
          </Show>
        </div>
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Fetch the base before a new session")}</div>
          <div class="d">{t("A new session's branch starts from the remote's latest base. Offline, it starts from the local one and says so.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={g().fetchBase} aria-label={t("fetch the base before a new session")} onClick={() => set({ fetchBase: !g().fetchBase })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Open pull requests as drafts")}</div>
          <div class="d">{t("Reviewers are not asked until you mark it ready on GitHub.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={g().draftPrs} aria-label={t("open pull requests as drafts")} onClick={() => set({ draftPrs: !g().draftPrs })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Merge method")}</div>
          <div class="d">{t('How "merge" lands the pull request on its base branch.')}</div>
        </div>
        <div class="seg" role="group" aria-label={t("merge method")}>
          <For each={[...MERGE_METHODS]}>
            {(m) => (
              <button aria-pressed={g().mergeMethod === m} onClick={() => set({ mergeMethod: m })}>
                {t(m)}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Clean up after merge")}</div>
          <div class="d">{t("Delete the remote branch, the session's worktree and its local branch. NovaCode asks first if the worktree has uncommitted changes.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={g().cleanupAfterMerge} aria-label={t("clean up after merge")} onClick={() => set({ cleanupAfterMerge: !g().cleanupAfterMerge })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Remote")}</div>
          <div class="d">{t("The remote sessions push to.")}</div>
        </div>
        <input class="sin" spellcheck={false} aria-label={t("remote")} value={g().remote} onChange={(e) => /^[A-Za-z0-9._-]{1,64}$/.test(e.currentTarget.value.trim()) && set({ remote: e.currentTarget.value.trim() })} />
      </div>
    </>
  );
}

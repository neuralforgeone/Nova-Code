// Settings › Browser: whether the agent may use the browser, site rules,
// cookies, where links open, and clearing browsing data.

import { For, Show, type JSX } from "solid-js";
import { COOKIE_LABEL, COOKIE_MODES, type BrowserSettings as B } from "../lib/browsercfg";
import { confirmAction } from "../lib/dialog";
import { errText } from "../lib/errtext";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import type { AppState } from "../state";

export function BrowserSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = () => app.settings().browser;
  const set = (p: Partial<B>) => app.actions.setBrowser({ ...s(), ...p });
  const sites = () => Object.entries(s().sites).sort(([a], [b]) => a.localeCompare(b));

  const clear = async () => {
    if (!(await confirmAction(t("Clear browsing data?"), t("Cookies, storage and the cache of NovaCode's browser are deleted."), t("continue"), true))) return;
    if (!(await confirmAction(t("Delete it now?"), t("This cannot be undone."), t("clear browsing data"), true))) return;
    await app.browser.clearData().then(() => toast(t("Browsing data cleared")), (e) => toast(errText(e)));
  };

  return (
    <>
      <h2>{t("Browser")}</h2>
      <p class="sub">
        {t(
          "The editor's Browser tab, and the same browser the agent checks your app with. It has its own profile, apart from NovaCode's window. Pages in it cannot reach NovaCode or your files.",
        )}
      </p>
      <div class="sr2">
        <div>
          <div class="l">{t("Let the agent use the browser")}</div>
          <div class="d">{t("The agent can start the dev server, open pages, click and type, read the console and post screenshots. Applies to sessions that start after this.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={s().enabled} aria-label={t("let the agent use the browser")} onClick={() => set({ enabled: !s().enabled })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Ask before new sites")}</div>
          <div class="d">{t("localhost, 127.0.0.1 and *.localhost are always allowed. Any other site asks first in the chat: allow once, always allow, or block.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={s().askNewSites} aria-label={t("ask before new sites")} disabled={!s().enabled} onClick={() => set({ askNewSites: !s().askNewSites })} />
      </div>
      <h3 class="memgh">{t("Sites")}</h3>
      <p class="sub sm">{t("Your answers to “always allow” and “block”.")}</p>
      <Show when={sites().length} fallback={<div class="noresult">{t("No sites yet.")}</div>}>
        <div class="sitelist">
          <For each={sites()}>
            {([origin, rule]) => (
              <div class="siterow">
                <span class="so">{origin}</span>
                <span class="sr3" classList={{ block: rule === "block" }}>
                  {rule === "allow" ? t("allowed") : t("blocked")}
                </span>
                <button
                  class="btn"
                  onClick={() => {
                    const next = { ...s().sites };
                    delete next[origin];
                    set({ sites: next });
                  }}
                >
                  {t("remove")}
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <h3 class="memgh">{t("Pages")}</h3>
      <div class="sr2">
        <div>
          <div class="l">{t("Keep cookies")}</div>
          <div class="d">{t("Until quit clears them every time NovaCode closes. Never opens every page in a private profile.")}</div>
        </div>
        <div class="seg" role="group" aria-label={t("keep cookies")}>
          <For each={[...COOKIE_MODES]}>
            {(m) => (
              <button aria-pressed={s().cookies === m} onClick={() => set({ cookies: m })}>
                {t(COOKIE_LABEL[m])}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Open links in")}</div>
          <div class="d">{t("Where a link that opens a new window goes.")}</div>
        </div>
        <div class="seg" role="group" aria-label={t("open links in")}>
          <button aria-pressed={s().openLinks === "novacode"} onClick={() => set({ openLinks: "novacode" })}>
            {t("NovaCode browser")}
          </button>
          <button aria-pressed={s().openLinks === "default"} onClick={() => set({ openLinks: "default" })}>
            {t("default browser")}
          </button>
        </div>
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Clear browsing data")}</div>
          <div class="d">{t("Deletes cookies, storage and the cache. Asks twice.")}</div>
        </div>
        <button class="btn danger" onClick={() => void clear()}>
          {t("clear browsing data")}
        </button>
      </div>
    </>
  );
}

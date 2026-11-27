// Settings › Browser: whether the agent may use the browser, site rules,
// cookies, where links open, and clearing browsing data.

import { For, Show, type JSX } from "solid-js";
import { COOKIE_LABEL, COOKIE_MODES, type BrowserSettings as B } from "../lib/browsercfg";
import { confirmAction } from "../lib/dialog";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

export function BrowserSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = () => app.settings().browser;
  const set = (p: Partial<B>) => app.actions.setBrowser({ ...s(), ...p });
  const sites = () => Object.entries(s().sites).sort(([a], [b]) => a.localeCompare(b));

  const clear = async () => {
    if (!(await confirmAction("Clear browsing data?", "Cookies, storage and the cache of NovaCode's browser are deleted.", "continue", true))) return;
    if (!(await confirmAction("Delete it now?", "This cannot be undone.", "clear browsing data", true))) return;
    await app.browser.clearData().catch(() => {});
    toast("Browsing data cleared");
  };

  return (
    <>
      <h2>Browser</h2>
      <p class="sub">
        The editor's Browser tab, and the same browser the agent checks your app with. It has its own profile, apart from NovaCode's window. Pages in it cannot reach
        NovaCode or your files.
      </p>
      <div class="sr2">
        <div>
          <div class="l">Let the agent use the browser</div>
          <div class="d">The agent can start the dev server, open pages, click and type, read the console and post screenshots. Applies to sessions that start after this.</div>
        </div>
        <button class="tg" role="switch" aria-checked={s().enabled} aria-label="let the agent use the browser" onClick={() => set({ enabled: !s().enabled })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">Ask before new sites</div>
          <div class="d">localhost, 127.0.0.1 and *.localhost are always allowed. Any other site asks first in the chat: allow once, always allow, or block.</div>
        </div>
        <button class="tg" role="switch" aria-checked={s().askNewSites} aria-label="ask before new sites" disabled={!s().enabled} onClick={() => set({ askNewSites: !s().askNewSites })} />
      </div>
      <h3 class="memgh">Sites</h3>
      <p class="sub sm">Your answers to “always allow” and “block”.</p>
      <Show when={sites().length} fallback={<div class="noresult">No sites yet.</div>}>
        <div class="sitelist">
          <For each={sites()}>
            {([origin, rule]) => (
              <div class="siterow">
                <span class="so">{origin}</span>
                <span class="sr3" classList={{ block: rule === "block" }}>
                  {rule === "allow" ? "allowed" : "blocked"}
                </span>
                <button
                  class="btn"
                  onClick={() => {
                    const next = { ...s().sites };
                    delete next[origin];
                    set({ sites: next });
                  }}
                >
                  remove
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <h3 class="memgh">Pages</h3>
      <div class="sr2">
        <div>
          <div class="l">Keep cookies</div>
          <div class="d">Until quit clears them every time NovaCode closes. Never opens every page in a private profile.</div>
        </div>
        <div class="seg" role="group" aria-label="keep cookies">
          <For each={[...COOKIE_MODES]}>
            {(m) => (
              <button aria-pressed={s().cookies === m} onClick={() => set({ cookies: m })}>
                {COOKIE_LABEL[m]}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="sr2">
        <div>
          <div class="l">Open links in</div>
          <div class="d">Where a link that opens a new window goes.</div>
        </div>
        <div class="seg" role="group" aria-label="open links in">
          <button aria-pressed={s().openLinks === "novacode"} onClick={() => set({ openLinks: "novacode" })}>
            NovaCode browser
          </button>
          <button aria-pressed={s().openLinks === "default"} onClick={() => set({ openLinks: "default" })}>
            default browser
          </button>
        </div>
      </div>
      <div class="sr2">
        <div>
          <div class="l">Clear browsing data</div>
          <div class="d">Deletes cookies, storage and the cache. Asks twice.</div>
        </div>
        <button class="btn danger" onClick={() => void clear()}>
          clear browsing data
        </button>
      </div>
    </>
  );
}

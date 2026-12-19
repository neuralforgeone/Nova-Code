# Browser and verification

The editor's Browser tab, and the same browser the agent checks your app with:
dev servers, page actions, screenshots in the chat, the element picker, site
permissions, and how pages are kept away from NovaCode itself.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Browser webview | `src-tauri/src/browser.rs` | A child webview (`browser`) in the main window, through Tauri's multi-webview (`unstable` feature). It has its own profile folder, follows the Browser tab, and refuses to load the app's own URLs. |
| DevTools bridge | `browser.rs: cdp`, `listen` | WebView2's `CallDevToolsProtocolMethod` through webview2-com, from Rust. Console messages, page errors and loads stream back on a channel. |
| Dev servers | `src-tauri/src/devserver.rs` | One per session, from the environment's dev-server command, run in the session's folder. Streams output, finds the printed address, and kills the process tree on stop and at quit. |
| Agent tools | `sidecar/browsertools.ts` | browser_navigate, browser_snapshot, browser_click, browser_type, browser_press, browser_resize, browser_scroll, browser_wait_for, browser_screenshot, browser_console and dev_server_start. Native tools in NovaCode's loop and in-process MCP tools on the SDK path. |
| Browser store | `src/lib/browser.ts`, `pagejs.ts` | Runs the agent's calls: site permission, take over and stop, the visible cursor, the picker, screenshots and dev-server state. |
| UI | `BrowserView.tsx`, `DevServerPanel.tsx`, `BrowserSettings.tsx`, thread cards | The Browser tab, the Dev server tab, Settings › Browser, screenshot and site cards, composer chips. |

## How a call flows

1. **Sidecar:** the agent calls a browser tool; the sidecar emits `browser_call {id, op, args}` and waits.
2. **UI checks:** the switch in Settings › Browser, whether the user stopped the browser for this run, take over (waits until handed back), and the site rule.
3. **Run:** the UI runs the call through the core's DevTools bridge.
4. **Answer:** the UI sends `browser_result {id, ok, text, page?}`. `text` is NovaCode's own words; `page` holds text from the page, which the sidecar wraps in `<untrusted_page_content origin="…">` with a note that it is data, not instructions.

The system prompt says the same, and forbids credentials on sites that are not on this computer.

**Typing:** `browser_type` with a ref clicks that field and types into it. Without a ref it types into the focused field, and refuses when no editable field has focus.

**Shadow roots:** the snapshot and the focused field reach into open shadow roots and same-origin frames, so editors inside shadow roots (contenteditable, role="textbox") are found and typed into; hidden form fields (zero size, display none, `hidden`, under `aria-hidden`) are skipped and get no ref.

**Clicks:** `browser_click` reports a dialog or menu the click opened, by kind and name, in the page part of the answer; the agent is told to close or use it before it clicks elsewhere.

## Security

- **No IPC for pages:** the app has an ACL manifest (`build.rs` → `tauri_build::AppManifest`) generated from `generate_handler!`, so every command needs a permission. The permission set `app-ui` is granted only to the webviews `main` and `mini` (`capabilities/default.json` uses `webviews`, not `windows`). Without the manifest, Tauri would skip the ACL for app commands whenever the page URL counts as local.
- **No app URLs in the browser:** `on_navigation` and `browser_open` refuse the app's dev-server origin, `tauri.localhost`, `ipc.localhost`, `asset.localhost`, `*.tauri.localhost` and non-http schemes. file: is allowed in debug builds only, for the IPC probe. A Rust test covers the list.
- **IPC probe:** `test-fixtures/nova-api/web/ipc-probe.html` tries `read_file`, `secret_has` and `state_load` from inside the browser; every call must be refused.
- **Credentials:** browser_type refuses password fields on any origin that is not localhost, 127.0.0.1, [::1] or *.localhost. Tool results never echo typed text, and the visible cursor masks it.
- **Own profile:** "until quit" (the default) uses app data `browser-session/`, emptied when the browser opens and at quit; "always" uses `browser-profile/`; "never" runs incognito. "Clear browsing data" asks twice, then deletes both folders.
- **Site permissions:** local origins are always allowed. Anywhere else the agent asks first, with a card in the thread (allow once, always allow, block). The rule is checked before every page call, so a click or redirect onto another site asks before the agent reads or types there.
- **Page text stays fenced:** titles and clicked element labels come back inside the untrusted part.
- **The dev server is approved:** dev_server_start runs a command from the repo, so it asks like run_command, unless a dev server for this session's folder is already running, which the agent is told to reuse. A server another folder of the project runs is not reused: each session gets its own.
- **Test override:** `NOVA_TEST_EXTERNAL_ORIGIN` treats one local origin as external, in debug builds only.

## The Browser tab

- **Toolbar:** back, forward, reload, address bar, viewport menu (Responsive, Mobile 375, Tablet 768, Desktop 1280), pick element, screenshot to chat, console error count, settings menu and stop dev server.
- **Native layer:** the page is a native webview over the tab. It is never hidden, because a hidden page does not paint and its DevTools calls never answer. When the page is not on screen (another project's session has it, the Browser tab is not shown, or settings, the palette, a dialog, a chat menu, a toolbar menu or the lightbox covers it) the core parks it off screen at its size (`PARK_X` in `browser.ts`, `browser_place` with `shown: false` in `browser.rs`). A parked page stays painted at its size, and it cannot take clicks or show over NovaCode because it is outside the window. A DevTools call that gets no answer says the page is off screen.
- **While the agent drives:** an amber banner says what it is doing, with "take over" and "stop"; a cursor drawn in the page shows clicks and typing. Take over makes the agent's next browser call wait until "hand back". Stop fails every remaining browser call in the run with a clear message.
- **One owner at a time:** the browser belongs to the session driving it. Another session's call waits ("Browser busy with <session>") until the first run ends or the user stops it.

## Screenshots and the picker

- Screenshots go to app data `shots/<session>/<time>.png`, never into the repo. The agent's screenshot lands in the thread as a card; "Screenshot to chat" attaches one to the composer.
- A session's screenshot is taken whether or not its page is on screen, because the page is parked, not hidden (see Native layer). It is a `Page.captureScreenshot` over the DevTools bridge; a page that does not answer reports "The browser page was not drawing … Try again." when it is off screen, instead of a bare timeout.
- The picker highlights on hover and picks on click (the page does not get the click; Escape cancels). The pick becomes a composer chip with the selector, the element's text, trimmed outer HTML and a cropped screenshot.

## Dev servers

- **Command:** the environment's dev-server command (Settings › Environments; "Detect from repo" fills it from package.json), else detected from the session's folder.
- **Variables:** the environment's variables and keychain secrets, resolved in the core. Secret values are redacted in the Dev server log.
- **Address:** the first local address the server prints is offered as "open in the Browser tab". dev_server_start waits up to 20 s for it.
- **Reuse:** a dev server already running for the session's folder (or the session's own, if it moved folders) is reused by the palette command and by the agent. A server another folder of the same project runs serves those files, so each session starts its own; if that start fails, the agent is told which folder the other server serves.
- **Resize:** browser_resize sets the page's viewport with a device-metrics override (CSS px, clamped to 240–3840 × 240–2160); width 0 clears it. The override is cleared when the agent's run ends, so the panel is not left at a phone width.

## macOS and Linux

The tab, the webview and the dev servers are cross-platform Tauri; driving pages is not. `cdp` returns an error on macOS and Linux.

- **macOS (WKWebView):** no DevTools protocol for an embedder. `evaluateJavaScript:`/`callAsyncJavaScript:` can run the page scripts and `takeSnapshot(with:)` gives screenshots, but input would be synthetic DOM events.
- **Linux (WebKitGTK):** `webkit_web_view_evaluate_javascript` and `webkit_web_view_get_snapshot` cover scripts and screenshots, with the same synthetic-input limit.
- **Possible fallback:** a bundled headless Chromium driven over CDP, streaming frames into the tab, for trusted input at about 150 MB per platform.

## Testing

- `src/lib/browser.test.ts` drives the store with a fake core API; `sidecar/browser-tools.test.ts` runs the scripted browser check through the native loop with a fake bridge.
- The fixture `test-fixtures/nova-api/web/server.mjs` is a sign-in page with no dependencies (`npm run dev`); its test user is in `src/users.rs`. Sending "check the login page" to the scripted demo runs the full check: start the dev server, open /login, snapshot, sign in, wait for "Signed in", post a screenshot.
- Tests never open external sites.

# Browser and verification

The editor's Browser tab, and the same browser the agent checks your app with:
dev servers, page actions, screenshots in the chat, the element picker, site
permissions, and how pages are kept away from NovaCode itself.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Browser webview | `src-tauri/src/browser.rs` | A child webview (`browser`) in the main window, through Tauri's multi-webview (`unstable` feature). It has its own profile folder, follows the Browser tab, and refuses to load the app's own URLs. |
| DevTools bridge | `browser.rs: cdp`, `listen` | WebView2's `CallDevToolsProtocolMethod` through webview2-com, from Rust. Console messages, failed requests, page errors, loads, route changes and dialogs stream back on a channel (`EVENTS`, `listen_native`). |
| The bridge on macOS | `src-tauri/src/browser/mac.rs`, `input.js`, `console.js` | Answers the same calls, with the same JSON, from WebKit's own API (see macOS below). |
| Dev servers | `src-tauri/src/devserver.rs` | One per session, from the environment's dev-server command, run in the session's folder. Streams output, finds the printed address, and kills the process tree on stop and at quit. |
| Agent tools | `sidecar/browsertools.ts` | browser_navigate, browser_snapshot, browser_click, browser_type, browser_press, browser_resize, browser_scroll, browser_wait_for, browser_screenshot, browser_console and dev_server_start. Native tools in NovaCode's loop and in-process MCP tools on the SDK path. |
| Browser store | `src/lib/browser.ts` | The tab's state (address, loads, dialogs, what covers the page) and the agent's calls: site permission, take over and stop, the visible cursor, the picker, screenshots and dev-server state. |
| Page scripts | `src/lib/pagejs.ts`, `pagekeys.ts`, `pageconsole.ts` | What runs in the page: the snapshot, where a click lands, typing, scrolling, waiting, the picker; NovaCode's shortcuts; and the console as text. |
| UI | `BrowserView.tsx`, `DevServerPanel.tsx`, `BrowserSettings.tsx`, thread cards | The Browser tab, the Dev server tab, Settings › Browser, screenshot and site cards, composer chips. |

## How a call flows

1. **Sidecar:** the agent calls a browser tool; the sidecar emits `browser_call {id, op, args}` and waits.
2. **UI checks:** the switch in Settings › Browser, whether the user stopped the browser for this run, take over (waits until handed back), and the site rule.
3. **Run:** the UI runs the call through the core's DevTools bridge.
4. **Answer:** the UI sends `browser_result {id, ok, text, page?}`. `text` is NovaCode's own words; `page` holds text from the page, which the sidecar wraps in `<untrusted_page_content origin="…">` with a note that it is data, not instructions.

The system prompt says the same, and forbids credentials on sites that are not on this computer.

**Reading:** the snapshot lists things to use (with a ref and their state: checked, disabled, expanded, the value, a list's options), named containers and the text between them in reading order, as the page is drawn: slots and shadow trees, code line by line. A page of more than 400 lines is read in windows that start at the top of the visible part, and the answer says how many lines are above and below.

**Typing:** `browser_type` with a ref clicks that field and types into it. Without a ref it types into the focused field, and refuses when no editable field has focus. A list gets the option with that text, a date or color field its value, a row of one-character boxes one character each. Afterwards the field is read back, and the answer says when it holds something else; Enter follows only when the text landed.

**Shadow roots:** the snapshot and the focused field reach into open shadow roots and same-origin frames, so editors inside shadow roots (contenteditable, role="textbox") are found and typed into; hidden form fields (zero size, display none, `hidden`, under `aria-hidden`) are skipped and get no ref.

**Where a click lands:** `centerJs` finds the point again right before the click, because elements move. When something covers the element, or it is hidden or disabled, nothing is clicked and the answer names the reason. A list is only focused and a file field is refused: both would open a window of the system.

**Dialogs a page opens:** alert, confirm, prompt and "leave this page?" stop the page, and no DevTools call is answered until somebody answers them. `cdp` in `browser.ts` therefore gives up as soon as one opens. An alert is closed; for the others the agent is told that `browser_press` Enter accepts, Escape dismisses, and `browser_type` answers a prompt. While no agent acts they are the user's.

**Clicks:** `browser_click` reports a dialog or menu the click opened, by kind and name, in the page part of the answer; the agent is told to close or use it before it clicks elsewhere.

## Security

- **No IPC for pages:** the app has an ACL manifest (`build.rs` → `tauri_build::AppManifest`) generated from `generate_handler!`, so every command needs a permission. The permission set `app-ui` is granted only to the webviews `main` and `mini` (`capabilities/default.json` uses `webviews`, not `windows`). Without the manifest, Tauri would skip the ACL for app commands whenever the page URL counts as local.
- **No app URLs in the browser:** `on_navigation` and `browser_open` refuse the app's dev-server origin, `tauri.localhost`, `ipc.localhost`, `asset.localhost`, `*.tauri.localhost` and non-http schemes. file: is allowed in debug builds only, for the IPC probe. A Rust test covers the list. On macOS the rule also sees the frames inside a page, so `about:srcdoc`, blob: and data: are let through there (`frame_content`).
- **IPC probe:** `test-fixtures/nova-api/web/ipc-probe.html` tries `read_file`, `secret_has` and `state_load` from inside the browser; every call must be refused.
- **Credentials:** browser_type refuses password fields on any origin that is not localhost, 127.0.0.1, [::1] or *.localhost. Tool results never echo typed text, and the visible cursor masks it.
- **Own profile:** "until quit" (the default) uses app data `browser-session/`, emptied at start and at quit; "always" uses `browser-profile/`; "never" runs incognito. "Clear browsing data" asks twice, then deletes both folders. WebKit takes no folder, so on macOS "always" uses a data store with an identifier of its own (`KEPT_STORE`, macOS 14 and later; before that it acts like "until quit"), and the other two keep everything in memory. The default store belongs to NovaCode's window and is never cleared. "Delete all NovaCode data" clears the browser's store before the restart, because it is not in app data.
- **Site permissions:** local origins are always allowed. Anywhere else the agent asks first, with a card in the thread (allow once, always allow, block). The rule is checked before every page call, so a click or redirect onto another site asks before the agent reads or types there.
- **Page text stays fenced:** titles and clicked element labels come back inside the untrusted part.
- **The dev server is approved:** dev_server_start runs a command from the repo, so it asks like run_command, unless a dev server for this session's folder is already running, which the agent is told to reuse. A server another folder of the project runs is not reused: each session gets its own.
- **Test override:** `NOVA_TEST_EXTERNAL_ORIGIN` treats one local origin as external, in debug builds only.

## The Browser tab

- **Toolbar:** back, forward, reload or stop, address bar, viewport menu (Responsive, Mobile 375, Tablet 768, Desktop 1280), pick element, screenshot to chat, console error count, settings menu and stop dev server. A viewport wider than the panel is held with a device-metrics override and drawn smaller (`hold`); DevTools takes the pointer where it is drawn, so `mouseClick` scales it.
- **Address:** the bar shows where the page is, also after a route change inside it and for an address that did not open, and keeps what the user is typing.
- **Loads:** a load that failed or was stopped is reported by the core (`listen_native`, on macOS `Loads`). Chromium shows an error page of its own; its address (`chrome-error://`) is never shown, and it tries again by itself.
- **Shortcuts:** a script in a world of its own (`pagekeys.ts`) passes on the presses that NovaCode uses and the page did not. The page cannot see its binding, and presses a page makes up are not trusted. The agent's own presses are ignored.
- **Closing the tab** closes the page (`tabClosed`), or a video would play on where nobody can find it. An agent keeps the page until its run ends.
- **Native layer:** the page is a native webview over the tab. It is never hidden, because a hidden page does not paint and its DevTools calls never answer. When the page is not on screen (another project's session has it, the Browser tab is not shown, or settings, the palette, a dialog, a chat menu, a toolbar menu or the lightbox covers it, or a pane is being moved) the core parks it off screen at its size (`PARK_X` in `browser.ts`, `browser_place` with `shown: false` in `browser.rs`). A parked page stays painted at its size, and it cannot take clicks or show over NovaCode because it is outside the window. A DevTools call that gets no answer says the page is off screen. Before something covers the page a picture of it is taken (`freeze`) and stands in for it, so the tab does not go blank. On Windows a page whose tab is not on screen is muted, and a parked page gives the keyboard back.
- **While the agent drives:** an amber banner says what it is doing, with "take over" and "stop"; a cursor drawn in the page shows clicks and typing. Take over makes the agent's next browser call wait until "hand back". Stop fails every remaining browser call in the run with a clear message. When the run ends, its takeover, its open site cards and the cursor in the page go too; a call that was still waiting does nothing.
- **One owner at a time:** the browser belongs to the session driving it. Another session's call waits ("Browser busy with <session>") until the first run ends or the user stops it.

## Screenshots and the picker

- Screenshots go to app data `shots/<session>/<time>.png`, never into the repo. The agent's screenshot lands in the thread as a card; "Screenshot to chat" attaches one to the composer.
- A session's screenshot is taken whether or not its page is on screen, because the page is parked, not hidden (see Native layer). It is a `Page.captureScreenshot` over the DevTools bridge; a page that does not answer reports "The browser page was not drawing … Try again." when it is off screen, instead of a bare timeout.
- The picker highlights on hover and picks on click (the page does not get the click; Escape cancels). The pick becomes a composer chip with the selector, the element's text, trimmed outer HTML and a cropped screenshot.

## Dev servers

- **Command:** the environment's dev-server command (Settings › Environments; "Detect from repo" fills it from package.json), else detected from the session's folder.
- **Variables:** the environment's variables and keychain secrets, resolved in the core. Secret values are redacted in the Dev server log.
- **Address:** the first local address the server prints (http or https, also `[::1]`) is offered as "open in the Browser tab". dev_server_start waits up to 20 s for it, and a second call goes on waiting instead of starting the server anew.
- **Shown:** `devOf` gives a session its own server or the one another session started in the same folder.
- **Reuse:** a dev server already running for the session's folder (or the session's own, if it moved folders) is reused by the palette command and by the agent. A server another folder of the same project runs serves those files, so each session starts its own; if that start fails, the agent is told which folder the other server serves.
- **Resize:** browser_resize sets the page's viewport with a device-metrics override (CSS px, clamped to 240–3840 × 240–2160); width 0 clears it. The override is cleared when the agent's run ends, so the panel is not left at a phone width.

## macOS

WKWebView gives an app no DevTools protocol. `browser/mac.rs` answers the methods `browser.ts` uses and nothing else; a method it does not know is an error. A new DevTools call in `browser.ts` needs an answer there too.

| Call | On macOS |
| --- | --- |
| `Runtime.evaluate` | `evaluateJavaScript` in WebKit's client world: the same DOM as the page, but the page cannot see or replace our scripts and their globals. |
| `Page.captureScreenshot` | `takeSnapshot`, with the clip moved from document to view coordinates and cut to the visible part. |
| `Page.getLayoutMetrics`, `Page.reload` | Page JavaScript, and `reload`. |
| `Input.dispatchMouseEvent` | An `NSEvent` given straight to the web view. The page gets trusted events; the pointer, the active app and the keyboard focus do not move. |
| `Input.dispatchKeyEvent` | DOM events and then what a browser does for the key (`input.js`): editing commands, Tab order, form submission, scrolling. |
| `Input.insertText` | `insertText:replacementRange:`, as from an input method, so it also reaches frames from other sites. |
| `Emulation.*` | The webview is sized to the held size. When that is larger than the panel it is shrunk with `pageZoom`, because a larger webview would cover NovaCode (`fit`). |
| Console and errors | `console.js`, added to every page, posts to a script message handler. The page can post there too, so only console lines and errors are read from it. |
| Loads and addresses | Tauri's `on_page_load`, which reports what WebKit did, not what the page says. Site rules depend on the address. |
| Loads that start or fail | A delegate in front of wry's (`Loads`) sends the `load` events. Unlike Chromium, WebKit shows no error page, so the user gets a toast. |

Why it is built this way:

- **Keys are not `NSEvent`s:** AppKit sends a key the page did not use on to the app, where it would reach the chat or a NovaCode shortcut.
- **Keyboard focus stays with the user:** a page may not become the window's first responder by itself (`_setShouldSuppressFirstResponderChanges:`), or what the user types in the chat would go to the page. WebKit then leaves out some focus events, and `input.js` sends those.
- **A select gets no native click:** it would open a system menu that holds the app until somebody closes it. The click focuses it, and arrow keys, letters or browser_type choose an option.
- **No undo:** the page shares its undo list with NovaCode's window. The agent's edits stay off it, and Control+z and Meta+z only do what the page itself does with them.
- **Plain http:** macOS refuses http pages to a bundled app, except on localhost and IP addresses. `src-tauri/Info.plist` allows them for web content, so `*.localhost` and http sites open as they do on Windows.
- **Private WebKit methods:** three, each checked before use, with a fallback or a smaller loss without it: the one above, `_doAfterProcessingAllPendingMouseEvents:` (when a click has been handled) and `_setWindowOcclusionDetectionEnabled:` (a page behind other windows keeps painting).

Differences from Windows:

- Key events are not trusted (`isTrusted` is false). Keys do not reach frames from another site; clicks and browser_type do, though macOS may curl typed quotes and join dashes there (`input.js` prevents that everywhere else).
- `:hover` and `:focus` styles do not show while the user is not in the page, and a click does not focus a button or checkbox, as in Safari.
- `alert`, `confirm` and `prompt` do not show: the page goes on as if they were cancelled.
- A route change inside a page shows in the address bar with the next load or browser tool, back and forward are always on, and a page keeps its sound while its tab is hidden.
- NovaCode's shortcuts come from the menu, not from `pagekeys.ts`.
- Copy and cut keys do nothing by themselves, so the user's clipboard stays as it is.

## Linux

The tab, the webview and the dev servers work; driving pages does not, and `cdp` returns an error. `webkit_web_view_evaluate_javascript` and `webkit_web_view_get_snapshot` would cover scripts and screenshots. Another way is a bundled headless Chromium driven over CDP, streaming frames into the tab, at about 150 MB.

## Testing

- `src/lib/browser.test.ts`, `browser-state.test.ts` and `browser-dev.test.ts` drive the store with a fake core API (`browser-testkit.ts`); `sidecar/browser-tools.test.ts` runs the scripted browser check through the native loop with a fake bridge.
- The fixture `test-fixtures/nova-api/web/server.mjs` is a sign-in page with no dependencies (`npm run dev`); its test user is in `src/users.rs`. Sending "check the login page" to the scripted demo runs the full check: start the dev server, open /login, snapshot, sign in, wait for "Signed in", post a screenshot.
- `src/lib/*.real.test.ts` run the store and the page scripts on a real page: headless Edge or Chrome behind the same core API (`realpage-testkit.ts`). They are skipped where neither is installed, and in CI. New page behaviour is tested there; a hand-made DOM does not scroll, cover or focus anything.
- Windows: a small app with a window far off screen that is not focusable and not in the taskbar can load `browser.rs` and take the calls of `browser.ts`, so WebView2 itself is checked without anything on screen.
- macOS: `mac.rs` has unit tests for its pure parts, and `src/lib/macpage.test.ts` runs `input.js` and `console.js` against stand-ins for the DOM. What WebKit does with them needs a real WKWebView: a small app with activation policy "prohibited" and a window that is never shown can load `browser.rs` and take the calls of `browser.ts`.
- Tests never open external sites.

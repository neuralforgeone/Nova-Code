# Releasing NovaCode

How a release build is made, what it ships, how signing and updates are wired,
and what each platform still needs before a signed build installs and updates
itself.

## Build a release

```
pnpm install
pnpm tauri build      # the standard Tauri command: installers, sidecar bundled
pnpm release          # Windows, no installer: target/release/novacode.exe + resources, plus the signing hook
pnpm release:bundle   # installers plus the signing hook (NSIS/MSI on Windows, dmg/app on macOS, deb/AppImage on Linux)
```

`pnpm release` and `pnpm release:bundle` also pass `--locked` to cargo, so the
build uses the crates in `Cargo.lock`, as CI tested them.

All three bundle the sidecar: `beforeBuildCommand` in `src-tauri/tauri.conf.json`
is `pnpm build && node scripts/release-prep.mjs`.

1. `scripts/release-prep.mjs` fills `src-tauri/resources/`. That folder is
   git-ignored and made fresh on every build:
   - `sidecar/main.mjs`: the agent sidecar, bundled with Vite. The Claude
     Agent SDK stays a separate package.
   - `sidecar/node_modules/@anthropic-ai/claude-agent-sdk` and its engine for
     this OS (`…-win32-x64`, `…-darwin-arm64`, …), copied as real files.
   - `node/node(.exe)`: a copy of the Node that runs the script. Nothing is
     downloaded, so build with the Node you want to ship (22.6 or newer).
   - `sample/nova-api`: the sample project the scripted demo works on.
2. `src-tauri/tauri.conf.json` ships those folders as resources. Dev, test and
   clippy builds never run the prep, so `build.rs` puts a `PLACEHOLDER.txt` in
   each empty folder and tauri-build finds every path.
   The prep exits with an error if the Agent SDK or its engine for this OS is
   missing, so a release cannot ship without Claude models.
   `src-tauri/tauri.release.conf.json` adds only the signing hook.
   `scripts/release.mjs` runs `tauri build` with `--remap-path-prefix` for the
   home folder, the Cargo home and the repo, so no path of the build machine is
   left in the binary. Dev builds keep their paths.
3. The release exe runs its own Node and sidecar from its resource folder. It
   never uses a system Node or the repo checkout; the dev fallback in
   `agent.rs: locate` is compiled into debug builds only.

**Size.** The Agent SDK's engine binary is about 400 MB and Node adds about
90 MB, so a Windows build folder is about 500 MB. Options: keep it; ship the
engine as a separate optional download for Anthropic users; or build without
Anthropic models by deleting the SDK folder from resources (NovaCode then
reports that Anthropic models are not in this build).

**Installers.** Tauri downloads NSIS and WiX the first time `pnpm
release:bundle` runs on Windows (into `%LOCALAPPDATA%\tauri`). Check installer
size, install and uninstall on the build machine (see the checklist).

## Provider list notes


## Code signing

No certificate is in the repo. Signing turns on from environment variables, set
in your shell or as CI secrets.

### Windows (Authenticode)

Tauri calls `scripts/sign-windows.mjs` for every file it signs (the exe and the
installers), through `bundle.windows.signCommand`.

- `NOVA_WIN_SIGN=signtool` and `NOVA_WIN_CERT_THUMBPRINT=<sha1>` sign with a
  certificate from the Windows certificate store. An EV certificate on a
  hardware token works here.
- `NOVA_WIN_TIMESTAMP_URL` is optional; the default is DigiCert's timestamp
  server.
- `NOVA_WIN_SIGN=command` and `NOVA_WIN_SIGN_COMMAND="… {file} …"` run your own
  signer instead (Azure Trusted Signing, SignPath, a cloud HSM).
- Without `NOVA_WIN_SIGN`, the build stays unsigned and says so.

Signing runs only when bundling (`pnpm release:bundle`). It needs a code-signing
certificate; EV vetting can take weeks.

### macOS (Developer ID and notarization)

The Tauri bundler reads these variables itself: `APPLE_CERTIFICATE` (base64 of
the .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for
notarization either `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and
`APPLE_TEAM_ID`, or `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH`.

The sidecar's Node binary and the SDK engine are extra executables inside the
app; they must be signed with the hardened runtime too. Check `codesign
--verify --deep --strict` and `spctl -a -vv` on a Mac. This needs an Apple
Developer account and a Developer ID Application certificate.

### Linux

There is no platform signing. Publish checksums, and optionally GPG-sign the
AppImage and .deb.

## Auto-update

- The app uses `tauri-plugin-updater`, wrapped by `src-tauri/src/updates.rs`:
  check, download (the minisign signature is verified; a bad signature is
  refused), then install when the user restarts from Settings › About or when
  NovaCode quits.
- **Endpoint.** None ships; it is set in Settings › About (or as a default in
  your build). `{{channel}}` in the address becomes `stable` or `beta`.
- **Public key.** From the build: `NOVA_UPDATER_PUBKEY` at compile time, or
  `plugins.updater.pubkey` in `tauri.conf.json`. Without a key the app reports
  that it cannot update itself; it never installs unsigned updates.
- **Signing updates.** `pnpm tauri signer generate` makes the key pair. Keep the
  private key out of the repo (`TAURI_SIGNING_PRIVATE_KEY`,
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as CI secrets). With
  `bundle.createUpdaterArtifacts`, the bundler signs the installers. Publish a
  `latest.json` like the one in `test-fixtures/release-server/server.mjs`.
- **On Windows,** an update runs the downloaded NSIS or MSI installer and quits
  NovaCode; the installer restarts it.
- **Plain http.** `dangerousInsecureTransportProtocol` is on in
  `tauri.conf.json` only so that NovaCode's own rule applies: https everywhere,
  and plain http only to this computer (127.0.0.1, localhost), for both the
  feed and the download.
- **Testing locally:** build a release exe with a throw-away key and point the
  endpoint at `test-fixtures/release-server/server.mjs`.

You need update hosting (any static host for `latest.json` and the installers),
an update key pair, and a decision on stable and beta channels.

## Crash reports

- Opt-in, off by default, and asked about in onboarding. No endpoint ships.
- The user sees each report before it is sent. Paths become repo-relative
  inside an open project, or the file name only; keys, tokens and long quoted
  text are removed. `os` is the OS name, version and web view version only.
- Captured: window errors, unhandled rejections, the agent process exiting with
  an error, and Rust-core panics. The panic hook (`src-tauri/src/crash.rs`)
  writes `crash-pending.json` in the app data folder only while the setting is
  on. The UI reads it once with `crash_take_pending`, redacts it and queues it.
  `crash_test_panic` panics on a background thread in debug builds only.
- Delivery is a JSON POST from the Rust core (`crash_send`). Publish a privacy
  notice with your endpoint.

## Performance budgets

| Budget | Target | Reference measurement (Windows 11, release exe, one project open) |
| --- | --- | --- |
| Idle CPU, 60 s, nothing running | under 1 % of one core, every NovaCode process | 0.26 %, including two terminal shells |
| RAM, idle, one project open | NovaCode, WebView2 and the sidecar under 600 MB working set | 527 MB (NovaCode 35, WebView2 446, sidecar 46) |
| Cold start to the first frame | under 1 s | 0.31 s |
| Cold start to usable, boot animation on | the animation's length plus under 0.5 s | 2.11 s (1.8 s animation) |
| Cold start to usable, animation off or reduced motion | under 1 s | 0.31 s |
| Largest JS chunk | under 500 kB (no Vite warning) | 414 kB (CodeMirror core) |

Terminals are not budgeted: they are the user's own shell.

**Measuring.** The app writes boot timings to `window.__novaBoot` (`mountedAt`,
`animEndAt`, `overlayGoneAt`, in ms after navigation start). Idle CPU and RAM
come from summing `TotalProcessorTime` and `WorkingSet64` over novacode.exe and
its child processes. The WebView2 share is the browser engine's floor for this
UI; Tauri does not expose fewer WebView processes on Windows.

## Per-OS checklist

| Item | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Release build runs without a checkout (bundled Node and sidecar) | done | build and run on a Mac | build and run on Linux |
| SDK engine for the OS copied by release-prep | done (`win32-x64`) | check `darwin-arm64` and `darwin-x64` | check `linux-x64` (and `-musl` for Alpine) |
| Installer built (NSIS/MSI, dmg, deb/AppImage) | `pnpm release:bundle` | `pnpm release:bundle` on a Mac | `pnpm release:bundle` on Linux |
| Code signing | wired (`NOVA_WIN_SIGN…`), needs a certificate | wired (`APPLE_…`), sign Node and the engine too | checksums or GPG |
| Notarization | n/a | needs an Apple Developer account | n/a |
| Install, launch, uninstall checked | to do | to do | to do |
| Auto-update end to end with a real installer | to do | to do | AppImage updates itself; .deb needs the package manager |
| WebView | WebView2 (preinstalled on Windows 11) | WKWebView | WebKitGTK 4.1 (a .deb dependency) |
| Keychain | Windows Credential Manager | macOS Keychain: check the first-use prompt | Secret Service (gnome-keyring or KWallet) must run |
| Built-in browser automation | WebView2 | not available (see [docs/dev/browser.md](dev/browser.md)) | not available |
| Shell and terminals | PowerShell | zsh: check | bash: check |
| Turkish UI fits | checked | check font fallback | check font fallback |

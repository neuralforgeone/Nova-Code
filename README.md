# NovaCode

A desktop workspace where several AI agent sessions work in parallel, each in its own environment.

- Spec: [docs/design/novacode-v10.html](docs/design/novacode-v10.html) (interactive mockup) and [docs/design/DESIGN.md](docs/design/DESIGN.md)
- Plan: [docs/ROADMAP.md](docs/ROADMAP.md)

**Status: M0 Foundations.** The empty app shell: custom title bar, the four-pane layout with toggles and drag-to-resize, four looks and three accents, bundled fonts, command palette, settings storage and keybindings. There is no editor, terminal or agent yet (M1 and M2).

## Run it

Needs Node 22+, pnpm, and Rust stable. On Windows you also need the MSVC build tools and WebView2 (built into Windows 11). On Linux, see the packages in [.github/workflows/build.yml](.github/workflows/build.yml).

```sh
pnpm install
pnpm tauri dev      # the desktop app, with hot reload
pnpm dev            # the UI alone in a browser at http://localhost:1420 (settings go to localStorage, window buttons do nothing)
```

Tests and builds:

```sh
pnpm test                          # vitest: layout, theme, settings, keybindings, palette filter
cd src-tauri && cargo test         # Rust: settings-file startup guard
pnpm tauri build                   # release build and installers
```

## Keys

| Keys | Does |
| --- | --- |
| ctrl k | Command palette |
| ctrl b | Toggle left sidebar |
| ctrl j | Toggle bottom panel |
| ctrl , | Settings |

On macOS, ⌘ works in place of ctrl. On a focused resize handle, arrow keys resize in 16 px steps, and a double-click resets that pane.

## Layout

| Path | What |
| --- | --- |
| `src/lib/layout.ts` | Pane sizes, clamps and toggles as pure functions. Desired sizes are saved; the sizes on screen are derived from the window width and never saved. |
| `src/lib/theme.ts` | Looks and accents; `system` resolves to paper or soft from the OS setting. |
| `src/lib/settings.ts` | Settings schema, sanitizing, and a debounced store over a backend (the Tauri store in the app). |
| `src/lib/keybindings.ts`, `src/lib/commands.ts` | Keybinding registry, command registry, and the palette's fuzzy filter. |
| `src/styles/tokens.css` | Design tokens lifted from the mockup. |
| `src/assets/fonts/` | Geist, Geist Mono and Martian Mono (SIL OFL 1.1, license texts alongside). |
| `src-tauri/` | Rust core: window, settings store, single instance, and the guard that moves a corrupt settings file aside. |

## Privacy

NovaCode M0 has no telemetry and makes no network requests. Settings are a local JSON file in the app data folder (`%APPDATA%\dev.novacode.app\settings.json` on Windows).

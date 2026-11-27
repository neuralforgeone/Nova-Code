# NovaCode

A desktop workspace where several AI agent sessions work in parallel, each in its own environment.

- Spec: [docs/design/novacode-v10.html](docs/design/novacode-v10.html) (interactive mockup) and [docs/design/DESIGN.md](docs/design/DESIGN.md)
- Plan: [docs/ROADMAP.md](docs/ROADMAP.md)

**Status: M1 Workspace.** On top of the M0 shell (title bar, resizable four-pane layout, looks, palette, settings, keybindings): open a folder (recent projects in the title-bar switcher, the last one reopens on launch), a live Explorer that respects `.gitignore`, CodeMirror editor tabs with change bars against git HEAD, diff tabs (unified or side by side), the Changes view with real staging, PTY terminals and find in files. The agent arrives in M2; commit, push and PR in M4.

## Run it

Needs Node 22+, pnpm, and Rust stable. On Windows you also need the MSVC build tools and WebView2 (built into Windows 11). On Linux, see the packages in [.github/workflows/build.yml](.github/workflows/build.yml).

```sh
pnpm install
pnpm tauri dev      # the desktop app, with hot reload
pnpm dev            # the UI alone in a browser at http://localhost:1420 (settings go to localStorage, window buttons do nothing)
```

Tests and builds:

```sh
pnpm test                          # vitest: layout, theme, settings, keybindings, palette, tabs, openAt, diff model
pnpm typecheck                     # tsc
cd src-tauri && cargo test         # Rust: settings guard, tree walking with .gitignore, git status parsing,
                                   # watcher filter, find in files, PTY spawn smoke test
pnpm tauri build                   # release build and installers
```

## Keys

| Keys | Does |
| --- | --- |
| ctrl k | Command palette |
| ctrl b | Toggle left sidebar |
| ctrl j | Toggle bottom panel |
| ctrl , | Settings |
| ctrl o | Open folder |
| ctrl s | Save file |
| ctrl w | Close editor tab |
| ctrl tab / ctrl shift tab | Next / previous editor tab |
| ctrl f | Find and replace in the file |
| ctrl g | Go to line |
| ctrl shift f | Find in files (alt c: match case, alt r: regex) |
| ctrl shift e / ctrl shift g | Explorer / Changes |

In the Explorer: arrow keys move and open folders, Enter opens, F2 renames, Delete moves to the trash after a confirmation. In a terminal, ctrl c copies when text is selected (otherwise it interrupts), ctrl v pastes, and editor-only keys (ctrl s, ctrl w, ctrl g, ctrl tab) go to the shell.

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

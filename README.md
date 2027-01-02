# NovaCode

NovaCode is a desktop app for running AI coding agents in parallel. Every session gets its own git worktree, branch, terminal and diff, so three agents can work on three tasks at once without touching each other's files. You watch each step, approve what needs approving, review the diff and ship it from the same window.

![NovaCode with a finished session, its diff and the chat](docs/images/novacode.png)

> Status: 0.1, early. Windows is the tested platform. macOS and Linux build in CI but have not been tested by hand. A Windows installer is on the [Releases](https://github.com/neuralforgeone/Nova-Code/releases) page. It is not code-signed yet, so SmartScreen warns on first run. See [Windows: SmartScreen and checking the download](#windows-smartscreen-and-checking-the-download). On macOS and Linux, build from source.

## Windows: SmartScreen and checking the download

The Windows installer is not code-signed yet. On first run, Windows shows "Windows protected your PC". To start the installer anyway:

1. Click **More info**.
2. Click **Run anyway**.

To check that the installer is the file from the release:

1. On the [Releases](https://github.com/neuralforgeone/Nova-Code/releases) page, download the installer and `SHA256SUMS.txt` from the same release. Put both files in one folder.
2. Open PowerShell in that folder and run this, with the version from the file name, for example `0.1.13`:

   ```powershell
   Get-FileHash .\NovaCode_<version>_x64-setup.exe -Algorithm SHA256
   ```

3. Find the line for that installer in `SHA256SUMS.txt`. The line may start with a folder name, such as `nsis/`, so match the file name at the end of the line.
4. Compare the two hashes. They must be the same. PowerShell prints capital letters and `SHA256SUMS.txt` uses lowercase, so ignore case. If they differ, do not run the installer. Download it again.

## What it does

- Runs several agent sessions side by side, each in its own worktree on a `nova/<task>` branch. Kill the app mid-run and the session comes back marked as interrupted, with your unsent draft.
- Shows the agent's work as it happens: files read, searches, edits as inline diff cards, commands and their output. You choose how much it may do alone: ask before every edit and command, auto-approve edits, or full auto. Always-allowed and never-allowed command lists and per-role tool limits are enforced outside the model, and so are built-in refusals for whole-disk searches such as `find /`.
- Has a Review view for finished sessions: each one's diff, an "overlaps" mark when two sessions change the same files, a test run, and a local merge or squash into the base branch. When a merge would conflict, one button asks that session's agent to resolve it.
- Ships from the same window: stage by hunk, commit, push, open a pull request, watch its checks, send a failing check or a review comment back to the agent, then merge.
- Has a built-in browser the agent can drive to check its own work, at any screen width, with a visible cursor, take over, and a prompt before it opens a new site. Each worktree gets its own dev server when you approve it.
- Lets agents see their budget: a `usage_limits` tool with the session's cost and spend cap, and a note with each message once half is used. The spend cap pauses mid-turn (Claude models).
- Sends one prompt to two to five models, each in its own worktree. Compare the diffs, test results and token counts, keep one run, or ask a model to merge the best parts.
- Opens a project from a folder or clones one from GitHub.
- Supports agent roles, skills, MCP servers (each one in every session, or only where you turn it on), hooks, session goals with a turn limit, scheduled tasks, `/fork` and `/rewind`. Project files such as `AGENTS.md`, `.nova/mcp.json` and `.nova/hooks.json` only take effect after you trust the project.
- Keeps a map of your project, made on your computer without a model: what each file does, what uses it and the notes about it. Each message brings the part that fits, and the Map tab shows the whole project, the agent's route through it and what a change can break.
- Keeps memory per project and globally, as plain Markdown files on your computer. It refuses to store anything that looks like a key or password.
- Comes with an editor (CodeMirror), real terminals, find in files, a command palette, three looks (soft, hard, paper) and an English or Turkish interface.

## Models

| Provider | How it connects |
| --- | --- |
| Anthropic (Claude) | API key, through the Claude Agent SDK |
| Meta (Muse Spark) | API key for the Meta Model API |
| OpenAI | API key |
| OpenRouter, or any OpenAI-compatible endpoint | API key and base URL |
| Ollama, LM Studio | Local, no key |
| Muse app | Meta's Muse engine on the same computer |

API keys go to the system keychain (Windows Credential Manager, macOS Keychain, Secret Service on Linux) and never into a file. NovaCode does not sign in with consumer chat subscriptions. A built-in demo model runs a scripted task on a bundled sample project, so you can try the app without a key: pick "Try the scripted demo" in the first-run steps.

## Privacy

NovaCode has no telemetry and no analytics. Your code, chats and memories stay on your computer. It talks only to the model providers, git remotes, GitHub, MCP servers and addresses you set up. Crash reports are off by default, show you the exact report before anything is sent, and have no server configured out of the box. Settings › Privacy can delete everything NovaCode stored, including its keychain entries. See [docs/user/privacy.md](docs/user/privacy.md).

## Build from source

You need Node 22.6 or newer, pnpm, and stable Rust. On Windows you also need the MSVC build tools and WebView2, which ships with Windows 11. The Linux packages are listed in [.github/workflows/build.yml](.github/workflows/build.yml).

```sh
pnpm install
pnpm tauri dev        # run the app with hot reload
pnpm tauri build      # release build with the agent sidecar bundled
```

Tests:

```sh
pnpm test                                         # UI and sidecar (vitest)
pnpm typecheck
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

[docs/RELEASE.md](docs/RELEASE.md) covers installers, code signing and the update feed.

## Where things live

| Path | What |
| --- | --- |
| `src/` | The interface (SolidJS and TypeScript). State stores are in `src/lib`, Turkish strings in `src/i18n`. |
| `sidecar/` | The agent sidecar (Node): the event protocol, NovaCode's own tool loop, the provider adapters and the Claude Agent SDK path. |
| `src-tauri/` | The Rust core: windows, keychain, git, worktrees, terminals, the browser, GitHub and updates. |
| `test-fixtures/` | The sample project, an MCP test server and a local update feed. |
| `docs/` | The [user guide](docs/user/README.md), with the [two-agent walkthrough](docs/user/two-agents-walkthrough.md), [developer docs](docs/dev/README.md) and the [design](docs/design/DESIGN.md). |

## Roadmap

See [ROADMAP.md](ROADMAP.md).

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a security problem, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

NovaCode is licensed under the [Apache License 2.0](LICENSE). Some parts it uses have their own licenses:

- The [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) is proprietary software from Anthropic, used under Anthropic's terms. It is a dependency and is not covered by NovaCode's license.
- The Geist, Geist Mono and Martian Mono fonts are under the SIL Open Font License 1.1. Their license texts are in `src/assets/fonts/`.

NovaCode is an independent project. It is not affiliated with or endorsed by Anthropic, Meta or OpenAI.

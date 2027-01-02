# Agent core

How NovaCode runs agents: where the code lives, how keys move, and what each
provider path does.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Event protocol | `sidecar/protocol.ts` | The one set of commands and events both agent paths use. |
| Sidecar | `sidecar/main.ts`, `session.ts` | A Node process. Reads commands on stdin and writes events on stdout, one JSON object per line. |
| Supervisor | `src-tauri/src/agent.rs` | Starts the sidecar on first use and restarts it when it dies. Forwards events to the UI over one Tauri channel, adds keys and kills the process tree on exit. |
| Keychain | `src-tauri/src/secrets.rs` | The `keyring` crate behind a `SecretStore` trait. The UI can set, check and delete a key, but never read one back. |
| Anthropic path | `sidecar/sdk.ts`, `sdkmap.ts` | The Claude Agent SDK runs the loop and its tools. `sdkmap.ts` turns SDK messages into NovaCode events. |
| Native path | `sidecar/native.ts`, `tools.ts` | NovaCode's own tool loop for every other model: read, edit, write, grep, glob, a shell command and ask-user. |
| Adapters | `sidecar/adapters.ts`, `muse.ts`, `scripted.ts` | OpenAI-compatible, Ollama, the Muse app (MSP) and the scripted demo model. |
| Policy | `sidecar/policy.ts`, `cmdlist.ts` | Approvals, role limits and the always/never allowed command lists, shared by every path. |
| Instructions | `sidecar/instructions.ts`, `src/lib/instructions.ts` | AGENTS.md / NOVA.md / CLAUDE.md and global instructions in the system prompt. |
| Chat | `src/lib/chat.ts`, `thread.ts` | Sends messages and folds events into the thread. Runs the follow-up queue and slash commands, and saves the chat (`chatfile.ts`). |
| UI | `src/components/Chat.tsx`, `chat/*` | Thread, tool steps and cards, status line and composer. |

## Event protocol

Every line carries `sid`, the chat session id; `"*"` means the whole process.

- **Status:** `status {kind, target}`. Kinds are think, read, search, write, edit, run, skill, agent, agentread, browse, setup and reply. ask, approve, pick and hold wait on the user.
- **Text:** `text {id, delta}` streams a reply; `text_end {id, narration}` marks a short line between steps as narration.
- **Thinking:** `thinking {ms, summary}` becomes the "Thought for Ns" row.
- **Tool steps:** `step` and `step_end {ok, meta, detail}`. The detail is `diff` (path, numbered unified lines, counts), `read`, `grep`, `glob`, `run` (command, output, exit code) or `text`.
- **Waiting on the user:** `approval` / `approval_end`, and `question` / `question_end`.
- **Context:** `usage {context, window, output}` and `compacted {before, after, auto}`.
- **Resume:** `checkpoint {state}` carries opaque resume state (native history, an SDK session id or a Muse session id). The UI saves it in the chat file.
- **End of a run:** `done {reason}` and `error {kind, message}`.
- **Model lists:** `models {provider, models}` answers `listModels`.

## Keys

1. A key pasted in Settings › Providers goes through `secret_set` to the OS keychain as `dev.novacode.app` / `provider:<id>`.
2. The settings store keeps only `hasKey: true`.
3. On `start` and `listModels`, `agent.rs` drops any `key` the UI sent, reads the stored one and writes it into the command on the sidecar's stdin. Keys never go in argv, logs or events.
4. Anything the sidecar prints is scrubbed of every key it was given before it is forwarded or logged.
5. An Anthropic `start` with no stored key is refused in Rust. There is no fallback to any other login.

## Credential isolation

NovaCode never uses credentials from other tools on the machine.

- **Sidecar environment:** a whitelist (PATH, temp folders, home, Cargo and Rustup homes and similar). No `*_API_KEY`, `*_TOKEN`, `ANTHROPIC_*` or `CLAUDE_*` variable reaches it (`agent.rs: sidecar_env`).
- **SDK process:** its environment is rebuilt from scratch (`sdk.ts: sdkEnv`) with only NovaCode's key, `CLAUDE_CONFIG_DIR` in NovaCode's app data folder and `settingSources: []`. No user or project settings, logins or CLAUDE.md files are read.
- **Sign-in:** no Claude subscription sign-in is offered anywhere.

## The Anthropic path

- **Defaults:** `model: "claude-opus-5-5"` and `effort: "high"`, set explicitly because Opus 5.5 defaults to medium.
- **Permissions:** `permissionMode: "default"`. NovaCode decides every edit and shell command in the PreToolUse hook, which the SDK calls for every tool call, including calls its own rules would approve. The hook shows the approval card, waits and returns `allow` or `deny`. `canUseTool` handles AskUserQuestion and anything the hook left open. The SDK's bypass mode is never used.
- **Tools:** Read, Edit, Write, Glob, Grep, Bash (PowerShell on Windows), AskUserQuestion, Agent, TodoWrite, plus NovaCode's in-process MCP tools (browser, memory).
- **Folder guard:** the hook denies a file tool whose path leaves the project folder, including reads that need no approval. In full auto it lets them through while `outsideFolder` (Settings › Agent, on by default) is on.
- **Questions:** AskUserQuestion becomes question cards; answers go back as `updatedInput.answers`, keyed by question text. Options can carry a `preview`: the SDK tells the model so only when `toolConfig.askUserQuestion.previewFormat` is set.
- **Compaction:** the SDK's auto-compaction is off. After each turn NovaCode reads `getContextUsage()` and sends `/compact` past the threshold; `compact_boundary` becomes the divider.
- **Changes mid-session:** a model change uses `setModel`. An effort change restarts the SDK process with `resume`, because effort is fixed per process.

## The native path

- **Adapters:** the OpenAI-compatible adapter covers OpenAI, Meta (Muse Spark models; effort goes as `reasoning_effort`, with max sent as xhigh to the models that do not take max), OpenRouter, LM Studio and any `/v1` endpoint, through streaming chat completions with function tools. The Ollama adapter uses `/api/chat` with tools and sets `num_ctx`.
- **Context windows** are detected when the models load, in this order:
  1. The list's own fields: OpenAI-compatible window fields (`context_length`, `context_window`, `top_provider.context_length` and similar) and Anthropic's `max_input_tokens`.
  2. The provider's own endpoint: LM Studio's `/api/v0/models` for a server on this computer, Ollama's `/api/show` (`<arch>.context_length`; a Modelfile `num_ctx` wins), and the Muse app's `contextLimit`.
  3. Documented values: `sidecar/modelinfo.ts: knownWindow` (Meta's Muse Spark, Ember and Wonder models, 1,048,576) and Anthropic's documented windows by model version.

  The provider card shows the result as read-only text, or "size not reported", and "refresh models" detects it again. With no window, the context ring and auto-compact use `agentcfg.ts: fallbackWindow` (32k for a server on this computer, 128k otherwise), and the ring's tooltip says so.
- **Folder rules:** every path is resolved against the session folder; `..`, absolute paths outside it and symlinks that lead out are refused.
- **Commands:** PowerShell 7 (or Windows PowerShell) with `-NoProfile`, or `/bin/sh` elsewhere. Stop kills the whole process tree (`taskkill /T` on Windows).
- **Compaction:** above the threshold, the model writes a summary that replaces the older turns.
- **Interrupted turns:** tool calls left without results get a "stopped by the user" result, so the next turn is valid for every provider.
- **What the chat shows:** every engine is told that its text is Markdown with links, paths and local pictures (`instructions.ts: SHOW_PROMPT`). `src/lib/markdown.ts` renders it with the editor's parser and `src/lib/linktext.ts` finds addresses and paths in it; outputs and terminals use the same finder. Links carry data attributes and no `href`, and `src/lib/chatlinks.ts` opens them. A picture from the web stays a link.
- **Long chats** are saved in parts of about 400 KB (`chatfile.ts`). A finished part is a file of its own (`<chat>#<id>`) and is written once; the chat's own file (`v: 3`) lists the parts and holds the newest items. Short chats stay one file (`v: 2`). The first save in parts keeps the old file as `<name>.json.whole` for a month.
- **Pictures in tool results** (Read, MCP servers) are written to `chats/images/<session>/` with names of 17 digits, the newest 30 (`images.ts: keepPicture`); the step holds their names.
- **Images:** image attachments are stored as files next to the chat and read only when a request is built (`sidecar/images.ts`). `sidecar/vision.ts` decides which models take them.

## Switching provider or model mid-chat

- **Same engine family:** a model change on the same provider switches in place (`set`). A move between native providers resumes the native history.
- **Another engine** (native to Anthropic, Anthropic to Muse and so on): the new engine cannot read the old one's state, so the chat sends the thread as text (`carry`): user messages, replies, one line per tool step and the questions with their answers. The native engine starts its history from it; the SDK and Muse put it in front of the first message, trimmed from the oldest end.

## Approvals

| Mode | Edits | Commands |
| --- | --- | --- |
| ask | ask | ask |
| auto edits | apply | ask |
| full auto | apply | run |

- **"Always for this session"** remembers the exact command, or all edits, until the chat is cleared. **"Always in this project"** is stored per project root.
- **Command lists (Settings › Agent):** never-allowed entries match anywhere in a command and in every chained part, and win over every mode and answer. A command runs without asking only if every part starts with an always-allowed entry.
- **Whole-disk search check (built in, `wholeDiskScan` in `cmdlist.ts`):** a recursive `find`, `grep -r`, `rg`, `dir /s`, `Get-ChildItem -Recurse` and similar aimed at `/`, a drive root or `\` is refused in every mode, before the never-allowed list. The words a search looks for do not count as places.
- **Role limits** (Settings › Agents) are checked before any of this.

## Instructions

The UI reads AGENTS.md, NOVA.md and CLAUDE.md from the project root (each at most 256 KB; a bigger one is skipped with a notice), hashes the exact text and passes it in `start`; the sidecar never reads them from disk. They load only after the user trusts that text (asked on project open and at the first message; a changed file asks again). Unattended starts use the stored answer. `/init` drafts a starter AGENTS.md as a diff card.

## The Muse app

The Muse engine speaks MSP: newline-delimited JSON-RPC 2.0 over the stdio of `muse serve`, which NovaCode spawns itself. NovaCode does binary discovery, the handshake, `model/list`, session start and resume, `turn/start`, `turn/interrupt`, and maps item notifications, approvals and user input to steps and cards.

- The installed Muse writes its own types: `muse schema generate-ts --out <folder>`. Check a new version against `sidecar/muse-asks.test.ts` and `sidecar/musecalls.ts`, which use those names.
- Every command that changes something carries a `commandId` (UUID v7). Muse refuses it otherwise.
- Muse runs its own tools. `musecalls.ts` turns a call into a step with the file, the command and a diff. Paths are relative to the project.
- Approvals: NovaCode always answers with the "once" choice and keeps "always" itself, so the never-allowed list and role limits count for every call. Muse asks again for each part of a command line; one answer covers them all. Files outside the project are always asked about, and refused in full auto unless the setting allows them.
- A resumed session gets the approval mode again before the first message, because Muse keeps the mode it had.
- Instructions and the saved memories go in front of the first message of a new Muse session.
- `project_map` and `memory_save` come from a small MCP server (`novatools.ts`) that Muse starts: the sidecar's own script with the argument `tools`. It needs the `sessionMcp` capability; without it Muse gets the memories but cannot save one.
- Notes about a file go to the running turn with `turn/steer` after Muse opened it.

## Scripted demo provider

`sidecar/scripted.ts` stands in for a model, so the whole pipeline runs without an API key. Every build offers it, with a bundled sample project (`test-fixtures/nova-api`, copied to Documents/NovaCode). Its script fits the task "add rate limiting to login": it reads `src/login.rs`, greps for callers, asks how many attempts per minute, writes `src/limiter.rs`, edits `src/lib.rs`, `src/login.rs` and the tests, runs `cargo test` and summarizes. The native loop runs every one of those tools for real.

Developer builds also offer "Developer: replay status states" in the palette, a recorded event sequence for states the scripted model cannot reach.

## Sidecar in release builds

- **Dev builds:** the system Node runs the TypeScript source directly (type stripping, Node 22.6+). `agent.rs: locate` prefers the source in debug builds.
- **Release builds:** `scripts/release-prep.mjs` bundles `sidecar/main.ts` with Vite into `resources/sidecar/main.mjs`, copies the Agent SDK and this OS's engine package next to it, and copies the running Node into `resources/node`. The release exe never falls back to a system Node or the checkout. See [RELEASE.md](../RELEASE.md).

## Design choices

- No key placeholders such as `{env:VAR}` and no free-form model id field: keys come only from the keychain, and models load from the provider.
- The provider card never shows any part of a key; it says where the key is stored.
- The context breakdown shows the real total and the compaction threshold, not a per-part split that not every provider reports.

## Testing

- `pnpm vitest run sidecar` covers the protocol mapping, both paths' approval handling, adapters against local mock HTTP servers, the Muse client against a fake MSP process, and `sidecar/flagship.test.ts`, which runs the scripted flow headless.
- To try the demo by hand: copy `test-fixtures/nova-api` outside the repo, `git init` and commit it, open it in a dev build, add **Scripted demo** in Settings › Providers and send "Add rate limiting to login".
- Tests never contact a real provider.

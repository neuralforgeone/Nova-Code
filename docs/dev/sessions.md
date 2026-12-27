# Sessions, environments and memory

How NovaCode runs many sessions at once, where each one works, how it gets
ready, what it remembers, and how it survives a crash.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Session store | `src/lib/sessions.ts` | The session list (new, rename, archive, delete, pin, tags, duplicate, export, search), one chat per session, switching, status and the meta line. |
| Chat per session | `src/lib/chat.ts` | One `createChat` per session, keyed `session:<sid>`. Write-ahead saves, continue after a crash. |
| Worktrees | `src-tauri/src/worktree.rs`, `sessions.rs` | One git worktree per session under app data, on branch `nova/<slug>`. |
| Snapshots | `src-tauri/src/snapshot.rs`, `src/lib/snapapi.ts` | A snapshot of the session folder before each turn, for `/rewind` and `/fork`. |
| Environment detection | `src-tauri/src/envdetect.rs` | "Detect from repo": Cargo, npm/pnpm/yarn/bun, devcontainer.json, `.env.example`. |
| Env secrets | `src-tauri/src/secrets.rs`, `sessions.rs` | Secret values in the OS keychain, account `env:<env id>:<NAME>`. |
| Environment runner | `sidecar/env.ts` | Runs setup and tools in this folder, a worktree, a dev container or over SSH. |
| Memory | `sidecar/memory.ts`, `memfmt.ts`, `src/components/MemorySettings.tsx` | Markdown memories with frontmatter, global and per project, in app data. |
| State files | `sessions.rs: state_load/state_save` | Atomic JSON files under app data `state/`. |
| Mini chat | `src/components/MiniApp.tsx`, `src/lib/mini.ts`, `sessions.rs: mini_open` | An always-on-top window that mirrors the main window over Tauri events. |
| Notifications | `src/lib/notify.ts`, `src-tauri/src/toasts.rs`, `tray.rs` | Windows toasts and macOS notifications for "needs you", "finished" and "failed", and the optional tray icon. |

## Sessions

- **New session** (ctrl n) starts a draft. The first message names it and creates its worktree.
- **Row status:** spinning amber ring = working; amber dot = waiting on you; red dot = failed; hollow ring = finished; dash = stopped or interrupted.
- **Switching** only changes which chat is shown. Every other session keeps its engine, thread and terminal running.
- **Delete** asks first, and again if the worktree has uncommitted changes. Order: stop the engine, drop its terminals, move the workspace away, then remove the worktree, its branch, its snapshots and its images.
- **Row menu:** rename, pin to top, duplicate (a new draft with the same first message and settings), add tag (searchable as `#tag`), export as Markdown, archive, delete. The menu is rendered at window level and clamped to the viewport.

## Worktrees

- **Folder:** `<app data>/worktrees/<repo>-<fnv8>/<branch-slug>`, never inside the repo.
- **Branch:** `nova/<slug>` from the first message, made unique with `-2`, `-3`, cut from the base chosen in the environments bar.
- **Removal:** `git worktree remove --force`, then `git branch -d` (never `-D`), then `git worktree prune`. Rust refuses to remove any folder outside NovaCode's worktrees folder. Windows can hold files a process just closed, so removal retries.
- **Terminals** follow the session: each session has its own terminal group in its worktree.

## Snapshots, /rewind and /fork

- Before each turn, the session folder is written into a temporary index (`add -A`, so untracked files are included), then `write-tree` and `commit-tree`, and stored as `refs/nova/snap/<session>/<turn>`. The user's index and stash list are never touched. A few recent snapshots are kept per session.
- `/rewind` restores the folder to the last snapshot (files the turn created are deleted by tree diff, never `git clean`), cuts the thread before that turn and restarts the engine with the shorter thread. If the turn made commits that are not pushed, the branch moves back; otherwise only files are restored, and the toast says why.
- `/fork` copies the thread into a new session with its own worktree on `<branch>-fork`, uncommitted work included.

## Environments

The bar above the composer reads "run in [env ▾] from [base ▾]".

| Type | What runs where |
| --- | --- |
| This folder | The project folder itself. No isolation. |
| Worktree (default) | A git worktree per session on this machine. |
| Dev container | `devcontainer exec --workspace-folder <dir> --remote-env NAME=…`. Needs the devcontainer CLI and Docker. |
| SSH host | System `ssh -o BatchMode=yes <host>`. Keys come from the user's ssh agent; variables and secrets go through stdin, never on the command line. |

- **Setup steps** show live in the trace with the "setting up" status. A failed setup ends the run with a red dot.
- **Engines:** the native loop runs tools inside every environment type. The Anthropic SDK and the Muse app run their own tools on this machine, so they refuse dev container and SSH environments with a clear message.
- **Secrets:** values go only to the OS keychain; the settings file keeps names. At `start`, Rust reads the values and adds them to the sidecar command; the UI never holds them.

## Parallel runs

Every session has its own `sid`, engine, chat file, worktree and terminal group. The sidecar keys all state by `sid`, and every tool path is confined to the session's folder. Multi-runs (2 to 5 models on one message) are sessions of their own, tagged `run`, compared in the parent's compare view.

## Crash and restart recovery

- **Write-ahead:** the user message is saved before it is sent, and the session meta gets `last: "running"` before the run starts.
- **During a run:** saves are throttled (at most 1.5 s apart), so a kill loses at most the last second of streamed text. Files are written to a temp file and renamed.
- **On restart:** a session that was running shows "interrupted" with a "continue" button. Questions and site prompts it left open are marked expired.

## Memory

- **Files:** Markdown with frontmatter `name`, `description`, `type` (user, feedback, project or reference). Global memories live in app data `memory/global/`, project memories in `memory/projects/<fnv64 of the root>/`, never in the repo.
- **Index:** each session start loads the memories (project first, then global, within an 8000-character budget) into the system prompt.
- **Saving:** the agent's `memory_save` tool (an in-process MCP tool on the SDK path) and `/remember <text>`.
- **Secrets are refused:** `memfmt.ts: findSecret` blocks keys, tokens, passwords, private keys and connection strings.
- **Switches:** "Use memory", "Let the agent save new memories", a per-project override, and "no memory" for one session.

## Mini chat

ctrl shift m opens an always-on-top window (label `mini`) with a session picker, the status line and a composer. It mirrors the main window over `nova://mini-state` and sends commands back over `nova://mini-cmd`.

## Testing

- `src/lib/sessions.test.ts`, `rewind.test.ts` and `notify.test.ts` cover the session store, snapshots and notification rules with fake APIs; `src-tauri/src/snapshot.rs` and `worktree.rs` have Rust tests against temporary repositories.
- The dev container and SSH runners are unit-tested with fake exec and fake filesystems.

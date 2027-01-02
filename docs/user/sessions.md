# Sessions and environments

A session is one task with its own chat, its own agent and its own place to work. You can run many sessions at once. Each one keeps running while you look at another.

## Start a session

1. Press **ctrl n** to start a new session. This opens a draft. An empty draft is not listed under Sessions; it shows up once you type, send or change one of its settings.
2. Check the bar above the message box. It reads "run in [environment] from [base branch]".
3. Type your task and send it. The first message names the session and creates its worktree.

Switching to another session only changes what you see. Every other session keeps its agent, its thread and its terminals running.

## Where a session runs

Pick the environment in the "run in" menu.

| Environment | What it means |
| --- | --- |
| **Worktree** (default) | A separate git worktree on this computer, on its own branch. Your project folder is not touched. |
| **This folder** | The agent works directly in your project folder. There is no isolation. |
| **Dev container** | The agent's tools run inside a dev container. You need Docker and the devcontainer CLI. |
| **SSH host** | The agent's tools run on another computer over SSH. |

Things to know:

- **Worktrees** live in NovaCode's own app data folder, never inside your repository.
- **Not a git repository?** Then there is nothing to make a worktree from. The session runs in the folder itself and the trace says "no isolation".
- **SSH** uses your system's `ssh` and your SSH agent's keys. NovaCode never stores SSH keys. The host must accept a login without a password prompt.
- **Models for containers and SSH.** Anthropic models and the Muse app run their tools on this computer, so they refuse dev container and SSH sessions with a clear message. Use a model that runs on NovaCode's own agent loop instead, such as OpenAI-compatible endpoints, Ollama or LM Studio.
- **Hooks** always run on this computer, even for container and SSH sessions.

### Set up an environment

Open **Settings › Environments** to create or edit environments. Each one has a name, a type, a setup script, variables and secrets. Dev containers also take an image or config, and SSH takes a host and a folder.

- **Detect from repo** reads your project and proposes a setup script, variables and a dev-server command.
- Names that look secret (containing KEY, TOKEN, SECRET, PASSWORD and similar) become secrets with empty values. Fill them in yourself.
- Secret values go to your system keychain. The settings show only `NAME=•••• keychain`, never the value.

**Copy into new worktrees** lists patterns, one per line, for files that git ignores, such as `.env*` or `node_modules`. When a worktree session starts, NovaCode copies the matching files from your project folder into the new worktree, before the setup script runs. Patterns are relative to the project folder: `*` matches within one name, `**` matches at any depth, and a folder pattern copies the whole folder. Files git tracks are never copied, and a file the worktree already has is kept. Copying `node_modules` can be slow; for that, `pnpm install` in the setup script is usually faster. **Detect from repo** proposes `.env*` when git ignores your `.env` files.

When a session starts, its setup steps show in the thread with a "setting up" status. If setup fails, the run ends with "Setting up the environment failed" and the session gets a red dot.

## Branches and the base branch

- Each worktree session gets its own branch. The name starts with a prefix (`nova/` by default) and comes from your first message. If the name is taken, NovaCode adds `-2`, `-3` and so on.
- The "from" menu picks the base branch the new branch starts from. By default it is the repository's default branch, or `main` or `master`.
- In **Settings › Git & GitHub**, **Fetch the base before a new session** makes new branches start from the remote's latest base. If you are offline, the branch starts from the local base and the thread says so.
- You can change the prefix in **Settings › Git & GitHub**.

## The session list

Each row shows a status mark, the number of added and removed lines, and a line with the state, the branch and the time.

| Mark | Meaning |
| --- | --- |
| Spinning amber ring | Working |
| Amber dot | Waiting for you (a question or an approval) |
| Red dot | Failed |
| Hollow ring | Finished |
| Dash | Stopped or interrupted |

When a session starts waiting for you, finishes or fails while NovaCode is in the background, a Windows or macOS notification tells you (click it to open the session) and the NovaCode taskbar button flashes or its Dock icon bounces. You can also have it play a short sound. All of this is in **Settings › Notifications**.

The added and removed counts cover uncommitted changes only. After you commit, they go back to 0.

Other things a row can show:

- **Runs on several models.** A session that runs one task on several models shows "N runs", and each run is a row under it with its name (`r1`, `r2` and so on), its model and its state. Click a run's row to see its thread. When you keep one run, the rows go away. See [Power features](power-features.md#run-on-several-models).
- **scheduled** marks a session that a scheduled task started.

### Rename, archive and delete

- **Rename** gives a session a clearer name. The list also has a search box.
- **Archive** hides a session from the list and keeps its files.
- **Delete** asks once. If the worktree has uncommitted changes, the dialog names them and its button reads **delete with changes**. It also names files that git ignores, such as an `.env` you made there. Deleting stops the agent, closes the session's terminals, and removes the worktree and the session's chat. The session's branch is deleted only if it is fully merged, so no commit is lost. An unmerged branch stays in your repository.

### Terminals

Each session has its own terminals. They open in the session's worktree. Press **ctrl j** to show or hide the bottom panel.

### Chat width

While no file is open in the editor, the chat widens to use the free room. Opening a file brings it back to the width you set.

### If NovaCode closes during a run

NovaCode saves the thread as it goes. If the app closes or crashes during a run, the session shows "interrupted" when you start NovaCode again. Click **continue** in the thread or on the Dashboard. The agent picks up with the context it had.

## Memory

NovaCode can remember things across sessions, such as "we deploy on Fridays".

- **Global memories** apply to every project. **Project memories** apply to one project.
- Memories are stored in NovaCode's app data folder, never in your repository.
- At the start of each session, the agent gets the project's memories first, then the global ones.
- The agent can save a memory itself, and a "memory saved" chip shows in the thread. You can save one yourself with `/remember <text>`, for example `/remember we deploy on Fridays`.
- NovaCode refuses to save anything that looks like a key, token, password, private key or connection string.

### Memory switches

In **Settings › Memory** you can:

- turn memory on or off (**Use memory**);
- choose whether the agent may save new memories;
- set a per-project override (inherit, on or off), which wins over the main switch;
- read, edit and delete each memory.

For one session only, choose **No memory in this session** in the **+** menu of the message box.

## The mini window

Press **ctrl shift m** to open a small window that stays on top of other windows. It has a session picker, the status line and a message box, so you can follow and answer a session while you work in another app. It closes when the main window closes.

## The Dashboard

Click **Dashboard** in the sidebar to see all sessions grouped by state: waiting for you, working, stopped and finished. Interrupted and failed sessions are listed together, and interrupted ones have a **continue** button.

## Not in 1.0

`/fork` (copy a session and continue separately) and `/rewind` (undo the last turn and its file changes) are listed in the message box, but they are not in 1.0. If you type one, NovaCode says it arrives in a later version.

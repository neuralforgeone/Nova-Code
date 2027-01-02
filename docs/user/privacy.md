# Privacy

NovaCode runs on your computer. It keeps your work on your computer and sends data only to the services you add yourself. There is no telemetry and no analytics.

## What stays on your computer

- **Your code.** Projects and worktrees stay on your disk. Worktrees live in NovaCode's app data folder.
- **Chats.** Every session's thread is a file in NovaCode's app data folder.
- **Memories.** Global and project memories are files in NovaCode's app data folder, never in your repository.
- **The project map.** It is made on this computer without a model and saved in NovaCode's app data folder. Files that usually hold keys are left out. The part that fits your message goes to your model provider with it, unless you turn that off.
- **Screenshots.** Browser screenshots are saved in NovaCode's app data folder, never in your repository.
- **Pictures the agent looked at.** The last 30 of each session are kept in the same folder, so that its steps can show them. They are deleted with the session. A reply never loads a picture from the web: its address could carry something out. You get a link instead.
- **Keys and tokens.** Model provider keys, your GitHub token, environment secrets and MCP secrets are stored in your system keychain: Windows Credential Manager, the macOS Keychain, or the Secret Service on Linux. The settings file only records that a key exists. NovaCode cannot show you a stored key again.
- **Usage counts.** The numbers in **Settings › Usage** are counted on this computer.
- **Browser cookies.** The built-in browser has its own profile. By default it keeps cookies only **until quit**: they are cleared when the browser opens and when NovaCode quits. You can change this in **Settings › Browser › Keep cookies**.

For model providers and GitHub, NovaCode uses only the keys and token you save in NovaCode. It does not read API key environment variables, GitHub CLI settings or other credential stores. Two things do use your own setup:

- **Cloning** a repository in the welcome steps uses your own git setup.
- **SSH** environments and SSH remotes use the keys in your SSH agent. NovaCode never stores SSH keys.

## What is sent, and where

NovaCode connects to these places, and only when you have set them up:

| Where | What is sent | When |
| --- | --- | --- |
| **Your git remotes** | Normal git traffic: clone, fetching the base branch, push | When you clone, start a session with base fetching on, or push |
| **SSH hosts and dev containers** | The agent's tool calls and your environment's variables and secrets | Only for sessions you run in an SSH or dev container environment |
| **The model providers you add** | Your messages, the agent's context (including the parts of your code it reads), and tool results | Each time a session runs |
| **GitHub** | Pushes, pull requests, checks and merges for your repositories | Only after you connect GitHub |
| **MCP servers you add** | The tool calls the agent makes to them | Only for servers you add and turn on, or project servers you trust |
| **An update address** | A request for the update feed | Only if an update address is set |
| **A crash-report address** | A crash report you approved | Only if crash reports are on, an address is set, and you choose to send that report |
| **Websites the agent opens** | Normal browser traffic | localhost is always allowed; any other site asks you first, unless you turn off **Ask before new sites** in **Settings › Browser** |

A local model, such as Ollama, LM Studio or the Muse app, runs on your computer, so its traffic stays on your computer. The scripted demo sends nothing.

To see this list for your own setup, open **Settings › Network**. It shows every address NovaCode connects to, built from your current settings.

## Crash reports

- **Off by default.** Turn them on in **Settings › Privacy** or in the welcome steps.
- **No address ships with NovaCode.** Nothing is sent until a report address is set in **Settings › Privacy** (**Report endpoint**).
- **You see each report first.** When crash reports are on and an error happens, the report waits on **Settings › Privacy**. There is no pop-up. Open that page, read the report in full, and choose **send this report** or **don't send**. Nothing is sent until you choose.
- **What is captured:** errors in NovaCode's window, the agent process stopping with an error, and errors inside NovaCode's Rust core (panics).
- **Waiting reports are not saved.** A report that waits is kept only while NovaCode runs, and at most the last five wait. If you quit NovaCode, the waiting reports are gone and nothing is sent. One exception: a Rust-core panic may close NovaCode, so while crash reports are on its report is kept in a local file and waits on **Settings › Privacy** the next time you start. Turning crash reports off deletes that file.
- **What a report holds:** the app version, your operating system and its version, the web view version, the error and where in NovaCode it happened.
- **What is removed:** paths keep only the part inside your project (`src/app.ts`) or just the file name, so folder names never leave your computer. Keys, tokens and file contents are removed too, before you see the report.
- **show an example** in **Settings › Privacy** shows what a report looks like.

## Updates

- **No update address ships with NovaCode.** Whoever gives you the build sets it, or you enter it in **Settings › About** (**Update endpoint**). Without an address, NovaCode never checks for updates.
- **https only.** The update address and the download must use https. Plain http is accepted only for an address on this computer.
- **Signed.** NovaCode only installs an update signed with its own key. An update with a bad signature is refused.
- **You choose when.** **restart to update** asks before NovaCode restarts. An update that is downloaded and waiting also installs when you quit NovaCode.

## How to delete your data

| What | How |
| --- | --- |
| One session and its chat | Delete the session from the session list. It asks first. |
| Memories | **Settings › Memory**: delete single entries, or turn memory off. |
| Browser cookies and site data | The Browser tab's settings menu or **Settings › Browser**: **clear browsing data**. It asks twice. |
| A provider key | **Settings › Providers**: click **disconnect** on the provider, then click again to confirm. Its key is deleted from the keychain. |
| Your GitHub token | **Settings › Git & GitHub**: **disconnect**. The token is deleted from the keychain. |
| Usage counts | **Settings › Usage**: **reset**. |
| Everything | **Settings › Privacy › Delete all NovaCode data**. It lists exactly what goes: every file in NovaCode's app data folder (chats, state, memory, screenshots, browser data, worktrees, skills, settings), what the browser kept (on macOS outside that folder), and every keychain entry NovaCode made under `dev.novacode.app` (provider keys, the GitHub token, environment and MCP secrets). It asks a second time, then restarts into the first-run steps. Your project folders and your own branches are not touched; branches of deleted worktrees stay in your repositories. |

Before you delete the app data folder:

- **Save your work.** Session worktrees are inside that folder. Commit and push what you want to keep, or delete the sessions from NovaCode first. Deleting the folder loses any uncommitted changes.
- **Clean up afterwards.** Your repositories still list the deleted worktrees. Run `git worktree prune` in each project to remove those entries.
- **Clear the browser on macOS.** With **Keep cookies** on **always**, its data is not in that folder. Use **clear browsing data** first.
- **Remove keys.** Deleting the folder does not remove keys from your system keychain. Disconnect each provider and GitHub in Settings first, or delete the entries named `dev.novacode.app` in your system keychain yourself. The name may differ in the build you received.

NovaCode 1.0 has no single "delete everything" button.

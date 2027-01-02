# Troubleshooting

Find the message you see, then follow the steps.

## "Connect a model provider first."

You sent a message, but no model provider is set up.

1. Click **Open Providers** under the message box, or open **Settings › Providers**.
2. Add a provider: an Anthropic API key, a local model such as Ollama, or the scripted demo.
3. Send your message again.

## A key is rejected

**When you add the provider.** NovaCode loads the provider's model list when you add it. If the key is wrong, the provider is not added and you see the provider's answer. Check that you copied the whole key, then add it again.

**During a run.** The thread shows "The provider rejected the key". The key may have expired or been revoked.

1. Open **Settings › Providers**.
2. Replace the key on that provider.
3. Send your message again.

NovaCode never falls back to another login. Only the key you saved in **Settings › Providers** is used.

If the thread says "Could not reach the provider", check your internet connection. If it says "Rate limited", wait and try again. If it says "This key can't use this model", the model name is wrong or the key has no access to it. Pick another model.

## Ollama is not running

When you add Ollama, or when a session uses it, you may see "Could not reach http://localhost:11434. Is it running, and is the address right?"

1. Start Ollama on this computer.
2. Make sure it listens on `localhost:11434`.
3. Pull at least one model in Ollama.
4. Add Ollama again in **Settings › Providers**, or send your message again.

The same applies to LM Studio on `localhost:1234`.

## No worktree: "not a git repository"

A worktree needs a git repository. If your project folder has no git history, the session runs in the folder itself. The trace says "this folder (not a git repository, so no worktree)" and "no isolation", and the Changes view says "Not a git repository".

To work in worktrees:

1. Open a terminal in the project folder.
2. Run `git init`.
3. Commit your files.
4. Start a new session.

If the thread says "Could not create the worktree:" followed by a reason, git refused to create it. Read the reason, fix it in the repository, and start a new session.

## A session seems stuck

**It is waiting for you.** An amber dot in the session list means the session waits for an answer or an approval. Open the session and answer the card.

Common things it waits on:

- an approval card for an edit, a command or an MCP tool;
- a question from the agent;
- a site permission card in the browser;
- trust for a project's `.nova/mcp.json` or `.nova/hooks.json`; the status line says "Waiting for you to trust or skip .nova/mcp.json";
- a multi-model run waiting for you to pick a run;
- the browser, while you have taken it over (see below).

To be asked less, change the approvals mode with the role and approvals button in the message box (it reads, for example, **Build · ask**). Scheduled tasks and multi-model runs in **ask** mode wait at every approval.

## A run was interrupted when NovaCode closed

If NovaCode closed or crashed during a run, the session shows "interrupted" the next time you start NovaCode.

1. Open the session, or open the Dashboard.
2. Click **continue**.

The agent picks up with the context it had. The thread keeps every step up to the last save, so at most the last second of streamed text is lost.

Session goals do not resume by themselves after a restart. Send a message to pick the goal up again.

## An MCP server shows an error

1. Open **Settings › MCP**.
2. Click **check** on the server. The status shows "connected" with the number of tools, or the error text.
3. Fix what the error says. For a local (stdio) server, check the command and its arguments. For an HTTP server, check the address and any headers.
4. Click **check** again.

A server from a project's `.nova/mcp.json` does not start, and is not even checked, until you trust the file. If the file has changed since you trusted it, NovaCode asks again.

In Plan, Review and Explore, MCP servers are off unless you add them to the role in **Settings › Agents**.

## A hook blocks a call

When a before-tool or prompt-submit hook exits with code 2, the call or message is blocked. The **hook** step in the thread shows the hook's output, and the agent gets that output as the reason.

1. Read the hook step's output in the thread.
2. Open **Settings › Hooks** and check the hook's command and matcher.
3. Turn the hook off, or fix its command.

For a hook from `.nova/hooks.json`, edit the file in the project. NovaCode asks you to trust the changed file again.

## "not allowed in Plan" (or Review)

Plan and Review cannot edit files or run commands. This cannot be switched off. Switch the session to **Build** with the role and approvals button in the message box to make changes.

## The browser is waiting for you

- **"You have the browser. NovaCode waits for you."** You took over the browser. Click **hand back** in the banner.
- **"Browser busy with" another session.** Another session is using the browser. Wait for its run to end, or stop it.
- **A site card in the thread.** The agent wants to open a site that is not on this computer. Choose **allow once**, **always allow** or **block**.

On Linux, the agent cannot drive the browser yet.

## NovaCode asks before it opens a folder

Git can start programs on its own, when the settings inside a repository say so. NovaCode asks the first time you open such a repository and names what would run. Open it only if you trust where it came from. Your own clones from GitHub do not bring such settings with them, so the question is rare.

## A long chat looks cut off in an older version

From 0.1.17 on, long chats are saved in parts. An older NovaCode opens only the newest part of such a chat. Install the new version again and the whole chat is back.

## "changed while you were editing it"

The agent changed a file that you have open with unsaved edits. If you both changed different lines, NovaCode puts the two together. If you changed the same lines, it asks which version to keep.

## Dev container or SSH session refused

Anthropic models and the Muse app run their tools on this computer, so they refuse dev container and SSH sessions. Pick a model that runs on NovaCode's own loop (an OpenAI-compatible endpoint, Ollama or LM Studio), or run the session in a worktree.

An SSH host must accept a login without a password prompt, using your SSH agent's keys.

## "No update endpoint is set."

No update address ships with NovaCode. Whoever gave you the build sets it. If you have an address, enter it in **Settings › About › Update endpoint** and click **save**. Then click **check for updates**.

Other update messages:

- **"Update endpoints must use https (plain http only to this computer)."** The address uses plain http to another computer. Use the https address.
- **"This build has no update signing key, so it cannot update itself."** The build you received was made without an update key. NovaCode never installs unsigned updates. Ask whoever gave you the build for a new one.
- **"The update was refused:"** followed by a reason. The download failed or did not pass the signature check, so NovaCode does not install it. Click **check for updates** to try again.

## GitHub device code is not offered

The device code needs a GitHub OAuth app's client ID. If your build has none, **Settings › Git & GitHub** says so and offers a token instead. Either paste the app's client ID in **OAuth app client ID**, or create a fine-grained personal access token on GitHub and paste it there.

## Where app data lives

On Windows, NovaCode keeps its data in `%APPDATA%\dev.novacode.app`. The folder name may differ in the build you received. Inside it you find, among others:

- `settings.json`: your settings, without any keys, and `settings.json.bak`, the copy before the last save;
- `chats`: session threads;
- `state`: the session list and other app state;
- `worktrees`: session worktrees. Uninstalling with "delete app data" removes them too; when there are any, the uninstaller asks first, and No keeps all app data;
- `memory`: global and project memories;
- `shots`: browser screenshots;
- `skills`: global skills;
- `window-state.json`: the window's last size, place and maximized state (delete it to start centered);
- `toast-icon.png`: the icon Windows shows on NovaCode's notifications;
- the browser's own profile.

Keys and tokens are not in this folder. They are in your system keychain.

### Logs

NovaCode 1.0 does not write a separate log file. Output is shown in the app:

- command output and errors in each step of the thread;
- dev-server output in the **Dev server** tab of the bottom panel;
- hook output in each **hook** step;
- MCP server errors in **Settings › MCP**;
- check logs in the pull request card.

The **Status** tab of the bottom panel checks each model provider (with how long it took to answer), the agent engine and each MCP server; **probe again** asks them all again. **copy diagnostics** copies the same lines without keys, tokens or your home folder, to paste into a bug report.

On Windows, NovaCode registers itself for notifications under `HKEY_CURRENT_USER\Software\Classes\AppUserModelId\dev.novacode.app` the first time it shows one. You can delete that key; it comes back with the next notification.

## Reset NovaCode

If settings are in a bad state:

1. Quit NovaCode.
2. Open the app data folder (see above).
3. Delete `settings.json` and `settings.json.bak`. If only `settings.json` is gone, NovaCode brings it back from the backup.
4. Start NovaCode. It starts with default settings and shows the welcome steps again.

Things to know:

- **What you lose:** everything set in Settings. That includes your provider list, environments, MCP servers, hooks, custom roles, saved site permissions, "always in this project" rules and your GitHub settings. You set them up again.
- **What is kept:** the session list, chats, memories, scheduled tasks and usage counts. They are separate files.
- **Keys stay in your system keychain.** Add your providers again. To remove the old keys, delete the entries named `dev.novacode.app` in your system keychain. The name may differ in the build you received.
- **A damaged settings file.** NovaCode saves settings to a new file and swaps it in, so a crash or a power cut during a save leaves the old file whole. If `settings.json` is damaged anyway, NovaCode moves it aside as `settings.corrupt-<number>.json`, brings back the last good copy from `settings.json.bak`, and says so. With no good copy it starts on defaults and says that instead.
- **A settings file that cannot be read.** When another program holds the file, or NovaCode has no permission to read it, NovaCode does not start over. It shows a notice, the status bar says "settings not saved", and changes are not saved until a restart can read the file. Your file is never replaced by defaults.

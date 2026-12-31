# Getting started

NovaCode runs AI coding agents on your own computer. You give a session a task, the agent reads and edits your project, and you review the result before anything is committed.

This page takes you from the first launch to your first reviewed change.

## Install and launch

Installation depends on the build you received. Follow the instructions that came with it, then start NovaCode like any other desktop app.

Each time NovaCode starts, and when you launch it again while it is in the tray, it plays a short boot animation. Press any key or click to skip it. To turn it off, open **Settings › General** and switch off **Boot animation**, or set **Motion** to **reduce**, which turns off every animation.

## The welcome steps

On the first run, NovaCode shows four welcome steps: **Look**, **Provider**, **Project** and **Trust**.

- Every step has **back**, **skip this step** and **next**.
- **skip setup** closes the welcome steps and takes you straight to the app.
- Nothing here is required. You can change all of it later in Settings.
- To see the steps again, open **Settings › General** and click **show the welcome steps**.

### 1. Look

Pick the language, the theme, the accent color and the density (comfortable or compact). Changes apply at once.

### 2. Provider

Connect at least one model. You have four choices on this step:

- **Anthropic.** Paste your Anthropic API key and click **add**. This gives you Claude models.
- **Meta.** Paste your API key from dev.meta.ai (it starts with `LLM_`) and click **add**. This gives you Meta's Muse Spark models; NovaCode loads the list from Meta when it connects.
- **A model on this computer.** Click **Ollama** (it expects Ollama running on `localhost:11434`) or **Muse app on this computer** (Meta's Muse engine, installed on this computer). No key is needed.
- **Try the scripted demo.** Click **use the demo**. This needs no model and no key, and every build has it. It runs one real task on the sample project, so you can see how NovaCode works before you connect a real model.

When you add a provider, NovaCode loads its model list. If that fails, for example because the key is wrong or Ollama is not running, the provider is not added and you see the reason. See [Troubleshooting](troubleshooting.md).

Your key goes to your system keychain (Windows Credential Manager, the macOS Keychain or the Secret Service on Linux). It is never written to a file, and NovaCode cannot show it to you again.

You can add more providers later in **Settings › Providers**. That page also offers Meta (Muse Spark models, with a key from dev.meta.ai), OpenAI, OpenRouter, LM Studio and any OpenAI-compatible endpoint.

### 3. Project

Choose what to work on:

- **Open a folder.** Click **choose a folder…** and pick a project on this computer.
- **Clone a repository.** Paste a repository address and click **clone…**, then pick the folder to clone into. Private repositories use your own git setup. NovaCode adds no credentials.
- **Open the sample project.** Click **open the sample**. NovaCode copies a small Rust sign-in service to `Documents/NovaCode/nova-api-sample` as a new git repository and opens it. If the copy is already there, NovaCode opens it as it is. The scripted demo knows this project.

Later, you can open another project with **ctrl o**, or from the project menu: **Open folder…** picks a folder, and **Clone from GitHub…** clones a repository. In that dialog, type a repository URL or `owner/name` for a GitHub repository. Choose the parent folder (it starts at the folder of your last project, or `Documents/GitHub`), and change the folder name if you like. Clone shows git's progress and, if it fails, git's last messages. The cloned folder then opens as the project. The folder must be missing or empty. Private repositories use your own git setup.

### 4. Trust

Choose how much the agent may do without asking. This is the default approvals mode:

| Mode | Edits | Commands |
| --- | --- | --- |
| **ask** | asks first | asks first |
| **auto edits** | applied | asks first |
| **full auto** | applied | run without asking |

Start with **ask** until you know how the agent behaves. In **full auto**, Claude models can also read and change files outside the project, anywhere on this computer; rewind does not bring those back. To keep them in the project, turn off **Settings › Agent › Files outside the project in full auto**.

This step also explains that a project's own MCP servers and hooks never run until you trust them, and lets you set **Crash reports** to **off** (the default) or **send, after I see each one**. A report is never sent until you have seen it on **Settings › Privacy** and chosen to send it. See [Privacy](privacy.md#crash-reports).

Click **start** to finish.

## Send your first task

1. Type a task in the message box at the bottom of the chat, for example "Add rate limiting to login". If you use the scripted demo with the sample project, use exactly that task.
2. Press **Enter** to send. Use **shift Enter** for a new line.
3. NovaCode starts a new session. The first message names it.

By default the session works in its own git worktree, a separate copy of your project on its own branch. Your project folder stays as it was. See [Sessions](sessions.md).

The bar above the message box reads "run in … from …". It shows where the session runs and which branch it starts from. Set both before you send the first message, because the first message creates the worktree.

If you see "Connect a model provider first.", click **Open Providers** and add one.

## Read the thread

While the agent works, the thread fills with its steps:

- **Status line.** Above the message box, a line shows what the agent is doing right now (thinking, reading, editing, running a command), how long it has run, and "esc to stop".
- **Steps.** Each file read, search, edit and command is one row. Click a row to see its details: the diff of an edit, or the output and exit code of a command.
- **Thinking.** A "thought for Ns" row shows that the model reasoned before it acted.
- **Questions.** The agent may ask you something, such as how many login attempts to allow per minute. Answer in the card. When an option has a preview, such as a drawn layout or a piece of code, it shows beside the options: point at an option to see its own.
- **Reply.** At the end, the agent writes a short summary of what it did.
- **Links.** Web addresses and file names are links, in replies, in the output of commands and in the terminal. A file of the project opens in the editor, at its line when one is named. A picture opens large, and any other file shows in its folder. Pages on this computer open in NovaCode's browser and all others in your own; hold **Ctrl** to swap the two. Right-click a link to see what else you can do with it.
- **Pictures.** A picture the agent wants to show you appears in its reply. One it only looked at is behind its step: a row that ends with "picture". Click it.

You can steer the agent while it works. Type a message and press **Enter**: the agent reads it after its current step, without stopping, and it shows in the thread as a message marked "sent while working" at the point where the agent got it. Until then it waits as a chip above the composer; click its **×** to take it back. If the run ends before the agent reads it, it starts the next turn as a normal message. To send something only after the run ends, press **Alt+Enter**, or right-click the send button and pick **Queue for after this turn**: it waits in the queue and goes when the run finishes. With an empty box, Enter does nothing while the agent works; **Esc** stops the run.

## Approve an edit

In **ask** mode, every edit and command stops at an approval card. The card shows the diff or the exact command. Choose one:

- **allow once** runs this one call.
- **always for this session** allows all edits, or this exact command, until you clear the chat.
- **always in this project** allows all edits, or this exact command, in every session of this project.
- **deny** refuses the call. The agent is told and carries on.

While a card waits, the session list shows an amber dot on that session. If NovaCode is in the background, a notification tells you and its taskbar button flashes (see **Settings › Notifications**).

To change the approvals mode for a session, click the role and approvals button in the message box (it reads, for example, **Build · ask**), or type `/approvals`.

## Look at the changes

Press **ctrl shift g** to open the Changes view. It lists every changed file with its added and removed lines.

- Click ▸ on a file to see its hunks. You can stage or discard each hunk.
- Tick a file to stage all of it.
- Click **generate message** to have the model draft a commit message, then edit it and commit.

The full flow, including push and pull requests, is in [Review and ship](review-and-ship.md).

## Stop a run

Press **esc**, click the stop button in the message box, or type `/stop`. Any command the agent started is stopped too. The thread keeps everything up to that point, and you can send a new message to carry on.

## Next steps

- [Sessions](sessions.md): run several tasks at once.
- [Review and ship](review-and-ship.md): commit, push and open a pull request.
- [Power features](power-features.md): roles, skills, MCP, hooks, goals and scheduled tasks.

# Settings

Open Settings with **ctrl ,**. The sections are listed on the left in five groups: General, AI, Workspace, Automation and App. Most changes apply at once. Click **done** or press **Escape** to close Settings.

## Search settings

- Type in the search box at the top of the list. It matches each section's title and a list of words for what is on that page, in English or Turkish. For example, "cron" finds Scheduled tasks, "stdio" finds MCP and "kısayol" finds Keyboard shortcuts.
- When you type several words, a section must match all of them.
- Turkish letters match their plain forms, so "kisayol" finds "kısayol" too.
- Press **Enter** to open the first match.
- You can also open any section from the command palette (**ctrl k**): type "Settings:" and the section name.

The sections below follow the order of the settings list.

## General group

### General

The language of the whole interface, dates and numbers (English or Turkish, with no restart). **Motion**: **system** follows your operating system's setting, **reduce** turns every animation off, including the boot animation, and **full** keeps them on. **Boot animation** turns the start-up animation on or off. **Density**: comfortable or compact. **show the welcome steps** opens the first-run steps again.

**Keep running in the tray when closed** (on by default): NovaCode shows an icon in the system tray, and closing the window only hides it, so sessions keep running. The first time the window hides, a notification says NovaCode is still running. Click the icon or pick **Open NovaCode** to bring the window back; **Quit** ends NovaCode (it asks about unsaved files first). With it off there is no tray icon and closing the window quits. On macOS the icon is in the menu bar, and a click on the Dock icon also brings the window back.

### Appearance

The look (soft, hard, paper, or system, which follows your operating system: paper in light mode, soft in dark mode) and the accent color (amber, mint or ice). **Panel sizes**: **reset all** puts every panel back to its default size. You can also double-click a resize handle to reset just that panel. **Pane order**: drag a pane (sidebar, editor or chat) by its ⠿ grip to move it, or focus the grip and use the left and right arrow keys. The order is kept when NovaCode restarts. **reset layout** (also **Reset layout** in the command palette) puts the panes back in their default order, sizes and visibility. Motion is set in **General**, not here.

### Keyboard shortcuts

A list of every keyboard shortcut. On macOS they show as ⌘, ⌥ and ⇧, and ctrl means ⌘. To change one, pick **change** on its row and press the new keys; esc cancels. Shortcuts need ctrl or alt, and copy, paste, undo, select all and find (ctrl f) stay with the text box and the editor. If another command had those keys, it loses them and a message says which. **reset** puts one row back to its default, **reset all to default** puts every row back. Changes apply at once.

### Editor

Font size (10 to 24 px), tab width, word wrap and line numbers for the code editor. Open files update at once. Not in 1.0: custom editor themes and fonts (the editor follows Appearance) and editor extensions.

### Notifications

What happens while NovaCode is in the background. On Windows and macOS, a system notification tells you; click it to open that session. macOS asks once whether NovaCode may show notifications. Three switches pick the events (all on by default): **When a session needs you** (a question, an approval or a run to pick), **When a session finishes** and **When a session fails**. A multi-run notifies for each run that needs you, and once more when all runs are done and one must be picked. **Flash the taskbar** (on by default) also flashes the NovaCode taskbar button until you switch to it; on Linux this is the only signal. On macOS it is **Bounce the Dock icon**. **Play a sound** (off by default) plays a short tone, and **test** plays it now.

## AI group

### Providers

Add and remove model providers: Anthropic, Meta (Muse Spark models through Meta's Model API), OpenAI, OpenRouter, Ollama, LM Studio, the Muse app on this PC, any OpenAI-compatible endpoint, and the scripted demo. Keys go to your system keychain and are never shown again. You can replace a key, **disconnect** a provider (this also removes its key from the keychain), and turn single models on or off.

### Agent

The default approvals mode (ask, auto edits, full auto), the thinking effort, and when NovaCode compacts a long conversation to free up context. Changes apply to the open chat at once and to new ones.

**Files outside the project in full auto** (on by default) lets Claude models read and change files anywhere on this computer while the mode is full auto. Off, and in the other modes, file tools stay in the session's folder. Role limits and never-allowed commands apply either way. Other providers always stay in the session's folder.

**Spend cap per session** is the most US dollars a session may spend; 0 turns it off. Cost is counted for Anthropic (Claude) sessions only. When a session reaches its cap, NovaCode asks before the next tool step or turn: **Keep going** raises the cap by one more cap amount, and **Stop** ends the turn.

The agent can check its usage with the `usage_limits` tool. It reports the session's cost against the cap, and the plan's limit windows (such as 5h or weekly) when NovaCode knows them. Before a large task, the agent checks this, and asks you first if the task would use up a limit. When a known window or the cap is more than half used, each message you send carries one usage line for the agent, such as `Usage: 5h 72% (resets 14:30), weekly 41%, cap 25%.` That line goes to the agent only and does not appear in the thread. Below half, nothing is added.

### Agents

The agent roles: Build, Plan, Review, Explore and your own. Choose the **Default role** that new sessions start in. Set each role's instructions, default model, effort, approvals and allowed tools, and save changes for one project. See [Power features](power-features.md#agent-roles).

### Skills

List, search, read, enable and import skills. The sidebar's **Plugins** entry opens this page too.

### MCP

Add MCP servers, check their status, and set each tool's switch and approval. Trust or skip a project's `.nova/mcp.json` here.

### Hooks

Add commands that run at session start, prompt submit, before tool, after tool and stop. New hooks start off. Trust or skip a project's `.nova/hooks.json` here.

### Memory

Turn memory on or off, choose whether the agent may save memories, set a per-project override, and read, edit or delete each memory.

## Workspace group

### Environments

Create worktree, local folder, dev container and SSH environments. Each has a setup script, variables, secrets (kept in the keychain) and a dev-server command. **Detect from repo** fills these in from your project.

### Browser

**Let the agent use the browser** turns the agent's browser use on or off. **Ask before new sites** (on by default) makes the agent ask before it opens a site that is not on this computer. The page also lists your saved site answers, sets how long the browser keeps cookies and where links that open a new window go, and has **clear browsing data**.

### Git & GitHub

Connect GitHub with **sign in with GitHub** (a device code, which needs an **OAuth app client ID**) or a fine-grained token, and set the API base URL, branch prefix, base fetching, draft pull requests, merge method, cleanup after merge and the remote.

### Terminal

The shell, the terminal font and how many lines of scrollback to keep.

## Automation group

### Scheduled tasks

Create, edit, turn on or off, delete and run scheduled tasks. See missed runs and run them now.

## App group

### Remote

To run sessions on another computer, add an SSH environment in **Settings › Environments**. Not in 1.0: controlling NovaCode from your phone or another computer, and sharing a session with someone else.

### Network

A list of everything NovaCode connects to, built from your current settings: each model provider, GitHub (only after you connect it), each HTTP MCP server you turned on, the update address and the crash-report address. NovaCode sends nothing else. Not in 1.0: a proxy setting and custom certificates inside NovaCode. Model calls use your system's network setup.

### Usage

Output tokens and runs per model, counted on this computer since the date shown at the top. **reset** sets the counts back to zero. Your provider's own dashboard is the source for billing.

### Privacy

**Crash reports** (off by default), the **Report endpoint** that reports go to, and **show an example** of what a report holds. When reports are on and an error happens, the report waits on this page. You see it in full and choose **send this report** or **don't send**. There is no pop-up. See [Privacy](privacy.md#crash-reports).

### About

The NovaCode version, **check for updates**, the update **Channel** (stable or beta), the **Update endpoint**, and **Check when NovaCode starts**. No update address ships with NovaCode. Whoever gives you the build sets it, or you enter it here and click **save**. The address must use https. Plain http is accepted only for an address on this computer. When an update is found, click **download**. NovaCode downloads it and checks its signature, and this build only installs updates signed with its own key. Then click **restart to update**. NovaCode asks first. If you do not restart, the waiting update installs when you quit NovaCode.

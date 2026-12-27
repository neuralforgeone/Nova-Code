# Power features

This page covers agent roles, skills, MCP servers, hooks, session goals, running one task on several models, and scheduled tasks.

## Agent roles

A role decides what the agent is for and what it may use. Pick a session's role with the role and approvals button in the message box (it reads, for example, **Build · ask**). The session header shows the role. You can change it at any time and the thread carries over:

- **Switching to a role that may do less** (Build to Plan) applies at once, also to a turn that is running and to its subagents: the next edit or command is refused.
- **Switching to a role that may do more** (Plan to Build) waits for the running turn to end. Messages you send until then wait too.

When a turn in Plan ends, **build this plan** above the message box switches to Build and starts the work.

### Built-in roles

| Role | What it does |
| --- | --- |
| **Build** | The default. Reads, edits, runs commands. May use every enabled MCP server. |
| **Plan** | Reads what it needs and writes a step-by-step plan. It never edits files or runs commands. |
| **Review** | Read-only. It sees the session's changes and leaves comments on exact lines. Each comment links to the file and line. |
| **Explore** | Answers questions about your code, with file and line references. By default it does not edit files or run commands. |

Plan, Review and Explore start with no MCP servers, because a server's tool might write files. You can give them servers on purpose under "only these".

### The limits are enforced

Plan and Review limits are not just instructions to the model. NovaCode refuses the call itself:

- No approvals mode, "always" answer or project setting lets Plan or Review edit files or run commands.
- A refused call shows as a failed step, for example "not allowed in Plan", and the agent is told why.
- These limits cannot be switched off, not even per project.
- Explore's limits are its default tool settings. You can change them, unlike those of Plan and Review.

### Custom roles and project changes

In **Settings › Agents** you can add a role or duplicate one. Each role has:

- extra instructions for the agent;
- a default model, effort and approvals mode (when unset, the app's own settings apply);
- allowed tools: read, edit, shell, browser and MCP servers (all, or a chosen list);
- whether it may start subagents (Anthropic models only);
- for custom roles, whether it comments on the changes.

Choose **This project** to save changes for the open project only. **Reset for this project** removes them.

## Skills

A skill is a folder with a `SKILL.md` file. The file starts with a name and a description, followed by instructions. The agent sees the list of enabled skills and reads one when it needs it. A skill step in the thread shows which skill it read and why.

A skill folder can hold more than `SKILL.md`, such as `references/` notes, scripts and templates. When the agent reads a skill, it also gets the list of the other files in the folder (up to 100), and it can read any of them. It can read only text files of up to 200 KB inside that skill's folder. It cannot use a path with `..`, or a link that leads out of the folder.

To use a skill yourself, type `/` and its name in the message box, for example `/caveman` or `/prompt-engineer write a prompt for my Discord bot`. Enabled skills show in the `/` menu after the built-in commands. The agent loads the skill first: for that request when you add one, otherwise for the rest of the conversation. A skill named like a built-in command, such as `/review`, does not show there; the command runs instead.

The description in the front matter can be on one line or spread over several. Block styles such as `description: >` or `description: |` work, and the list shows the description as one line.

- **Global skills** live in NovaCode's app data folder.
- **Project skills** live in `.nova/skills` inside your project.

Open **Settings › Skills** (the sidebar's **Plugins** entry opens it too) to:

- search the list and filter by source (all, project, global);
- read a skill's `SKILL.md`;
- turn a skill on or off;
- **Import a folder…** to copy a skill folder from your computer into your global skills.

Import needs a `SKILL.md`, takes at most 200 files and 5 MB, and never overwrites a skill you already have. NovaCode 1.0 has no online skill catalog and downloads nothing.

## MCP servers

MCP servers give the agent extra tools. Add them in **Settings › MCP**.

- A server is either a local program (stdio) or an HTTP address.
- A server can apply to every project or only the open one.
- Each server has an on switch and a **check** button. Check shows "connected" with the number of tools, or the error.
- Each tool has its own switch and an approval setting: **ask** or **auto**. A tool set to ask shows an approval card with its arguments, unless the session is in full auto.
- Secret variables and headers are stored in your system keychain. Settings keep only their names.
- A command, its arguments, the URL and the values can use `${VAR}`, `${env:VAR}` or `${VAR:-default}`. On Windows, `npx` and other `.cmd` launchers work, also from a folder with spaces in its name.
- An HTTP server that takes an access token (Supabase, GitHub and many others) has an **access token** field under **edit**. Paste the token alone; NovaCode sends it as `Authorization: Bearer <token>` and keeps it in the keychain. When a server answers 401 or 403, its row offers **add access token**.
- A secret name with nothing stored in the keychain says "has no value" instead of counting as stored.
- NovaCode speaks Streamable HTTP. A server that needs OAuth sign-in, or speaks only the older SSE transport, cannot be used yet, and **check** says which.

### Start in every session

Each session starts its own copy of every server that is on. A server that controls the desktop, such as Windows-MCP, is better off running in one session at a time. Clear **Start in every session** on its form (under **edit** or **add server**) and it starts only in the sessions where you turn it on: open **+** in the chat and click **MCP: <name>**. The check mark shows it is on for that session. The change takes effect with your next message, and the same item turns the server off again. The row shows **on demand** for these servers.

### A project's own MCP servers

A project can include a `.nova/mcp.json` file that lists MCP servers. NovaCode never starts them until you trust that file. The file can use NovaCode's form (`{"servers": [{"name": ..., "command": ...}]}`), the `mcpServers` form Claude Code and Cursor use, or VS Code's `servers` form, so you can copy one of those files as it is. HTTP headers, `"type": "sse"` and `${VAR}` references are read too. If the file lists no server NovaCode can use, **Settings › MCP** says so.

1. In the first message of a session, NovaCode shows the exact commands from the file.
2. Choose **trust and run**, or **not now**.
3. While NovaCode waits, the status line says "Waiting for you to trust or skip .nova/mcp.json".

Trust covers the file's exact text. If the file changes, NovaCode asks again. **Not now** lasts until you quit NovaCode. The same trust box is on the MCP settings page.

Scheduled tasks never ask. They skip a file you have not trusted and add a note to the thread.

## Hooks

A hook runs a command of yours at a fixed point in a session. Add hooks in **Settings › Hooks**.

The points are: **session start**, **prompt submit**, **before tool**, **after tool** and **stop**.

Each hook has:

- a command;
- a timeout from 1 to 600 seconds;
- for the tool points, a matcher that picks which tools it applies to. For example, `run_command` matches shell commands, `edit_file|write_file` matches edits, and `*` or an empty matcher matches every tool.

Things to know:

- **What a hook receives.** The hook gets one JSON object on its standard input, with the event, the project folder, the tool, the tool's input, its result and the prompt. It runs in the session's folder.
- **Hooks written for Claude Code.** The same object also has Claude Code's fields: `hook_event_name`, `session_id`, `cwd`, `tool_name`, `tool_input`, `tool_response` and `prompt`. They use Claude Code's tool names (`Bash`, `Edit`, `Write`, `Read`, `Grep`, `Glob`) and input keys (`file_path` as a full path). Every model sends the same object, so one hook works whichever model runs. `CLAUDE_PROJECT_DIR` is set to the project folder. A hook can block by exiting with code 2, or by printing `{"hookSpecificOutput": {"permissionDecision": "deny", "permissionDecisionReason": "..."}}` or `{"decision": "block", "reason": "..."}`.
- **The shell.** On Windows, hooks run in PowerShell 7 (`pwsh`) when it is on your PATH, and in Windows PowerShell otherwise. `$CLAUDE_PROJECT_DIR` in a command is filled in, a command that starts with a quoted program path works, and in Windows PowerShell `&&` and `||` work too.
- **New hooks start off.** A hook you add runs only after you turn it on.
- **Blocking.** If a before-tool or prompt-submit hook exits with code 2, the call or message is blocked. The agent sees the hook's output as the reason. Any other failure shows as a failed hook step but does not block.
- **Output.** Every hook shows as a **hook** step in the thread, with its output.
- **Adding context for the agent.** When a session-start or prompt-submit hook exits with code 0, the agent also reads what it printed. Session-start hooks run once per conversation, and their output goes with its first message. They run again only when the agent has to start over: after you switch to another provider, start a new conversation, or the conversation is compacted. Reopening NovaCode or switching the agent role keeps the conversation, so they do not run again. Prompt-submit output goes with the message that triggered it. A hook can print plain text. It can also print JSON in the form `{"hookSpecificOutput": {"additionalContext": "..."}}`, and then the agent reads only the `additionalContext` text. JSON without that field adds nothing. All the hooks for one point together add at most 10,000 characters.
- **Where hooks run.** Always on this computer, even for container and SSH sessions.
- **A project's own hooks.** A `.nova/hooks.json` file in the project follows the same trust rule as `.nova/mcp.json`: you see the exact commands, and a changed file asks again.

## Session goals

A goal keeps the agent working until a finish line is reached.

1. In the **+** menu of the message box, choose **Set a goal…**. Or type `/goal` and the goal in the message box, for example `/goal all tests pass`.
2. Write the goal and set a turn limit from 1 to 100. The default is 10, and `/goal` always uses 10. A goal starts with your next message. If you set it from the menu while the session is idle, already has a thread and the message box is empty, it starts at once.
3. A chip above the message box shows the goal and the turn count. The session header shows it too.
4. After each turn, the agent reports whether the goal is met.
5. If it is not met, NovaCode sends "Continue toward the goal" with what is left. Messages you queued go first. NovaCode's own message does not show as a chat message. A quiet row shows instead, for example "goal · turn 2 of 10 · continuing".
6. The loop stops when the goal is met or the turn limit is reached. A note says what is left.

If you stop a run or it fails, the goal pauses. Your next message picks it up again. After NovaCode restarts, a goal never resumes by itself.

## Run on several models

You can give one task to several models at once and keep the best result.

1. In the **+** menu, choose **Run on several models…**.
2. Pick 2 to 5 models. A chip above the message box shows them. Click × on the chip to go back to a single run.
3. Send your message. Each model gets its own run, with its own worktree and branch (ending in `-r1`, `-r2` and so on).
4. The session list shows how many runs are going. The status line says "Waiting for you to pick a run" when they are done.

### Compare

The compare view shows the runs side by side, each with:

- its branch and its changes;
- its test result, from the last test command it ran (NovaCode runs no extra command);
- its tokens and time;
- its full diff, including new files.

**Open the thread** shows one run's own thread, with a link back.

### Keep one

1. Click **keep r1** (the run's number: r2, r3 and so on) on the run you want.
2. NovaCode asks once and lists what you will lose from the other runs: their changes, any uncommitted work and their branches.
3. The other runs stop, and their worktrees and branches are deleted.
4. The kept run becomes the session, with its folder, branch, model and thread.

### Fusion review

Optionally, pick a model for a fusion review. It reads every run's changes and makes one combined change as a new run, marked "fusion". Its column explains why it chose what it did. You can keep it like any other run.

Notes:

- In the session list, each run is a row under its session, with its model and state. Click a run's row to open its thread. Runs do not appear on the Dashboard or in the mini window.
- A run that asks for approval waits like any session. For runs you do not want to watch, use auto edits or full auto.
- Runs that use the browser take turns, because there is one browser.

## Scheduled tasks

A scheduled task starts a session for you at a set time. Open **Scheduled** in the sidebar, or **Settings › Scheduled tasks**.

A task has a prompt, an optional name, a project, an environment, a model, a role and an approvals mode. The default approvals mode is **ask**.

The schedule can be:

- once, at a date and time;
- daily, on weekdays or weekly, at a time;
- a five-field cron expression (minute, hour, day, month, weekday).

### How scheduled tasks run

- **Only while NovaCode is open.** NovaCode does not add anything to Task Scheduler, cron or launchd. If NovaCode is closed or the computer is asleep at the due time, the run is missed.
- **Missed runs** show "missed" with a **run now** button. The sidebar's Scheduled entry shows "missed" too. A missed run never starts by itself.
- **Each run** is a normal session tagged **scheduled** in the list and in the header.
- **Once tasks** turn themselves off after they run.
- **Approvals.** A scheduled run in ask mode waits for you at each approval. Choose auto edits or full auto for tasks that should finish on their own.

The task page lets you turn each task on or off, edit it, delete it and **run now**. It shows the next and last run. "Last" links to the session that run started.

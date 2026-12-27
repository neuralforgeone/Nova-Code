# Power features

Multi-run, session goals, scheduled tasks, agent roles, skills, MCP servers
and hooks. Each one is used from its settings page or from the composer.

## Where things live

| Piece | Code |
| --- | --- |
| Role limits, MCP approvals, command lists (both engines) | `sidecar/policy.ts` (`Policy.limit`, `needsApproval`), `sidecar/cmdlist.ts` |
| Native loop gate: limits, hooks, MCP, skills, comments | `sidecar/native.ts` (`runCall`, `runMcp`, `toolList`) |
| SDK path gate and options | `sidecar/sdk.ts` (`preToolUse`, `postToolUse`, `sdkPlan`, `sdkServer`) |
| Hooks runner | `sidecar/hooks.ts` |
| MCP client (stdio, Streamable HTTP) | `sidecar/mcp.ts` |
| Skills prompt and `load_skill` | `sidecar/skills.ts`, `sidecar/power.ts` |
| Settings model: roles, MCP, hooks, trust | `src/lib/powercfg.ts` |
| What each session start gets, trust prompts, MCP status | `src/lib/power.ts` |
| Per-session role, model, approvals, effort | `src/lib/sessions.ts` (`effectiveAgent`, `setAgentFor`) |
| Goals | `src/lib/chat.ts` (`startGoal`, `goalStep`) |
| Multi-run | `src/lib/multirun.ts`, `src/components/Runs.tsx` |
| Scheduler | `src/lib/scheduled.ts`, `src/components/ScheduledSettings.tsx` |
| Settings registry and search | `src/lib/setreg.ts`, `src/components/SettingsPanel.tsx` |
| Skills, repo config and run-branch commands | `src-tauri/src/power.rs` |
| MCP secrets from the keychain | `src-tauri/src/agent.rs` (`fill_server`) |
| Status tab health rows | `src/lib/health.ts` |
| Test MCP server | `test-fixtures/mcp-echo/server.mjs` |

## Agent roles (Settings › Agents)

Built-in roles are Build, Plan, Review and Explore; custom roles can be added or duplicated. A role has a prompt addition, a default model, effort and approvals, allowed tools (read, edit, shell, browser, MCP servers), whether it can start subagents, and (custom roles) whether it comments on the diff. "This project" saves an override for the open project only.

**Enforcement** is in the approval layer, not only the prompt:

- `Policy.limit` runs first for every tool call in both engines, before hooks and approvals. No approval mode or "always" answer gets past it. A refused call shows as a failed step and the model gets the reason.
- **Switching mid-turn:** `set {role}` goes to the running engine. `Policy.switchRole` checks its limits on top of the running role's, so a switch only takes rights away; the next `start` brings the rest. `chat.ts: setRole` queues messages while a wider role waits.
- **Telling the model (`sidecar/told.ts`):** the SDK records the system prompt with a conversation's first request and ignores a new one on resume. `setupNote` puts a changed role, instructions, skills, browser or memory switch in front of the next message, and the checkpoint keeps what was told.
- **Muse** runs its own tools. In a role without edits or commands it always asks, and NovaCode refuses in the approval step.
- Plan never edits or runs commands (a shell can write files). Review is read-only and gets `comment_on_diff`, with the session's diff (including untracked files) attached. These limits are locked in the settings model.
- Tools a role may not use are also left out of the model's tool list, as a second line.
- The subagents switch removes the SDK's `Agent` tool; the native loop has no subagents.
- Plan, Explore and Review start with no MCP servers, because a server's tool may write files.

## Skills (Settings › Skills)

A skill is a folder with a `SKILL.md` (front matter `name`, `description`, then instructions). Global skills live in NovaCode's app data `skills/`, project skills in `<project>/.nova/skills`. NovaCode never reads a `.claude` path.

- "Import a folder…" copies a local folder into the global skills: it needs a `SKILL.md`, follows no links, takes at most 200 files and 5 MB, and never overwrites.
- The prompt lists enabled skills; the agent calls `load_skill(name, reason)` to read one (a native tool, or NovaCode's in-process MCP server on the SDK path).

## MCP (Settings › MCP)

- Servers are stdio or Streamable HTTP, for every project or only the open one. Each has an enable switch, a status from **check**, and per-tool on/off and approval (ask or auto).
- A switched-off tool is refused by `Policy.limit`; "ask" shows an approval card unless the session is in full auto.
- Secret variables and headers go to the keychain under `env:mcp-<server id>:<NAME>`. The Rust core fills them in for `start` and `mcp_probe` only, and scrubs them from server errors.
- SDK path: servers go as `mcpServers`, switched-off tools as `disallowedTools`, and every call passes `preToolUse`. Native loop: `McpHub` connects at the first turn.

### Repo files need trust

A project can ship `.nova/mcp.json` (`{ "servers": [ { "name", "command", "args" } ] }`) and `.nova/hooks.json`. Nothing from them runs, not even the status check, until the user trusts the file's exact text (SHA-256, per project root). A changed file asks again. "Not now" lasts for the app run. Scheduled runs never ask; they skip an untrusted file and add a note. AGENTS.md, NOVA.md and CLAUDE.md follow the same rule (see [agent.md](agent.md#instructions)).

## Hooks (Settings › Hooks)

Events: session start, prompt submit, before tool, after tool and stop. A hook has a command, a timeout (1 to 600 s) and, for tool events, a matcher (`*` wildcard, `|` choices; either engine's tool names match, so `run_command` also matches `Bash`).

- A hook gets one JSON object on stdin (event, root, tool, input, result, prompt) and runs in the session folder, always on this computer.
- Exit code 2 from a before-tool or prompt-submit hook blocks the call or message; its stderr (or stdout) is the reason. On Windows the command is followed by `if ($LASTEXITCODE) { exit $LASTEXITCODE }`, because `powershell -Command` otherwise reports 1 for any failure.
- Hooks added in settings start off.

## Session goals (+ › Set a goal…)

1. A goal has a text and a turn limit (default from Settings › Agent). A chip above the composer shows `goal · text · turns/limit`.
2. Each message ends with the goal and asks for a last line: `GOAL: met`, or `GOAL: not met: <what is left>`.
3. Not met: NovaCode sends "Continue toward the goal (turn k of N)"; queued user messages go first. Met or at the limit: the loop stops with a note.
4. A stopped or failed run pauses the goal; a restart never resumes it by itself.

## Multi-run (+ › Run on several models…)

1. Pick 2 to 5 models; the next message starts one run per model. Each run is a hidden session with its own worktree and branch (`nova/<slug>-r1`, `-r2`, …). Worktrees are made one at a time (git locks its worktree list); the runs go in parallel.
2. The compare view shows each run's branch, changes, last test result, tokens, time and diff (including new files).
3. **Keep** asks once and lists what is lost; the other runs stop, their worktrees are removed and their `-rN` branches deleted. The kept run becomes the session.
4. **Fusion review** (optional) has one model read every run's diff (capped at 60 kB each) and make a merged run.

Runs are left out of the session list, the dashboard and the mini window. The waiting count counts each waiting run, not the parent too.

## Scheduled tasks

A task has a prompt, a project, an environment, a model, a role, an approvals mode (default ask) and a schedule: once, daily, weekdays, weekly at HH:MM, or a five-field cron. Each run starts a session tagged **scheduled**.

- One scheduler runs in the main window and ticks every 15 s. A run more than 2 minutes late counts as missed and shows **run now**; it never starts by itself.
- NovaCode adds nothing to Task Scheduler, cron or launchd.

## Settings search

One registry (`src/lib/setreg.ts`) draws the settings nav, answers the search box (section titles and the words on each page) and adds a palette entry "Settings: <section>" for every section.

## Known limits

- Hooks run on this computer even for container and SSH sessions.
- A run's change counts in the session list come from git's tracked changes; the compare view also shows untracked files.
- A run that asks for approval waits like any session; use auto edits or full auto for unattended runs.
- MCP tools that return images or resources show as `[image content]` placeholders to the native loop.

## Testing

- `sidecar/power-tools.test.ts`: role limits on both engines, review comments, `sdkPlan`, hooks, the MCP client over stdio and HTTP against the fixture (with secret scrubbing), skills.
- `src/lib/power.test.ts`: goals, roles, project overrides and repo trust. `src/lib/power-flows.test.ts`: multi-run start, keep and fusion, pinned settings, the scheduler.
- Rust: MCP keychain fill, skills scan and import, run-branch names, untracked files in the worktree diff.
- `test-fixtures/mcp-echo/server.mjs` runs over stdio by default or `--http <port>`, with tools `echo`, `add`, `token_check` and `fail`.

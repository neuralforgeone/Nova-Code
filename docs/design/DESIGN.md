# NovaCode design direction (v10)

## Live agent status (v10)

A status line above the composer always says what the agent is doing in the open session, and hides when it is idle.

- **Animated states:**

  | State | Animation |
  | --- | --- |
  | Thinking | orbiting braille dot |
  | Reading | scanning bar |
  | Searching | turning arc |
  | Writing / Editing | rising bars |
  | Running a command | half-moon spinner |
  | Waiting for a subagent, then Reading output from it | braille spinner |
  | Using the browser | quarter-circle spinner |
  | Setting up an environment | rolling dots |
  | Running in parallel (multi-run) | braille spinner |

- **States that need you:** Waiting for your answer, Waiting for your approval, and Waiting for you to pick a run show a steady amber dot with no motion, and the bar gets an amber border.
- **Text:** the verb has a soft shimmer, and the target (a file, command, or subagent) decodes in when it changes.
- **Right side:** elapsed seconds, a token counter, and "esc to stop" while the run belongs to this session.
- **Everywhere else:** each session keeps its own state, which also shows in the mini chat window.

## Tool steps in the chat (v10)

- **Narration:** short lines between steps, like "Now wiring it into the route."
- **Edit and write:** these steps open as inline diff cards by default. A card shows the file path, lines added and removed, red and green lines, and "show all N lines" for long diffs.
- **Read, search, command, skill, browser, environment:** these rows expand on click (or Enter) to show the code read, the matches, the command's input and output, the skill used and why, and so on.
- **"Thought for 2s":** expands to show the plan.
- **Jump to code:** clicking any diff line, read line, or card path opens the real file in the editor at that line and flashes it. Changed lines get green or red bars in the gutter.

---

# Earlier direction (v9)

## Environments (v9)

- **New session:** an environment bar sits above the composer, saying *run in [environment ▾] from [base branch ▾]*. The branch name comes from the first message, for example `nova/add-a-health-check-endpoint`.
- **Environment types:**
  - This folder (no isolation)
  - Worktree (the default, for parallel sessions)
  - Dev container (from `.devcontainer`)
  - SSH host
  - Cloud sandbox (keeps running when the PC sleeps)
- **Creating environment:** the first run shows each step live in the trace: build or create, setup script, variables loaded (secrets from the keychain), dev server start. Then the agent starts work.
- **Settings › Environments:** saved environments with type, target, setup script, variables, network access (off / limited / full) and dev server command. Values marked secret go to Windows Credential Manager. **Detect from repo** reads `Cargo.toml`, `.devcontainer/devcontainer.json` and `.env.example`, and fills in a new environment.
- **Session header:** shows which environment the session runs in.

---

# Earlier direction (v8)

## Built-in browser (v8)

This is the editor's **Browser** tab, and the same browser the agent uses.

- **Toolbar:** back, forward, reload, address bar, viewport (Responsive / Mobile 375 / Tablet 768 / Desktop 1280), pick element, screenshot to chat, settings menu, and stop dev server.
- **Settings menu:** open in your default browser, copy link, attach or save a screenshot, viewport, show dev-server logs, keep cookies (until quit / always / never), clear browsing data (asks twice), and Browser settings.
- **While the agent drives:** an amber banner says what it is doing and offers **take over** and **stop**. A visible cursor shows its clicks and typing. Console errors are counted. The screenshot it took lands in the chat as a card.
- **New sites:** the agent asks first (allow once / always allow / block). localhost is always allowed.
- **Settings › Browser:** let the agent use the browser, ask before new sites, allowed sites, keep cookies, open links in, clear browsing data.
- **Left out:** "Open HTML file", because it is not needed for an agent coding app.

---

# Earlier direction (v7)

Reading this as: a desktop AI coding workspace for developers who run several agent sessions at once. It uses a VS Code layout with a soft ASCII identity. Dial: ENERGY 2 / RHYTHM 2 / MOTION 2.

Current mockup: `novacode-v7.html`. Run `python -m http.server 5178 --directory docs/design` and open `http://localhost:5178/novacode-v7.html`. It needs a window at least 1280 px wide.

## Layout (VS Code order, left to right)

| Area | What lives there | Why |
| --- | --- | --- |
| Left sidebar | New session, then a labeled switch: **Sessions / Explorer / Changes**. Dashboard, Scheduled, Plugins and Settings sit at the bottom. | Labels instead of an icon-only activity bar, so nothing has to be learned. |
| Center | Editor tabs (changes diff, file, preview). The terminal panel sits below, with Terminal, Agents and Status tabs. | The same mental model as VS Code. |
| Right | Chat: session header, thread, composer. | Matches the Claude Code extension in VS Code. |

**Title bar, left to right:**
1. Wordmark and project switcher.
2. Search (ctrl k) in the center.
3. Three panel toggles, in the same order as the panels they control: left sidebar, bottom panel, right chat.
4. Separator.
5. Minimize, maximize, close.

App actions sit before window actions. Pop-out and expand live in the chat header because they act on the chat.

## Composer

`+` (attach, run on several models, set a goal), then **Agent · approvals ▾**, then the context ring, the model ▾ and send. Active state shows as chips above the text box: goal, parallel runs, attachments, queued follow-ups. Nothing shows when nothing is set.

## Status language

There are no tick marks. A session row has:
- a spinning amber ring while it works;
- an amber dot when it needs you;
- a red dot when it failed;
- nothing when it finished or is idle.

The meta text under the title always says why.

## Icons

One custom 16 px SVG set: 1.4 stroke, round caps, and the same corner radius as the panels. It covers plus, search, sessions, files, branch, dashboard, clock, plug, gear, the three panel toggles, pop-out, expand, the window controls, paperclip, send, stop and chevron.

## Boot animation (original)

The app's real layout draws itself as rounded ASCII box lines in the exact positions of the three panes. Each box types its name (sessions, editor, chat) and its real loading steps. The `novacode` wordmark types in the title-bar position with a block cursor. Then the boxes fade and the real panes settle into the same rectangles. It runs once for about 1.8 s; Enter or Esc skips it.

## Looks

- **Soft:** the default, lifted charcoal.
- **Hard:** square corners, 1px hairline gaps.
- **Paper:** light.
- **System:** follows the OS.

Accents are amber (default), mint and ice. They are used only where the agent is active or where the user must act.

## Type

- **Martian Mono:** titles and big numerals.
- **Geist Mono:** UI and code.
- **Geist:** chat prose.

## Motion (each tied to a trigger)

- Text decode when content changes.
- Diff lines materialize.
- Panel slide on toggle (one 480–520 ms ease-out, no overshoot).
- The sky band brightens only while the agent works.

Canvases draw only while something moves, cap at about 15 fps during long runs, and stop when the window is hidden. Reduced motion turns all of this off.

## Flows covered

- Parallel sessions, each with its own thread, diff, branch and terminal.
- Follow-up queue and interrupt.
- Question cards and approvals.
- Multi-run on up to 5 models, with keep and fusion review.
- Session goals.
- Changes walkthrough.
- Commit, push, PR with checks and review comments sent back to the agent, and merge.
- Preview with element picking.
- Onboarding: look, provider, project, trust.
- Rate-limit and offline states.
- Dashboard.
- Find in chat (ctrl f).
- Slash commands and @ mentions.
- Settings: 15 sections in 4 groups, search, and global vs. project scope.

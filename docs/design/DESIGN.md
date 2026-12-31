# NovaCode design

A desktop AI coding workspace for developers who run several agent sessions at
once. It uses a VS Code layout with a soft ASCII identity. Dial: ENERGY 2 /
RHYTHM 2 / MOTION 2.

The clickable mockup is `novacode-v10.html`. Run
`python -m http.server 5178 --directory docs/design` and open
`http://localhost:5178/novacode-v10.html`. It needs a window at least 1280 px wide.

## Layout (left to right)

| Area | What lives there | Why |
| --- | --- | --- |
| Left sidebar | New session, then a labeled switch: **Sessions / Explorer / Changes**. Dashboard, Scheduled, Plugins and Settings sit at the bottom. | Labels instead of an icon-only activity bar, so nothing has to be learned. |
| Center | Editor tabs (changes diff, file, browser). The bottom panel has Terminal, Dev server, Agents and Status tabs. | The same mental model as VS Code. |
| Right | Chat: session header, thread, composer. | Where editor agent panels usually sit. |

**Title bar, left to right:** wordmark and project switcher; search (ctrl k) in the center; three panel toggles in the order of the panels they control (left sidebar, bottom panel, right chat); a separator; minimize, maximize, close. App actions sit before window actions. Pop-out and expand live in the chat header because they act on the chat.

## Composer

`+` (attach a file, an image or a folder, run on several models, set a goal), then **Agent · approvals ▾**, then the context ring, the model ▾ and send. Active state shows as chips above the text box: goal, parallel runs, attachments, queued follow-ups. Nothing shows when nothing is set.

## Live agent status

A status line above the composer says what the agent is doing in the open session, and hides when it is idle.

| State | Animation |
| --- | --- |
| Thinking | orbiting braille dot |
| Reading | scanning bar |
| Searching | turning arc |
| Writing / Editing | rising bars |
| Running a command | half-moon spinner |
| Waiting for a subagent, then reading its output | braille spinner |
| Using the browser | quarter-circle spinner |
| Setting up an environment | rolling dots |
| Running in parallel (multi-run) | braille spinner |

- **States that need you** (an answer, an approval, a run to pick) show a steady amber dot with no motion, and the bar gets an amber border.
- **Text:** the verb has a soft shimmer, and the target (a file, command or subagent) decodes in when it changes.
- **Right side:** elapsed seconds, a token counter, and "esc to stop" while the run belongs to this session.
- Each session keeps its own state, which also shows in the mini chat window.

## Tool steps in the chat

- **Narration:** short lines between steps, like "Now wiring it into the route."
- **Edit and write** open as inline diff cards: file path, lines added and removed, red and green lines, and "show all N lines" for long diffs.
- **Read, search, command, skill, browser, environment** rows expand on click (or Enter) to show the code read, the matches, the command's input and output, the skill used and why.
- **"Thought for 2s"** expands to show the plan.
- **Pictures** the agent read or got from a server open in the step's card, whole and in their own size; the row says "picture". A click shows them large.
- **Links:** an address or a path in agent text, in an output, in an error, in the user's own message or in a terminal opens with a click. In prose they carry a quiet underline; in outputs, which can be nothing but paths, paths get it under the pointer. An address goes to the user's browser, a page of this computer to NovaCode's; Ctrl swaps them.
- **Jump to code:** clicking any diff line, read line or card path opens the file in the editor at that line and flashes it. Changed lines get green or red bars in the gutter.

## Questions

- The options are a list, with "recommended" on the one the agent would take.
- **Previews:** when options come with one, the card grows wide and has two columns, the options and the preview of the one under the pointer or the focus. All previews lie in one place, so the card keeps its height. In a narrow chat the preview stands below the options.

## Environments

- An environment bar sits above the composer of a new session: *run in [environment ▾] from [base branch ▾]*. The branch name comes from the first message, for example `nova/add-a-health-check-endpoint`.
- Types: this folder (no isolation), worktree (the default, for parallel sessions), dev container (from `.devcontainer`), SSH host.
- The first run shows each setup step live in the trace: create, setup script, variables loaded (secrets from the keychain), dev server start.
- **Settings › Environments:** saved environments with type, target, setup script, variables and dev server command. Secret values go to the OS keychain. **Detect from repo** reads `Cargo.toml`, `.devcontainer/devcontainer.json` and `.env.example`.

## Built-in browser

The editor's **Browser** tab is the same browser the agent uses.

- **Toolbar:** back, forward, reload (stop while a page loads, with the reading sign at the end of the address), address bar, viewport (Responsive / Mobile 375 / Tablet 768 / Desktop 1280), pick element, screenshot to chat, settings menu, stop dev server.
- **While the agent drives:** an amber banner says what it is doing and offers **take over** and **stop**. A visible cursor shows its clicks and typing. Console errors are counted. Its screenshots land in the chat as cards.
- **New sites:** the agent asks first (allow once / always allow / block). localhost is always allowed.
- **Behind a menu or on a moving pane** a picture of the page stands in for it, so the tab never goes blank.

## Project map

The editor's **Map** tab shows the project's files and what the agent does with them. It is drawn from characters: folders are rings of dots, links are a field that glows where much is connected.

| Sign | Meaning |
| --- | --- |
| `•` `o` `O` `@` | a file, by its number of links |
| `o` in amber | the agent opened it; in reverse: it changed it |
| `( )` | the agent was told about it |
| `{ }` | it goes with the message that is being typed |
| `[ ]` | the file in hand |
| `◆` | it has a note |
| `1` `2` `3` | a change to the file in hand reaches it in so many steps; `T` is a test |
| `A` to `H` | another session changed it; `~` in the warning colour joins files where two sessions meet |

- **Moving around:** hold and drag at any zoom, scroll to zoom, double click on empty space for the whole map. Ctrl, shift and alt with the wheel or a click do more; "? controls" under the map lists it all and stays open while it is tried.
- **The card of a file** keeps its place beside the file while the map moves. It steps aside, by the shortest way, only when the file comes under it.
- **Speed:** a frame of a 320 Hz screen lasts 3 ms, and moving the map has to fit into it. So the field moves with the map as a picture and is typed again when the map rests, and what moves by itself has a canvas of its own.
- **Ways in:** the map button at the right end of the tab bar, alt m, the start screen, the sky above the chat.
- **Under the map:** the agent's steps as signs, with a replay.
- **Above the chat:** the same files as a night sky. The session's files are stars in amber, joined in the order the agent went through them.

## Status language

There are no tick marks. A session row has a spinning amber ring while it works, an amber dot when it needs you, a red dot when it failed, and nothing when it finished or is idle. The meta text under the title always says why.

## Icons

One custom 16 px SVG set: 1.4 stroke, round caps, and the same corner radius as the panels.

## Boot animation

An ASCII star grows in the middle of the window while three loading lines type under it, each one decoding out of random glyphs. The lines are real: the project being opened, the number of sessions being restored, and "starting the agent". The star then flares, the lines clear, and the `NOVACODE` wordmark shades in from the middle out of the flare, with the tagline under it. The overlay fades into the real UI, which has been rendering underneath the whole time. It takes about 2.5 s in all (2.1 s plus a 0.4 s fade), timed from the first frame on screen. It plays at every launch, including a launch that brings back a window hidden in the tray. Any key or click skips it; it never plays with **Boot animation** off or under reduced motion. Colors come from the theme tokens (`--fg`, `--faint`, `--acc`) and the text from `--ui`.

## Looks

- **Soft:** the default, lifted charcoal.
- **Hard:** high contrast.
- **Paper:** light.
- **System:** follows the OS.

Accents are amber (default), mint and ice, used only where the agent is active or where the user must act.

## Type

- **Martian Mono:** titles and big numerals.
- **Geist Mono:** UI and code.
- **Geist:** chat prose.
- **Signs for drawings** (frames, trees, bars, arrows) come from an installed font, set to Geist Mono's width (`fonts.css`), so that columns meet. A block with frames in it has touching lines.

## Motion

Each motion is tied to a trigger:

- Text decodes when content changes.
- Diff lines materialize.
- Panels slide on toggle (one 480 to 520 ms ease-out, no overshoot).
- The sky band brightens and twinkles only while the agent works.
- On the map, a comet runs from file to file with the agent, and a change spreads as a wave.

Canvases draw only while something moves, cap at about 15 fps during long runs, and stop when the window is hidden. A fast screen asks for 320 frames a second: small motions take 80 of them at most (`CALM_MS`), and what runs in CSS for as long as the agent works moves in `steps()` unless it only changes transform or opacity. Reduced motion turns all of this off.

## Flows covered

Parallel sessions with their own thread, diff, branch and terminal; follow-up queue and interrupt; question cards and approvals; multi-run on up to 5 models with keep and fusion review; session goals; the Changes walkthrough; commit, push, pull request with checks and review comments sent back to the agent, and merge; browser with element picking; onboarding (look, provider, project, trust); rate-limit and offline states; dashboard; find in chat (ctrl f); slash commands and @ mentions; settings with search and global vs. project scope.

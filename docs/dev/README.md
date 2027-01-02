# Developer docs

How NovaCode is put together, where things live, and how to test them.

- [Agent core](agent.md): the sidecar, the event protocol, keys, providers, approvals, instructions.
- [Sessions](sessions.md): sessions, worktrees, snapshots, environments, memory, crash recovery.
- [Review and ship](review-ship.md): staging, commit, push, GitHub, pull requests, merge.
- [Project map](map.md): how the map is made, what goes to the model, the Map tab.
- [Browser](browser.md): the Browser tab, the agent's browser tools, dev servers, page security.
- [Power features](power.md): roles, skills, MCP, hooks, goals, multi-run, scheduled tasks.
- [Releasing](../RELEASE.md): release builds, signing, updates, crash reports.
- [Design](../design/DESIGN.md): the visual design and the clickable mockup.

Checks before a commit: `pnpm test`, `pnpm typecheck`, `pnpm build`, `cargo test --manifest-path src-tauri/Cargo.toml` and `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`.

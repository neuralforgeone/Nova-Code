# Review and ship

How a session goes from a diff to a merged pull request inside NovaCode:
staging, commit, push, GitHub sign-in, the pull request and its checks,
sending a failure back to the agent, merge, and the Changes walkthrough.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Git, ship side | `src-tauri/src/ship.rs` | Per-file diffs, applying one hunk to the index or the work tree, discard, the repo's identity, commit, ahead counts, merge-base diffs, push. Every command takes the session's folder. |
| GitHub client | `src-tauri/src/github.rs` | Device flow, fine-grained token, pull requests, check runs and logs, review comments, merge, branch delete. reqwest with native TLS. |
| Redaction | `src-tauri/src/redact.rs` | Removes tokens from every git and GitHub text before the UI sees it. |
| Hunks | `sidecar/hunks.ts` | Parses unified diffs, builds one-hunk patches, checks walkthrough steps against real hunks. Shared by the sidecar and the UI. |
| Drafts | `sidecar/draftfmt.ts`, `draft.ts` | Commit message, pull request title and body, walkthrough steps: one model call each, no tools, outside the thread. |
| Ship store | `src/lib/ship.ts` | Commit, push, pull request, checks polling, send to agent, merge, walkthrough for the session on screen. |
| UI | `src/components/Changes.tsx`, `GitSettings.tsx` | Changes view with hunks, pull request card, walkthrough card, Settings › Git & GitHub. |

## Changes view and commit

- **Stage:** the checkbox stages a whole file; ▸ opens its hunks with stage, unstage and discard. A new file is staged as a whole.
- **Discard** asks first and says it cannot be undone.
- **Hunk patches:** `git diff -U3` for the file, one hunk with the file's header, then `git apply --cached` (stage), `--cached --reverse` (unstage) or `--reverse` (discard). Each line keeps its own CR, so CRLF and mixed files apply as they are.
- **Commit message:** "generate message" sends the staged diff to the session's model; the text lands in the box for the user to edit.
- **Identity:** the identity git would use in that folder. With none, the commit box asks for a name and email and saves them with `git config --local`, never globally.

## Push

- `git push --porcelain -u <remote> HEAD:refs/heads/<branch>` from the session's folder.
- **Credentials per command:** the token goes to git as `http.<github web host>/.extraHeader` through `GIT_CONFIG_COUNT/KEY/VALUE` for that one command. Nothing goes into argv, `.git/config` or the remote URL, and the header is only added when the remote's host matches the saved API base.
- **No other logins:** an empty `credential.helper` list and `core.askPass`, with `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` and `GIT_SSH_COMMAND="ssh -o BatchMode=yes"`. Inherited askpass, trace and `GIT_CONFIG_*` variables are removed.
- **Redaction:** push output and errors pass through `redact`: the token, its base64 forms, anything shaped like a GitHub token, logins in URLs, Authorization headers and `access_token`/`device_code` fields.

## GitHub connect (Settings › Git & GitHub)

- **Device flow** when an OAuth client ID is set (none ships; whoever ships the build registers the app). Otherwise a fine-grained token, saved after `GET /user` accepts it.
- **Storage:** the keychain under `github:<fnv of the API base>`, so a token is only sent to the base it was saved for.
- **Settings:** API base URL (https, or http to this computer only; GitHub Enterprise `/api/v3` works), branch prefix (default `nova/`), drafts, merge method (squash, merge or rebase), clean up after merge, remote.
- NovaCode never reads `GH_TOKEN`, `GITHUB_TOKEN`, gh's config or any other credential store.

## Pull requests and checks

- **Create:** the agent writes the title and body (What changed, Why, Testing) from the thread and the merge-base diff; the user edits both.
- **State everywhere:** the header and the session list show "PR #12 · 2 checks failing", "checks running", "ready to merge", "merge conflicts" or "merged #12".
- **Checks panel:** each check run expands to its log tail, redacted.
- **Polling:** while the card is on screen or a check is pending; 4 s doubling to 60 s while checks run, reset after a push, paused while the app is hidden.

## Send back to the agent

"send to agent" puts a failing check (name, summary, last 40 log lines) or a review comment (file, line, author, quote) into the thread as a follow-up, queued if a run is going.

## Merge

- Merge reads the pull request and checks again. Failing or pending checks turn the button into "N not passing · merge anyway" for 6 s; only a second click merges.
- GitHub merges only if the head is still the commit NovaCode saw (`sha`).
- **Cleanup:** delete the remote branch, move the session to the project folder, remove the worktree (asking if it has uncommitted changes), delete the local branch. After a squash or rebase merge git calls the branch unmerged, so `git branch -D` is used only while the branch still points at the merged head.

## Changes walkthrough

"walk me through" sends the merge-base-to-work-tree diff, each hunk labeled by file and line range. The model answers with ordered steps `{file, start, end, reason}`; steps that miss a real hunk are dropped and ranges are clamped. Next and back work with the buttons, ← → (or j k) on the card, and alt+] / alt+[ anywhere.

## Fallbacks

When the provider cannot draft (no provider, the Muse app, an error), the commit message, pull request and walkthrough use NovaCode's own wording built from the diff, so commit and merge never depend on a model.

## Known limits

- GitHub's REST API cannot mark a draft ready; that is done on GitHub.
- The +/− readout counts uncommitted changes only; the walkthrough and pull request use the whole branch.
- Sessions cut their branch from the local base, which is not fetched first unless base fetching is on.

## Testing

- Rust tests cover hunk application (middle hunk, CRLF, no final newline, new and deleted files), redaction patterns, and the GitHub client against a local mock.
- For manual tests, serve the REST endpoints, the device flow and git smart HTTP (`git-http-backend` over a bare repository) on 127.0.0.1 and point the API base at it. Tests never contact github.com.

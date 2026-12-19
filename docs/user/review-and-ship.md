# Review and ship

This page covers the path from the agent's changes to a merged pull request: review, stage, commit, push, open a pull request, watch its checks, and merge. All of it happens inside NovaCode.

Everything here works on the session's own branch in its worktree.

## The Changes view

Press **ctrl shift g** to open the Changes view for the session on screen. It lists every changed file with its added and removed lines.

- **See the hunks.** Click ▸ on a file to open its hunks (the separate blocks of change).
- **Stage a file.** Tick the file's checkbox. A new file is always staged as a whole.
- **Stage a hunk.** Click **stage** on the hunk. A staged hunk has **unstage**.
- **Discard a hunk.** Click **discard** on an unstaged hunk. It is taken out of the files.
- **Discard a file.** Click × on the file. It goes back to its last committed state, and a new file is deleted.

Discarding asks first and tells you that it cannot be undone.

If the project is not a git repository, the Changes view says "Not a git repository", because there is nothing to compare against.

## Commit

1. Stage what you want to commit.
2. Click **generate message** to have the session's model draft a message from the staged changes, or write one yourself.
3. Edit the message.
4. Commit.

NovaCode commits with the name and email git already uses in that folder. If git has none, the commit box asks for them and saves them for this repository only, not in your global git settings. Your project's own git hooks run as usual.

If the model cannot draft (no provider, the Muse app, or an error), NovaCode writes a plain message from the diff instead. Committing never depends on a model.

## Push

Push sends the session's branch to the remote (`origin` by default).

- NovaCode uses only the GitHub token you saved in **Settings › Git & GitHub**, and only for that GitHub host.
- It does not use other stored logins on your computer, such as Git Credential Manager or the GitHub CLI.
- SSH remotes use your SSH agent and never prompt.
- Tokens are removed from any push output or error before you see it.

## Connect GitHub

Open **Settings › Git & GitHub**.

### With a device code

**sign in with GitHub** shows a device code. You enter the code on GitHub to approve NovaCode. This needs a GitHub OAuth app's client ID in **OAuth app client ID** on the same page. The client ID is public, not a secret. Without one, the section says so and offers a token instead.

### With a token

1. Create a fine-grained personal access token on GitHub for the repositories you want to use.
2. Paste it into **Settings › Git & GitHub**.
3. NovaCode checks the token with GitHub and saves it if GitHub accepts it.

The token is stored in your system keychain. It is only ever sent to the GitHub address it was saved for. NovaCode can check or remove it, but it cannot show it to you again.

NovaCode calls GitHub only after you save a token. It never reads `GH_TOKEN`, `GITHUB_TOKEN` or the GitHub CLI's settings.

### Other Git & GitHub settings

- **API base URL.** Leave it for github.com, or point it at GitHub Enterprise (`https://<your host>/api/v3`).
- **Branch prefix.** `nova/` by default.
- **Fetch the base before a new session.** New branches start from the remote's latest base.
- **Open pull requests as drafts.**
- **Merge method.** Squash (default), merge or rebase.
- **Clean up after merge.** On by default.
- **Remote.** `origin` by default.

## Open a pull request

1. Push the branch.
2. Open the pull request card in the Changes view.
3. NovaCode drafts a title and a body from the thread and the changes. The body has What changed, Why and Testing sections.
4. Edit both. Choose whether to open it as a draft.
5. Create the pull request.

From then on, the session header and the session list show its state, for example "PR #12 · 2 checks failing", "checks running", "ready to merge", "merge conflicts" or "merged #12".

A draft pull request must be marked ready on GitHub. NovaCode 1.0 has no "mark ready" button.

## Checks

The checks panel lists each check run with its status and duration. Expand a check to read the end of its log. Tokens are removed from logs.

NovaCode refreshes checks while the pull request card is on screen or a check is still running. It pauses while NovaCode is hidden and resumes when you come back. Durations update on each refresh, not every second.

## Send a failure or a review comment to the agent

- **Failing check.** Click **send to agent** on the check. NovaCode sends the check's name, GitHub's summary and the last 40 lines of its log to the thread as a follow-up message.
- **Review comment.** Click **send to agent** on the comment. NovaCode sends the file, the line, the author and the comment.

The message is sent at once. If the agent is still working, it waits in the queue. When the agent has fixed the problem, commit and push again. The checks run again on the new commit.

## Merge

1. Click the merge button on the pull request card. It is named after the method: **squash and merge**, **rebase and merge** or **merge and merge**.
2. NovaCode reads the pull request and its checks again first.
3. If checks are failing or still running, you see an amber warning and the button changes to say what is not passing and "merge anyway", for example "2 checks failing · merge anyway", for 6 seconds. Only a second click merges.
4. GitHub merges with your chosen method, and only if the branch is still at the commit NovaCode showed you.

With **Clean up after merge** on, NovaCode then:

1. deletes the remote branch;
2. moves the session back to the project folder;
3. removes the worktree, and asks first if it has uncommitted changes;
4. deletes the local branch.

The session is marked finished with "merged #12". To keep working, start a new session.

NovaCode 1.0 does not merge automatically when checks pass. Merging is always a click.

## Review sessions

Review opens as a tab in the main editor area, titled **Review** with a count. Click the Review button in the sidebar to open it, or open it again to focus the tab that is already there. It lists the sessions of the open project that wait for a look: they have changes against their base and are not merged yet. The sidebar count is the same list.

Each session is one line: its title, branch, added and removed lines, file count and its actions, aligned right. The counts come from one fresh diff of the branch against its base, committed and not. In a narrow tab the actions wrap under the title.

Expand a row with ▸, or press Enter on it, to see its changed files and its test output below. The output box grows up to half the window's height and scrolls.

- **Overlaps.** A row whose files another open session also changes shows an **overlaps** chip. Its tooltip names the shared files, and expanding the row lists them and highlights them among the files.
- **Run tests.** Runs the project's test command in the session's worktree. **Stop** ends the run.
- **Merge** lands the branch on its base in the project folder. If the base has not moved since the branch was cut, the merge fast-forwards and makes no merge commit. Otherwise it makes a merge commit titled `Merge nova/<name>: <session title>`, or `Merge nova/<name>` for a session without a title.
- **Squash** makes one commit on the base with the session's title.
- A merge refuses when the project folder or the session has uncommitted work, or when it would overwrite ignored files. Nothing changes in that case.
- A merge that would conflict also changes nothing. The row lists the conflicting files. **Resolve with agent** opens the session and sends its agent a message: merge the base into the branch, resolve the conflicts in those files, run the tests, then commit.

After a merge, or when a session's branch is already in its base, the session shows once as "merged into {base}". Its row offers **Remove worktree and branch** instead of **Discard**. That removes the worktree and the local branch and keeps the chat thread. Once the worktree is gone, the session leaves the Review list and the count.

## Walk through the changes

The walkthrough explains the session's changes one step at a time.

1. Click **walk me through** in the Changes view, or type `/review`.
2. The model puts the changes in order and gives a reason for each step.
3. Each step opens the file and highlights the lines.
4. Move with the next and back buttons, ← and → (or j and k) on the card, or **alt ]** and **alt [** anywhere.

The walkthrough and the pull request cover the whole branch, including committed work. The added and removed counts in the session list also cover the whole branch against its base; the "uncommitted" count covers only the work not committed yet.

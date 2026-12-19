# Two agents on one task

This guide tries NovaCode on a git repository you already have. You start two sessions on the same task, compare them, keep one, and delete the other.

You need a model connected (see [Getting started](getting-started.md)) and a folder that is a git repository with at least one commit.

1. **Open the repository.** Press **ctrl o** and pick the folder.

2. **Start the first session.** Press **ctrl n**. Check the bar above the message box. It reads "run in **Worktree** from …". Keep **Worktree**. Type a task, for example "Add rate limiting to login", and press **Enter**. The first message names the session and creates its worktree and branch, such as `nova/add-rate-limiting-to-login`.

3. **Start the second session on the same task.** Press **ctrl n** again. Keep **Worktree** and the same base branch in the **from** menu. To compare models, pick a different model with the model chip in the message box. Send the same task. Its branch gets a suffix, such as `-2`.

4. **Check that each one has its own folder.** Each worktree is a separate copy of the project on its own branch. Your project folder is not touched. The **Explorer** and **Changes** tabs in the sidebar show the folder of the session on screen.

5. **Watch both.** Switch between them in the session list. A spinning ring means working. An amber dot means it waits for you. A hollow ring means finished. A red dot means it failed. In **ask** mode, approve each edit or command in its card.

6. **Compare the results.** For each session:
   1. Open it and press **ctrl shift g** to open the **Changes** tab.
   2. Click **walk me through** to read the whole branch in order, committed work included.
   3. Press **ctrl j** to open the bottom panel and run your tests there. Its terminal opens in the session's worktree.

7. **Commit the one you keep.** In its **Changes** tab, tick the files you want, or click **stage all**. Click **generate message** or type your own message. Then click **commit staged**.

8. **Push and open a pull request.** Click **push**. Then click **create pull request** on the pull request card, edit the title and body, choose whether to open it as a draft, and click **open pull request**. This needs GitHub connected in **Settings › Git & GitHub**.

9. **Merge it.** Open **Review** in the sidebar and find the session's row. Click **Merge** to merge its branch into the base branch in your project folder, or **Squash** to land it there as one commit with the title you give. The project folder must be on the base branch with no uncommitted changes. If a file conflicts, NovaCode leaves the folder as it was and lists the files. To merge on GitHub instead, click **Open PR** and use the merge button on the pull request card, after the checks pass. Its label names the merge method, for example **squash and merge**. If a check is failing, the button warns. A second click merges anyway. With **Clean up after merge** on (the default), NovaCode deletes the remote branch, removes the worktree and deletes the local branch.

10. **Delete the other session.** Right-click its row in the session list, or click its **⋯** button, and choose **Delete…**. If it is running, stop it first. NovaCode then says "Stop the run first".
    - If its worktree has no uncommitted changes, the dialog says the worktree is removed and the thread is deleted. Click **delete**.
    - If it has uncommitted changes, the dialog names the branch and says those changes go with the folder. Click **cancel** to keep everything. **delete with changes** removes the changes, and NovaCode cannot bring them back.

11. **Know what survives.** Deleting removes the worktree. The branch is deleted only when git reports it fully merged. An unmerged branch stays in your repository, so its commits remain. Commit anything you want to keep before you delete. To hide a session and keep its files, choose **Archive** instead.

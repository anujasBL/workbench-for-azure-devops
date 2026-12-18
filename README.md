# Workbench for Azure DevOps

Azure DevOps pull requests, pipelines, releases, work items, sprints and wikis in VS Code, for **Azure DevOps Services** (dev.azure.com).

![A tour of the extension: the side bar, a pull request with the checks that block it, its changed files, a pipeline run waiting for approval, a classic release and a work item](media/promo/tour.gif)

*The tour and the screenshots use sample data.*

- **See why a pull request can't complete.** Failed builds, missing reviewers, open comments and other branch policies are in one list.
- **Review in the editor.** Read the diffs, comment on a line, reply, resolve, vote and complete.
- **Go from a failed build to the line that broke it.** Errors and log entries link to your local files.
- **Approve deployments.** YAML pipeline approvals and classic release approvals waiting for you are at the top of their views.
- **Work your sprint.** Create, edit and link work items, change their state, and start a branch from one.
- **Edit the wiki.** Open a wiki page as Markdown in the editor and save it back to Azure DevOps.
- **Get notified** when your run finishes, someone votes, or a review or release approval is waiting for you.

It is free and open source (MIT), and sends no telemetry.

The extension reads the git remote of the folder you have open, works out the organization, project and repository, and signs you in with your Microsoft account. You don't need to configure anything for a repository hosted on dev.azure.com or visualstudio.com.

![The Azure DevOps side bar in VS Code with its six views open (Pull Requests, Pipelines, Releases, Work Items, Sprint and Wiki), next to a pull request that shows why it cannot complete yet](media/screenshots/side-bar.png)

- [Install](#install)
- [Sign in](#sign-in)
- [Pull requests](#pull-requests)
- [Pipelines](#pipelines)
- [Releases](#releases)
- [Work items](#work-items)
- [Sprint](#sprint)
- [Wiki](#wiki)
- [Notifications and badges](#notifications-and-badges)
- [Settings](#settings)
- [Privacy and security](#privacy-and-security)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [Feedback](#feedback)
- [Development](#development)

## Install

1. In VS Code, open the Extensions view, search for **Workbench for Azure DevOps** and click **Install**, or install it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=semindra-labs.ado-workbench) or [Open VSX](https://open-vsx.org/extension/semindra-labs/ado-workbench).

   From a terminal: `code --install-extension semindra-labs.ado-workbench`
2. Open a folder whose git remote points at Azure DevOps.
3. Click the **Azure DevOps** icon in the activity bar.

The extension requires VS Code 1.90 or later. It works on Windows, macOS and Linux, and it needs the built-in Git extension to be enabled. It is turned off in untrusted workspaces, because it reads git remotes and checks out branches.

### Supported remotes

All of these are detected:

| Form | Example |
| --- | --- |
| HTTPS | `https://dev.azure.com/{org}/{project}/_git/{repo}` |
| HTTPS with user | `https://{user}@dev.azure.com/{org}/{project}/_git/{repo}` |
| Older HTTPS | `https://{org}.visualstudio.com/[DefaultCollection/]{project}/_git/{repo}` |
| Project-less (repo named like the project) | `https://dev.azure.com/{org}/_git/{repo}` |
| SSH | `git@ssh.dev.azure.com:v3/{org}/{project}/{repo}` |
| Older SSH | `{org}@vs-ssh.visualstudio.com:v3/{org}/{project}/{repo}` |

The `origin` remote is used first, and you can change that with `adoWorkbench.remoteName`. If the workspace contains several Azure DevOps repositories, run **Azure DevOps: Select Repository** to choose one.

## Sign in

Run **Azure DevOps: Sign In**, or click **Sign In** in any of the views. You can sign in two ways.

### Microsoft account (recommended)

This uses VS Code's built-in Microsoft authentication, which you can manage from the **Accounts** menu. The extension requests a Microsoft Entra ID token for Azure DevOps (resource `499b84ac-1321-427f-aa17-267ca6975798`). The token can do anything your account can do in Azure DevOps.

- It works with work and school accounts.
- Entra sign-in does not support personal Microsoft accounts for Azure DevOps. If you use one, choose the personal access token option.
- If your organization is backed by a tenant where you are a guest, set `adoWorkbench.tenant` to that tenant's ID or domain.

### Personal access token

Create an organization-scoped token at `https://dev.azure.com/{org}/_usersSettings/tokens` with these scopes:

| Scope in the token UI | Scope name | Used for |
| --- | --- | --- |
| Code: Read & write | `vso.code_write` | Pull requests, file contents, votes, completing pull requests |
| Pull request threads: Read & write | `vso.threads_full` | Comment threads |
| Build: Read & execute | `vso.build_execute` | Pipeline runs, logs, artifacts, re-running jobs and stages, running pipelines, and approving YAML pipeline approvals |
| Work Items: Read & write | `vso.work_write` | Work items, queries, state changes, comments, links |
| Release: Read, write, execute & manage | `vso.release_manage` | Classic releases: create and abandon releases, deploy and cancel stages, read deployment logs, approve and reject. *Manage* is the only Release scope that allows approving; if you don't approve releases, `vso.release_execute` (Read, write & execute) is enough for everything else. |
| Wiki: Read & write | `vso.wiki_write` | Reading and editing wiki pages. Saving a page in a code wiki also needs Code: Read & write |
| Project and Team: Read | `vso.project` | Your teams, for the **Sprint** view and the reviewer list when creating a pull request |
| User Profile: Read | `vso.profile` | Identifying you (for "Created by me" and votes) |

The Approvals API also lists **Pipeline Resources: Use** (`vso.pipelineresources_use`). If approving a YAML pipeline run fails with "missing a required scope", add it to the token.

Paste the token when you're prompted, or run **Azure DevOps: Set Personal Access Token**. It is stored in VS Code SecretStorage (your operating system's credential store) and kept separately for each organization.

Run **Azure DevOps: Sign Out** to forget a token. Your Microsoft account stays signed in to VS Code; you can manage it from the Accounts menu.

The status bar shows the connected project. Click it to see who you are signed in as, switch repositories, reconnect, or open the output log.

## Pull requests

The **Pull Requests** view has three groups for the current repository:

- **Created by me**
- **Waiting for my review**: pull requests where you are a reviewer.
- **All active**

**Create Pull Request…** (the button in the view title, the Source Control title bar, or the Command Palette) opens a pull request from your current branch:

1. If the branch isn't on the remote yet, or has unpushed commits, you're offered to push first.
2. Pick the target branch. The default branch is listed first. Branches that already have an open pull request from yours are marked, and picking one opens that pull request instead.
3. The title is suggested from your only commit, or from the branch name (`feature/123-add-login` becomes "Add login"). For the description you can list the branch's commits, type one line, or leave it empty.
4. Link work items. Items mentioned in the branch name (`feature/123-…`) or commit messages (`#123`, `AB#123`) are ticked; items assigned to you are listed too.
5. Add reviewers from your teams (optional). Required reviewers from branch policies are added by Azure DevOps.
6. Choose draft, auto-complete (with delete-branch and complete-work-items options), and whether to open the new pull request.
7. Confirm. Nothing is created until you do.

Click a pull request to open it, laid out like its page in Azure DevOps. The header shows the title, status and branches, with three tabs below.

**Overview** tab:

- **Checks**: why it can or cannot complete. Each branch policy is listed (build validation, minimum reviewers, required reviewers, comment resolution, work item linking, status checks) with its result and whether it is required, plus other blockers such as draft status, merge conflicts and required reviewers who haven't approved. Builds link to their run. The header shows a summary such as "2 of 3 required checks passed" or "Ready to complete".
- the description, rendered as Markdown
- reviewers and their votes
- linked work items (click one to open it)
- general (not file-specific) discussion, where you can reply, resolve and reactivate threads, and add new comments

![A pull request overview in VS Code: the checks list shows a failed build, a reviewer policy still waiting and unresolved comments, next to the reviewers and linked work items](media/screenshots/pull-request.png)

**Files** tab: the changed files as a folder tree, next to their diffs.

- Click a file in the tree to jump to its diff. The arrow on a diff folds it up.
- Type in **Filter files** to show only the files whose path contains the text.
- **Inline** and **Side-by-side** change the layout of the diffs.
- **All Changes ▾** shows either the whole pull request (the merge base compared with the latest iteration, as on the web) or a single commit.
- Comments on files are shown under the line they are on, where you can reply, resolve and reactivate. Resolved threads are folded up. Comments are shown for all changes, not for a single commit.
- **View** opens the full file in VS Code's diff editor, where you can also start new comments. Clicking a file under a pull request in the side bar does the same.

![The Files tab of a pull request: a folder tree of the changed files next to their inline diffs](media/screenshots/pull-request-files.png)

**Commits** tab: the pull request's commits by day. Click one to see its changes in the Files tab.

**Comments in the diff editor.** File comment threads also appear in the diff editor, using VS Code's comment UI.
- Hover over a line and click **+** to start a thread. Threads work on both sides of the diff.
- Use **Reply** to answer a thread.
- **Resolve** marks a thread as fixed, and **Reactivate** reopens it.
- Threads also appear in the **Comments** panel.

**Actions.** The header has an **Approve** button, a **Complete** button and a **⋮** menu. Voting, checking out, completing and opening in the browser are also in the context menu and the Command Palette.

- **Approve ▾**: Approve, Approve with suggestions, Wait for author, Reject, or Reset feedback. Once you've voted, the button shows your vote.
- **Check out branch** (⋮): fetches the source branch and checks it out. If you don't have a local branch for it, a tracking branch is created. An existing local branch is fast-forwarded only when that is safe. Branches from forks are not supported yet.
- **Complete**: complete now, or set auto-complete. If something blocks completion, auto-complete is offered first and the first reason is shown. Choose the merge type (merge, squash, rebase or semi-linear), whether to delete the source branch, and whether to complete linked work items. You can also edit the merge commit message. The extension asks you to confirm before completing.
- **Complete ▾ > Mark as draft**: asks first, because Azure DevOps removes existing votes. A draft has a **Publish** button instead.
- **Complete ▾ > Abandon**: asks first. An abandoned pull request has a **Reactivate** button.
- **Open in browser** and **Refresh** (⋮)

## Pipelines

The **Pipelines** view shows the 20 most recent runs of pipelines that build this repository, for the **current branch**. The view title shows the branch, and the list follows you when you switch branches.

- **Status bar**: shows the latest run for the current branch. It turns red when that run has failed. Click it to open the view.
- **Run tree**: expand a run to see its stages, jobs and steps, with status and duration. Failed and running nodes expand automatically.
- **Logs**: click a step to open its log in an editor, with timestamps removed. File references in the log are clickable, including:
  - `src/app.ts(12,5)`, as printed by MSBuild and tsc
  - `src/app.ts:12:5`, as printed by eslint, gcc, Go and Node stack traces
  - Python tracebacks

  Paths from build agents (such as `D:\a\1\s\…`, `/home/vsts/work/1/s/…` and self-hosted `_work` folders) are mapped back to your local repository.
- **Errors**: the errors and warnings of a failing step are listed under it. Click one to jump to the file and line it reports. If it reports no location, the matching line of the log opens instead.
- **Needs my approval**: YAML pipeline runs waiting at an environment for your approval are listed at the top of the view, including approvals assigned to a group you are in. Approve or reject with the ✓ and ✗ buttons; **Reassign…** is in the context menu. Click one to open its run.
- **Re-run Failed Jobs**: re-runs the failed jobs of a completed multi-stage YAML run.
- **Run Again**: queues a new run of the same pipeline on the same branch.
- **Cancel Run**: cancels a running run, after you confirm.
- **Run Pipeline…** (▶ in the view title): see below.
- **Open in Browser**: opens a run, or a specific job or step.

**Run view.** Click a run (or run **Open Run…**) to open it laid out like its page in Azure DevOps:

- The header shows the run's status, branch, commit, who started it, why, and how long it has taken.
- **Stages** appear as cards from left to right. Each card shows the stage's status, its jobs (click one to open its log), and the checks it is waiting on. An approval waiting for you has **Approve**, **Reject** and **Reassign** buttons. Other approvals show who they're waiting on.
- **Rerun stage** on a finished stage re-runs its failed jobs or all of its jobs, after you confirm.
- **Errors and warnings** from the run's steps. Click one to go to the file and line it reports.
- **Artifacts** with their size. **Download** saves one as a .zip, with progress and a Cancel button. Artifacts published to a file share can't be downloaded this way; their path is shown instead.
- The toolbar has **Approve** (or **Approve multiple**), **Run again**, **Rerun failed jobs**, **Cancel**, **Refresh** and **Open in Browser**.

The view refreshes on its own while the run is in progress.

![A pipeline run: Build and Test succeeded, and Deploy to Production waits for an approval with Approve and Reject buttons, above the run's warnings and its artifacts](media/screenshots/pipeline-run.png)

**Run Pipeline…** asks for a pipeline and a branch. For YAML pipelines in Azure Repos it then offers what the web's *Run pipeline* panel offers:

1. **Parameters**: the runtime parameters declared at the top of the pipeline's YAML file on that branch. Pick the ones to change. Booleans and parameters with a fixed list of values are chosen from a list. Other values are typed and checked as you type. Object and list parameters are entered as YAML.
2. **Stages to run**: for multi-stage pipelines, untick stages to skip them. The stage list comes from a preview of the pipeline, so it reflects your parameters.
3. **Variables**: set pipeline variables that allow *Let users override this value when running this pipeline*. Secret variables are typed into a password box.
4. A confirmation lists anything that differs from the defaults.

Classic pipelines, and YAML pipelines in other repositories, are queued on the branch you pick, as before.

The view refreshes every 15 seconds while a run is in progress and every 2 minutes otherwise. It stops polling while the VS Code window is in the background. Logs of steps that are still running reload when you click Refresh.

## Releases

The **Releases** view shows the project's **classic release pipelines** (the *Pipelines → Releases* page on the web). It doesn't show YAML pipelines; those appear in the **Pipelines** view.

```
🔔 Needs my approval                          2 waiting
   ⇥ Production: pre-deployment approval      Web › Release-42 · 2h ago     ✓ ✗
   ⇤ QA: post-deployment approval             API › Release-17 · 1d ago     ✓ ✗
🚀 Release pipelines
   🚀 Web                                                                   +
      ⏸ Release-42                            ✓ Dev  ›  ✓ QA  ›  ⏸ Production
         ✓ Dev                                Succeeded · 3h ago            🚀
         ✓ QA                                 Succeeded · 2h ago            🚀
         ⏸ Production                         Pre-deployment approval pending ✓ ✗
            ⇥ Pre-deployment approval         Pending · Bob Fernando · you can approve
            ○ Deployment                      Not deployed
            ⇤ Post-deployment approval        Pending · Release Managers
```

- **Needs my approval** lists every approval waiting for you, including approvals assigned to a group you are in. Each row starts with the stage and says whether it's a **pre-deployment** approval (before the stage deploys, ⇥ icon) or a **post-deployment** approval (after it has deployed, ⇤ icon). Approve or reject with the ✓ and ✗ buttons.
- **Release pipelines** shows your release pipelines in their folders. Expand one to see its 10 most recent releases. Each release row shows all of its stages in order, with a symbol for each:
  - ✓ succeeded
  - ⟳ deploying
  - ⏸ waiting for approval
  - ✗ failed or rejected
  - ◐ partially succeeded
  - ⊘ canceled
  - ○ not deployed
- **Stages**: expand a release to see its stages. A stage that has approvals expands into three steps, in the order they happen: its **pre-deployment approvals**, the **deployment**, then its **post-deployment approvals**. Each approval shows its status (pending, approved, rejected, skipped), who it's assigned to or who acted, and *you can approve* when it's yours. Stages waiting for approval expand automatically.

Hover over any row for details. Colors follow Azure DevOps: purple for waiting for approval, blue for deploying, green for succeeded, red for failed or rejected.

**Release view.** Click a release, one of its stages or an approval (or run **Open Release…**) to open the release laid out like its page in Azure DevOps:

- **Release**: how it was triggered, by whom and when, and its artifacts with their version (click it to open the build) and branch.
- **Stages** as a graph, joined the way they trigger each other: stages that start after the release, chains of stages that start after one another, and parallel branches on their own rows.
- Each stage card has its status, who it's waiting on and for how long (or when and for whom it deployed), and buttons: **Approve** and **Reject** when an approval is waiting for you; otherwise **Deploy** / **Redeploy**, **Cancel** and **Logs**. Deploy and Cancel for any stage are also in the toolbar.
- The circles on either side of a stage are its **pre-** and **post-deployment conditions**: approvals and **deployment gates**. They are purple and filled while an approval is pending, blue while gates are being evaluated, green when approved or the gates succeeded, red when rejected or the gates failed, and grey when the stage has neither. A shield marks a stage with gates but no approvers. Hover for the approvers, their comments, and the gates. Click one that's yours to approve or reject. A stage whose gates are being evaluated says which gates and for how long.
- **Logs** opens a stage's deployment logs in VS Code. Pick a task (the failed one is preselected) to open its log in an editor, or open all of them in the browser.
- The toolbar has **Deploy ▾** and **Cancel ▾** (pick a stage), **Approve multiple** (approve several of your pending approvals with one comment), **Abandon**, **Refresh** and **Open in Browser**.
- **Variables** tab: the release's variables, each stage's variables, and linked variable groups with the stages they apply to, as the release was created. Secret values are never shown.
- **History** tab: when the release was created, deployments requested and their results, approvals, gate results and ignored gates, and abandonment, newest first. It is built from the release itself, so edits to the release (such as changed variables) are only shown on the web.

![A classic release: Web and Api stages in Dev, QA and Production, with Web Production waiting for approval and Api QA deploying](media/screenshots/release.png)

The view refreshes on its own while it's showing: every few seconds while a stage is deploying, every couple of minutes otherwise.

**Create Release…** (+ on a release pipeline or in the view title):

1. **Artifacts**: for each build artifact, pick the run to release, or keep the default version configured in the pipeline. Other artifact types (such as Git or GitHub) use their default version.
2. **Stages**: every stage is listed with how it normally starts: *Starts automatically when the release is created*, *Starts after QA*, or *Manual only*. Tick the stages to deploy as soon as the release is created. Automatic stages start ticked.
   - Untick an automatic stage to deploy it manually later.
   - Tick a manual stage, or one that normally waits for another stage, to deploy it straight away.
   - Stages with pre-deployment approvals still wait for their approvers.
3. **Description** (optional), then confirm. The confirmation lists which stages deploy now and which wait.

Other actions, from the buttons on each row, the context menu, or the Command Palette:

- **Deploy Stage…** / **Redeploy** (🚀): starts a deployment of a stage that isn't currently deploying, after you confirm.
- **Cancel Deployment** (■): cancels a stage that is deploying, queued or scheduled, after you confirm.
- **Approve…** / **Reject…** (✓ / ✗): on an approval that's yours, or on a stage that is waiting for your approval. You can add a comment. Rejecting asks you to confirm.
- **Open Deployment Logs…**: on a stage.
- **Abandon Release…**: on an active release. Its stages stop and it can no longer be deployed. You can give a reason, and you're asked to confirm.
- **Open in Browser**: on any release, stage, approval or release pipeline.

While the view is visible, it refreshes every 15 seconds if a deployment is running and every 2 minutes otherwise, using the same settings as the Pipelines view. It doesn't poll while the view is hidden or the window is in the background.

## Work items

The **Work Items** view shows:

- **Assigned to me**: your items in this project, most recently changed first. States listed in `adoWorkbench.workItems.excludedStates` are hidden.
- **My Queries** and **Shared Queries**: your saved queries, with folders. Expand a query to run it. Flat, tree and one-hop queries are all supported, up to 200 results.

**Search Work Items** (the search icon on the Work Items and Sprint views, or the Command Palette) finds an item by ID or title:

- Type an ID as `123`, `#123` or `AB#123`, or paste a work item link. The ID is found in any project you can see, and is also searched for in titles.
- Type words from the title. Items in this project whose title contains every word, in any order and any case, are listed, most recently changed first, up to 50.
- Before you type, your assigned items are suggested.
- Choose an item to open it, or use its button to open it in the browser.

Search only reads; it doesn't change anything.

Click an item to open it. The item view shows its fields, description, repro steps and acceptance criteria, its related work, and its discussion.

**Related work** lists the linked work items by link type (Parent, Child, Related, Predecessor, and so on), each with its type color, ID, title and state. Hover for the full title and the assignee. Click one to open it in its own view. Linked pull requests, commits and branches are counted below the list.

![A user story in the item view, with its description, discussion, details and related work grouped by Parent, Child and Related](media/screenshots/work-item.png)

From the item view, the tree's context menu, or the Command Palette you can:

- **Change state**: lists the states defined for the item's type. The change is rejected if someone else updated the item since you loaded it.
- **Comment**: add a comment, using the box in the item view or a prompt.
- **Create Branch**: the name is suggested from `adoWorkbench.workItems.branchNameTemplate` (for example `feature/42-add-login-page`), and you can edit it. You choose whether to branch from the latest default branch or your current branch, and the new branch is checked out. You can then push it and link it to the work item.
- **Link Commit**: pick one of the last 30 commits on your current branch. The link resolves in Azure DevOps once the commit has been pushed.
- **Link Pull Request**: pick an active pull request in this repository.
- **Open in Browser**

### Create work items

- **New Work Item…** (the + icon on the Work Items view title) asks for the type and title. Types are listed in backlog order (Epic, Feature, Story, Task, Bug, then others); types you can't create, such as code review requests and test plans, are left out.
- **New Child Work Item…** (right-click an item, or **New Child** in the item view) creates an item under it. The usual child type is suggested first (a Feature under an Epic, a Story under a Feature, a Task under a Story or Bug). The new item gets the parent link and the parent's area and iteration.
- **New Work Item in This Sprint…** (the + icon on the Sprint view title) puts it in the current sprint.
- Before it's created you can choose to assign it to yourself, add it to the sprint, and open it afterwards.

### Edit work items

Right-click an item and choose **Edit**, or use the item view: click the title's pencil, the assignee, the area or the iteration, or **Edit ▾**.

- **Title** (up to 255 characters).
- **Assign To…**: anyone in your teams, yourself, nobody, or someone else by their sign-in email.
- **State**, **Priority** and **Remaining Work**.
- **Tags**: tick to add, untick to remove, or type a new tag.
- **Iteration**: the current sprint first, then upcoming ones, then the backlog and past sprints.
- **Area**.
- **Description**: edited as plain text in the item view. If the description has formatting (links, lists, images, bold), you're warned that saving replaces it with plain text; edit those in the browser to keep the formatting.

Every edit is rejected if someone else changed the item since it was loaded, so nobody's change is overwritten.

### Link work items

- **Add Link…** (right-click an item, or **Add Link** in the item view's Related work card): choose **Parent**, **Child**, **Related**, **Predecessor**, **Successor**, **Duplicate** or **Duplicate of**, then find the other item by ID or title. An item has only one parent; if it already has one, you're asked before it is replaced.
- **Remove Link…**: pick one or more links to other work items. The linked items themselves are not changed.

## Sprint

The **Sprint** view shows your team's current iteration, grouped like a taskboard: **To do**, **In progress**, **Resolved** and **Done** (collapsed). Each group shows its item count and remaining hours. Each item shows its state, who it's assigned to and its remaining work; hover for its parent and priority.

The line above the list shows the team, the sprint dates, working days left, how many items are done and the total remaining work.

- **Show only my items / Show all items** (the person icon in the view title).
- **Group by Person / Group by State** (in the view's **…** menu): see who has what. Each person shows their open items, remaining hours and done items; you're first and unassigned work is last.
- **New Work Item in This Sprint…** (the + icon).
- **Select Team…**: by default the view uses your team, or the project's default team if you are in several. You can pick any team in the project.
- On an item: the same actions as in the Work Items view: **Change State** and **Assign to Me** (also as buttons on the item), **Assign To…**, **Edit**, **Comment**, **New Child Work Item…**, **Add Link…**, **Remove Link…**, **Create Branch**, **Open** and **Open in Browser**. Edits are rejected if someone else changed the item since it was loaded.
- **Open Sprint in Browser** (in the view's **…** menu) opens the taskboard.

Drag-and-drop between columns is out of scope; use **Change State**.

## Wiki

The **Wiki** view shows the project wiki and any code wikis (wikis published from a folder of a repository), with their pages in the same order as in Azure DevOps.

- Click a page to open it as a Markdown file in the editor. It opens read-only, so it can't be changed by accident. Use VS Code's **Open Preview** (the preview icon in the editor title) to see it rendered.
- Click **Edit** (the pencil in the editor title) to change the page. **Save** updates the page in Azure DevOps and locks it again; **Discard Changes** goes back to the version you opened. **Ctrl+S** (**Cmd+S** on macOS) also saves, and keeps the page open for editing. In a code wiki, each save is a commit to the wiki's branch.
- A page you add with **New Wiki Page…** opens ready to edit.
- A save is rejected if someone else changed the page after you opened it, so their changes are never overwritten. Copy your text, use **Revert File** to load their version, and add your changes again.
- **New Wiki Page…**: the + icon in the view title adds a page at the top level. On a wiki or a page (right-click, or the + button on the row), it adds a page inside it.
- **Open Wiki in Browser**: in the view's **…** menu, on a wiki or page, and in the editor title of an open page.

Closing a page and opening it again loads the latest version. Pages can't be renamed, moved or deleted from VS Code yet.

## Notifications and badges

While VS Code is focused, the extension checks every minute (every 15 seconds while one of your runs is in progress) and tells you when:

- **a pipeline run you started, or triggered by pushing, finishes.** Failures are shown as errors, with **Open in Browser**.
- **a pull request starts waiting for your review**, including a draft that was published.
- **someone votes on one of your pull requests.**
- **a release approval starts waiting for you**, with **Approve…**.

Nothing is reported for what was already there when VS Code started. If more than three things of one kind happen at once, they are summarized in one message.

The views show badges: the number of pull requests waiting for your review on **Pull Requests**, your runs in progress on **Pipelines**, and release approvals waiting for you on **Releases**.

Nothing is checked while VS Code is in the background; the check runs as soon as you come back. Each kind of notification can be turned off in settings.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `adoWorkbench.authMethod` | `auto` | `auto`, `microsoft` or `pat`. With `auto`, the extension uses the method you last chose, otherwise a Microsoft session, otherwise a stored token. |
| `adoWorkbench.tenant` | (empty) | The Entra tenant to sign in to, if it isn't your home tenant. |
| `adoWorkbench.remoteName` | `origin` | The preferred git remote. |
| `adoWorkbench.pipelines.pollIntervalSeconds` | `15` | Polling interval while a pipeline run or release deployment is in progress. |
| `adoWorkbench.pipelines.idlePollIntervalSeconds` | `120` | Polling interval otherwise. |
| `adoWorkbench.workItems.excludedStates` | Closed, Done, Removed, Completed, Cut | States hidden from **Assigned to me**. |
| `adoWorkbench.notifications.pipelineRuns` | `all` | `all`, `failedOnly` or `off`: notifications for your finished pipeline runs. |
| `adoWorkbench.notifications.reviewRequests` | `true` | Notify when a pull request starts waiting for your review. |
| `adoWorkbench.notifications.votes` | `true` | Notify when someone votes on your pull requests. |
| `adoWorkbench.notifications.releaseApprovals` | `true` | Notify when a release approval starts waiting for you. |
| `adoWorkbench.notifications.pollIntervalSeconds` | `60` | How often to check for notifications and badges while VS Code is focused (minimum 30). |
| `adoWorkbench.workItems.branchNameTemplate` | `feature/${id}-${title}` | Branch name template. You can use `${id}`, `${title}` and `${type}`. |

### Colors

The views and panels use the Azure DevOps color scheme:
- Status colors for runs, stages, votes and pull requests.
- The default process colors for work item types (Bug, User Story, Task, Feature, Epic and others) and state categories (Proposed, In Progress, Resolved, Completed).
- Service colors for the group rows, as Azure DevOps colors its service icons: Boards green for **Assigned to me** and queries, Repos orange for the pull request groups, and Pipelines blue for release pipelines. Rows that have a status (pull requests, runs, approvals) keep their status color instead.

Each color is a theme color you can change with `workbench.colorCustomizations`, for example:

```json
"workbench.colorCustomizations": {
  "adoWorkbench.status.succeeded": "#2EA043",
  "adoWorkbench.workItem.bug": "#FF5555"
}
```

Type `adoWorkbench.` inside `workbench.colorCustomizations` in your settings to see the full list. Custom work item types and states use the neutral and In Progress colors.

## Privacy and security

- **No telemetry.** The extension sends nothing anywhere except to `dev.azure.com` and `vsrm.dev.azure.com` (Release Management), for your own organization. When you download an artifact, Azure DevOps may redirect the download to its storage; that request is made **without** your token, which is only ever sent to Azure DevOps hosts over https.
- **Tokens** are kept in memory or in VS Code SecretStorage, and never in settings or files. They are never written to the output channel. The log records only the method, path, query parameter *names* and status of each request. As a second safeguard, every log line is scrubbed for anything that looks like a credential.
- **Webviews** (the pull request overview and the work item view) run under a strict Content Security Policy that allows only the extension's own script. HTML that comes from Azure DevOps, such as descriptions and comments, is sanitized before it is shown.
- **Write actions only happen when you trigger them.** These are creating pull requests, setting auto-complete, voting, commenting, completing, marking as draft, publishing, abandoning or reactivating a pull request, re-running, queuing, creating and abandoning releases, deploying, approving, reassigning approvals, changing state, assigning, setting remaining work or priority, and linking. Creating, completing or abandoning a pull request, marking one as a draft, cancelling a run, re-running a stage, running a pipeline with changed parameters, stages or variables, creating or abandoning a release, deploying or cancelling a stage, and rejecting an approval ask you to confirm first.
- **Rate limits.** The client follows Azure DevOps rate-limit guidance. It honors `Retry-After` on any response, and retries throttled (429) and transient (5xx) responses with backoff.

## Limitations

The following are out of scope for this version:

- Azure DevOps Server (on-premises)
- TFVC
- Test plans
- Board drag-and-drop
- AI features

Known gaps:

- Creating a pull request: the description is one line or the commit list; edit longer Markdown in the browser. Reviewers are offered from your teams only. Auto-complete set at creation uses a regular merge (no fast-forward); change it with **Complete…**.
- Policies: an expired or manual build validation can't be queued from VS Code yet; use **View build** or **Open in Browser**.
- Checking out pull requests from forks.
- Team reviewer groups: **Waiting for my review** lists only pull requests where you are a reviewer yourself.
- Images in descriptions that are stored as Azure DevOps attachments don't display, because they need authentication.
- Wiki previews use VS Code's Markdown preview, so wiki-only syntax such as `[[_TOC_]]`, Mermaid diagrams, @mentions and #work item links isn't rendered, and images stored as wiki attachments don't display.
- Classic release approvals can't be reassigned or deferred ("Approve with deferred deployment") from VS Code, because the Release Approvals API has no documented way to do either; use **Open in Browser**. Gates can't be ignored from VS Code. Scheduled deployments aren't shown.
- YAML pipeline approvals can be reassigned only to people in your teams.
- **Run Pipeline…** reads runtime parameters only from pipelines whose YAML is in Azure Repos, and only from the pipeline's own file, not from templates it extends.
- **Re-run Failed Jobs** and **Rerun stage** apply only to multi-stage YAML pipelines. For classic pipelines, use **Run Again**.

## Troubleshooting

- **Nothing shows up.** Run **Azure DevOps: Show Connection**. If it says *noRepo*, the folder's remotes aren't Azure DevOps URLs. Check with `git remote -v`.
- **"Azure DevOps rejected your Microsoft sign-in".** Personal Microsoft accounts, and accounts outside the organization's tenant, can't use Entra sign-in. Set `adoWorkbench.tenant` or use a personal access token.
- **403 / "missing a required scope".** Your token is missing one of the scopes listed in [Personal access token](#personal-access-token). If only the Releases view shows *No access*, the token is missing the Release scope. If the Sprint view shows *No access to teams or sprints*, or no reviewers are offered when creating a pull request, the token is missing **Project and Team: Read**. If the Wiki view shows *No access to the wiki*, the token is missing **Wiki: Read & write**.
- **Checks say "Branch policies could not be loaded".** The policy API needs Code (read). The rest of the pull request still works.
- **Details.** **Azure DevOps: Show Output** opens the extension's log. To see each request, set the log level to *Debug* (Command Palette: **Developer: Set Log Level…**).

## Feedback

Found a bug, or missing something you use on the web? [Open an issue](https://github.com/semindra-labs/workbench-for-azure-devops/issues). If the extension is useful to you, a [review on the Marketplace](https://marketplace.visualstudio.com/items?itemName=semindra-labs.ado-workbench&ssr=false#review-details) helps other Azure DevOps users find it.

## Development

```sh
npm install
npm run build        # bundle with esbuild into dist/
npm run watch        # rebuild on change; press F5 to launch the Extension Development Host
npm run typecheck
npm test             # unit tests (remote parsing, API client, models, sanitizer)
npm run test:smoke   # launches VS Code against a throwaway repo (downloads VS Code into .vscode-test/ on first run)
npm run package      # typecheck + tests + production bundle + releases/ado-workbench-<version>.vsix
npm run screenshots  # retake the images in media/screenshots/ in a clean VS Code with sample data
```

Layout:

| Path | Purpose |
| --- | --- |
| `src/api/` | The only module that talks to Azure DevOps: `http.ts` (auth header, retries, rate limits, paging, errors) and `client.ts` (typed endpoints) |
| `src/auth/` | Microsoft sign-in and personal access tokens |
| `src/remote/` | Git remote URL parsing |
| `src/connection.ts` | Finds the repository, signs in, and exposes the client |
| `src/pr/`, `src/pipelines/`, `src/releases/`, `src/workitems/`, `src/sprint/`, `src/wiki/`, `src/notifications/` | The features |
| `test/unit/` | Mocha unit tests, with no VS Code dependency |
| `test/integration/` | Extension-host smoke test |
| `test/screenshots/` | Sample data and the script that takes the screenshots. Never part of the published extension |

To try a build without the Marketplace, install the VSIX: `code --install-extension releases/ado-workbench-<version>.vsix`, or **Install from VSIX…** in the Extensions view's **…** menu.

### Publishing

The extension is published as `semindra-labs.ado-workbench` to the Visual Studio Marketplace and Open VSX by the **Publish extension** GitHub Actions workflow ([.github/workflows/publish.yml](.github/workflows/publish.yml)). It uses Trusted Publishing (OIDC) for both, so no token is stored anywhere.

One-time setup, with repository owner `semindra-labs`, repository `workbench-for-azure-devops`, workflow `publish.yml` and no environment in both places:

- **Visual Studio Marketplace**: on the [publisher management page](https://marketplace.visualstudio.com/manage), open the **semindra-labs** publisher, select **Trusted Publishing** and create a policy.
- **Open VSX**: in [Settings > Trusted Publishers](https://open-vsx.org/user-settings/trusted-publishers), pick the **semindra-labs** namespace and register a trusted publisher for the extension.

To release:

1. Update `version` in `package.json` and `package-lock.json`, and add the section to `CHANGELOG.md`. Commit and tag `vX.Y.Z`.
2. Push to `main`. **This releases the new version**: a push that changes `package.json` starts the workflow. It runs the typecheck and unit tests, builds `releases/ado-workbench-<version>.vsix` and publishes that file to both registries. A registry that already has the version is skipped, so if one fails you can run the workflow again from **Actions > Publish extension > Run workflow**.

To publish from your own machine instead, run `npm run package` and upload `releases/ado-workbench-<version>.vsix` on the publisher management page and on Open VSX. Global personal access tokens were retired on 1 December 2026, so `vsce login` with a PAT is not recommended.

### Icons

The icons in the trees and view titles are from Microsoft's open-source [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons) (MIT, see [media/icons/LICENSE-fluentui-system-icons.txt](media/icons/LICENSE-fluentui-system-icons.txt)). They are bundled as an icon font, `media/icons/ado-workbench-icons.woff`, and contributed as `adoWorkbench-*` icons, so they follow your theme and can be colored.

To change them, edit the SVGs in `media/icons/src/` (the file name is the icon id) and keep the code points in `media/icons/codepoints.json`. Then rebuild the font with [fantasticon](https://github.com/tancredi/fantasticon) (WOFF output, `normalize`, `fontHeight` 1000, those code points).

The extension icon and the Activity Bar icon (`media/icon.svg`, `media/ado.svg`) are original artwork, not the Azure DevOps logo.

## License

[MIT](LICENSE). Bundled Fluent UI icons: MIT, © Microsoft Corporation.

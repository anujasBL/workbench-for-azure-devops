# Changelog

## 1.2.0
2026-12-18

- **Wiki view**: the project wiki and code wikis, with their pages in the same order as in Azure DevOps.
  - Click a page to open it as Markdown in the editor, and use **Open Preview** to see it rendered. Pages open read-only, so they can't be changed by accident.
  - Click **Edit** to change a page, then **Save** to update it in Azure DevOps, or **Discard Changes**. In a code wiki, each save is a commit to the wiki's branch.
  - A save is rejected if someone else changed the page after you opened it, so their changes are never overwritten.
  - **New Wiki Page…** adds a page at the top level or inside another page. **Open Wiki in Browser** opens a wiki or page in Azure DevOps.
- If you sign in with a personal access token, add the **Wiki: Read & write** scope to use the Wiki view.

## 1.1.1
2026-12-17

- The extension is now listed as **Workbench for Azure DevOps: Pull Requests, Pipelines, Boards**. Its ID is still `semindra-labs.ado-workbench`, so you get this update as usual.
- The Marketplace page starts with a short tour and a summary of what the extension does, and the extension is easier to find in search. Nothing else has changed.

## 1.1.0
2026-12-16

**Pull request view**, now laid out like the page in Azure DevOps:

- **Fewer buttons**: **Approve ▾** holds the votes, **Complete ▾** holds Complete, Mark as draft and Abandon, and a **⋮** menu holds Check out branch, Open in browser and Refresh. Once you've voted, the button shows your vote.
- **Files** tab: a folder tree next to the diffs, inline or side by side, with a file filter. Comments on files are shown under their line, where you can reply and resolve. **View** opens the full diff in the editor.
- **Commits** tab: the pull request's commits by day. Click one, or pick it under **All Changes ▾**, to see only its changes.
- **New actions**: mark as draft, publish, abandon and reactivate.
- The page no longer reloads when something changes, so you keep your place and what you were typing.

## 1.0.1
2026-12-15

- The source code and issue tracker have moved to [semindra-labs/workbench-for-azure-devops](https://github.com/semindra-labs/workbench-for-azure-devops) on GitHub. The links on the Marketplace page now go there. Nothing else has changed.

## 1.0.0
2026-12-15

- **Available on the Visual Studio Marketplace** as `semindra-labs.ado-workbench`. If you installed an earlier VSIX build (`local.ado-workbench` or `anujasBL.ado-workbench`), uninstall it first. The Marketplace version is a different extension to VS Code, so it doesn't see a personal access token saved by the old build. Run **Azure DevOps: Set Personal Access Token** again, or sign in with your Microsoft account.
- **Release view**: a stage waiting for approval now says whether it is a pre- or post-deployment approval, and Approve and Reject sit on the side of the gate they belong to, as in Azure DevOps.
- Cards in all views have slightly rounder corners.

## 0.9.1
2026-12-14

- **Related work in the item view**: linked work items are listed by link type (Parent, Child, Related, …) with their type color, ID, title and state. Click one to open it. Previously the view only counted children and related items.

## 0.9.0
2026-12-10

**Pipelines (YAML)**

- **Approvals and checks**: runs waiting at an environment for your approval appear under **Needs my approval** at the top of the Pipelines view. You can approve, reject or reassign them there, in the run view, or from the Command Palette.
- **Run view**: click a run to open it laid out like its page in Azure DevOps. It shows stage cards with their jobs, approvals and checks, the run's errors and warnings, and its artifacts. The view refreshes on its own while the run is in progress.
- **Rerun stage**: re-run a finished stage's failed jobs, or all of its jobs.
- **Artifacts**: list a run's artifacts with their size, and download one as a .zip with progress and cancel. Your token is sent only to Azure DevOps hosts, never to the storage a download is redirected to.
- **Run Pipeline…** now asks for runtime parameters (read from the pipeline's YAML on the chosen branch), lets you untick stages to skip, and lets you set variables that can be overridden at queue time, then confirms what differs from the defaults.

**Releases**

- The release view has **Variables** and **History** tabs.
- **Deployment gates** are shown on the stage graph and cards beside approvals: which gates, whether they're being evaluated, succeeded or failed, and which were ignored.
- **Deployment logs open in VS Code**: pick a task of a stage's latest deployment to open its log in an editor.
- **Abandon Release…** from the release view toolbar and the release context menu.

## 0.8.0
2026-12-10

- **Release view**: click a release, stage or approval to open the release laid out like its page in Azure DevOps. The trigger and artifacts appear on the left, and the stages are drawn as a graph with pre- and post-deployment approval gates. Each stage shows its status, who it's waiting on and for how long, and its Approve, Reject, Deploy, Cancel and Logs actions. The toolbar has Deploy, Cancel and Approve multiple. The view refreshes on its own while it's open.

## 0.7.0
2026-12-10

- **Create work items**: New Work Item (Work Items view), New Work Item in This Sprint (Sprint view) and New Child Work Item (on any item, and in the item view). The usual child type is suggested, and a child gets the parent link, area and iteration.
- **Edit work items**: title, assignee (anyone in your teams or by email), tags, iteration, area and description (as plain text, with a warning when that would drop formatting), from an **Edit** submenu and from the item view.
- **Link work items** to each other: Parent, Child, Related, Predecessor, Successor, Duplicate and Duplicate of, with a confirmation before replacing a parent. **Remove Link** removes one or more links.
- **Sprint**: group by person to see who has what, and create work items in the sprint.
- The item view: click the title, assignee, area or iteration to change them; Edit, New Child, Add Link and Remove Link buttons; tags can be edited.
- Fixed: a folder whose git remotes load after the repository opens could stay at "no Azure DevOps repository" until another git event.

## 0.6.0

- **Search Work Items** by ID (`123`, `#123`, `AB#123` or a pasted link) or by words from the title, from the Work Items and Sprint view title bars or the Command Palette. Suggests your assigned items before you type.

## 0.5.1

- **Azure DevOps–style icons** from Microsoft's Fluent UI System Icons: work item types as on Azure Boards (the clipboard with a check for Tasks, bug, book, trophy, crown and others, in their type colors), plus icons for pull requests, queries, releases, release pipelines and approvals. Each view also has an icon, shown when you move it to the panel or its own Activity Bar slot.
- **Service colors** for group rows, as in Azure DevOps: Boards green (Assigned to me, queries), Repos orange (pull request groups) and Pipelines blue (release pipelines). New theme colors `adoWorkbench.service.boards`, `.repos` and `.pipelines`.
- **New extension icon**: the DevOps loop with a cloud badge, and a matching Activity Bar icon.

## 0.5.0

- **Renamed to Workbench for Azure DevOps** (was ADO Workbench for Azure DevOps). The extension ID, commands and settings (`adoWorkbench.*`) are unchanged, so existing settings and sign-in carry over. The output channel is now named "Workbench for Azure DevOps".
- **Create Pull Request** from the current branch (Pull Requests view title, Source Control title bar, Command Palette):
  - offers to push the branch first
  - target branch with the default first; an existing pull request for the same branches is opened instead of duplicated
  - title and description suggested from the commits or branch name
  - work items mentioned in the branch name or commits (`#123`, `AB#123`) are linked; items assigned to you are offered
  - reviewers from your teams, draft, and auto-complete
  - a confirmation before anything is created
- **Checks: why a pull request can't complete.** The overview lists every branch policy with its result (build validation, reviewers, comments, work item linking, status checks), plus draft, conflicts and required reviewers. The header and the tree show a summary; **Complete…** explains what blocks it and offers auto-complete first.
- **Notifications and badges** for your finished pipeline runs, new review requests, votes on your pull requests and release approvals waiting for you. Badges on the Pull Requests, Pipelines and Releases views. Checked only while VS Code is focused; each kind can be turned off.
- **Sprint view**: your team's current iteration grouped into To do, In progress, Resolved and Done, with days left and remaining work. Filter to your items, switch team, and change state, assign to yourself, set remaining work or priority.
- New commands on work items: **Assign to Me**, **Set Remaining Work…**, **Set Priority…**.
- Personal access tokens now also need **Project and Team: Read** (`vso.project`) for teams.

## 0.4.0

- **Releases view, reorganized:**
  - Two groups: **Needs my approval** (with a count) and **Release pipelines**.
  - Each release row shows all its stages in order with status symbols, such as `✓ Dev › ⟳ QA › ⏸ Prod`.
  - Expanding a stage shows its pre-deployment approvals, then the deployment, then its post-deployment approvals.
  - Each approval shows its status, approver or the person who acted, and whether you can approve it.
- **Pre- and post-deployment approvals are labeled everywhere:**
  - in row text ("Production: pre-deployment approval")
  - in distinct icons for each phase
  - in stage statuses ("Pre-deployment approval pending")
  - in hovers that say what each phase means
- **Choose stages when creating a release:**
  - Every stage is listed with its trigger.
  - Untick automatic stages to hold them back, or tick manual and after-stage stages to deploy them right away.
  - The confirmation lists what deploys now and what waits.

## 0.3.0

- **Azure DevOps colors.** Pipeline runs, release stages, pull requests and work items use the Azure DevOps palette:
  - Pull request icons show where the review stands: approved, waiting for author, rejected or merge conflicts.
  - Work item icons use their type's color.
  - Changed files in a pull request show Source Control–style A/M/D/R badges.
  - Hovers include colored status and state dots.
  - All the colors are theme colors you can customize.
- **Pull request overview, redesigned after Azure Repos:**
  - a status pill and branch chips
  - colored vote buttons
  - reviewer avatars with vote badges
  - work items with type colors and state dots
  - comment threads with status pills
  - a sidebar for reviewers and work items
- **Work item view, redesigned after Azure Boards:**
  - a header bar in the type's color, with the assignee's avatar and the state's color dot
  - a Details sidebar
  - tags as pills
  - related work
  - avatars in the discussion

## 0.2.0

- **Releases** (classic release pipelines): a new view lists release pipelines in their folders, their recent releases and each release's stages, plus the approvals waiting for you. You can create a release (choosing build versions and which stages deploy automatically), deploy, redeploy or cancel a stage, and approve or reject deployments.
- Personal access tokens need one more scope for releases: Release (manage), or Release (execute) if you don't approve releases.

## 0.1.0

First version.

- Connects with no setup: reads the git remote (dev.azure.com and visualstudio.com, over HTTPS or SSH) and signs in with a Microsoft account, or with a personal access token as a fallback.
- **Pull requests**: lists pull requests you created, pull requests waiting for your review, and all active ones. An overview shows the description, reviewers, linked work items, files and discussion. Diffs show inline comment threads, where you can reply, resolve, reactivate and start new threads. You can also vote, check out the branch, and complete the pull request (now or with auto-complete).
- **Pipelines**: shows runs for the current branch, with a status bar item for the latest run. Expanding a run shows its stages, jobs and steps. Step logs open in an editor, with clickable file locations. You can jump from an error to the file it reports, re-run failed jobs, run a pipeline again, queue a pipeline, and cancel a run.
- **Work items**: shows items assigned to you and your saved queries. You can open an item, change its state, comment on it, create a branch from it, and link it to a commit or a pull request.

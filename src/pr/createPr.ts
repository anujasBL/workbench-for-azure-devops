import * as vscode from 'vscode';
import { DEFAULT_WORK_ITEM_FIELDS } from '../api/client';
import { IdentityRef, WorkItem } from '../api/types';
import { AdoConnection, ConnectionManager } from '../connection';
import { RefType } from '../git/gitTypes';
import { showError } from '../util/errors';
import { log } from '../util/log';
import { assignedToMeWiql, field, idsFromWiql, workItemIcon } from '../workitems/workItemModel';
import {
  buildNewPullRequest,
  CommitInfo,
  detectWorkItemIds,
  orderTargetBranches,
  remoteBranchNames,
  subject,
  suggestDescription,
  suggestTitle,
} from './createPrModel';
import { shortRef } from './prModel';

const MAX_TITLE = 400;

export interface CreatePrHooks {
  /** Opens the overview of a pull request. */
  open(prId: number): Promise<void>;
  /** Refreshes the pull request list. */
  refresh(): void;
}

/**
 * Creates a pull request from the current branch: push if needed, pick a
 * target, title and description from the commits, linked work items,
 * reviewers, draft and auto-complete, then a confirmation before anything is
 * written.
 */
export async function createPullRequest(connections: ConnectionManager, hooks: CreatePrHooks): Promise<void> {
  const conn = connections.connection;
  if (!conn) {
    void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
    return;
  }
  try {
    await run(conn, hooks);
  } catch (e) {
    showError('Could not create the pull request', e);
  }
}

async function run(conn: AdoConnection, hooks: CreatePrHooks): Promise<void> {
  const repo = conn.gitRepo;
  const remote = conn.remoteName;
  const head = repo.state.HEAD;
  if (!head?.name) {
    void vscode.window.showWarningMessage('Check out a branch first. A pull request needs a source branch.');
    return;
  }
  const local = head.name;
  const defaultBranch = shortRef(conn.repo.defaultBranch);

  // 1. Make sure the branch is on Azure DevOps.
  let source = head.upstream?.remote === remote ? head.upstream.name : local;
  if (!head.upstream || head.upstream.remote !== remote) {
    if (local === defaultBranch) {
      void vscode.window.showWarningMessage(`You are on ${local}, the default branch. Create a branch for your changes first.`);
      return;
    }
    const push = 'Push and Continue';
    const answer = await vscode.window.showInformationMessage(
      `${local} is not on ${remote} yet. Push it so you can open a pull request?`,
      { modal: true },
      push,
    );
    if (answer !== push) {
      return;
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Pushing ${local}` }, () =>
      repo.push(remote, local, true),
    );
    source = local;
  } else if ((head.ahead ?? 0) > 0) {
    const push = 'Push and Continue';
    const skip = 'Continue Without Pushing';
    const answer = await vscode.window.showInformationMessage(
      `${local} has ${head.ahead} commit${head.ahead === 1 ? '' : 's'} that ${head.ahead === 1 ? 'is' : 'are'} not pushed. The pull request only includes pushed commits.`,
      { modal: true },
      push,
      skip,
    );
    if (!answer) {
      return;
    }
    if (answer === push) {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Pushing ${local}` }, () =>
        repo.push(remote, local),
      );
    }
  }
  if (source === defaultBranch) {
    void vscode.window.showWarningMessage(`${source} is the default branch. Create a branch for your changes first.`);
    return;
  }

  // 2. One active pull request per source and target is all Azure DevOps allows; offer an existing one.
  const existing = await withProgress('Checking for an existing pull request', () =>
    conn.client.listPullRequests(conn.repo.id, { sourceRefName: `refs/heads/${source}`, status: 'active' }, 20),
  );

  // 3. Target branch.
  const targets = orderTargetBranches(await remoteBranches(conn), conn.repo.defaultBranch, source);
  if (targets.length === 0) {
    void vscode.window.showWarningMessage(`No branches to merge into were found on ${remote}. Fetch, then try again.`);
    return;
  }
  const openTargets = new Map(existing.map((pr) => [shortRef(pr.targetRefName), pr]));
  const targetPick = await vscode.window.showQuickPick(
    targets.map((t) => {
      const open = openTargets.get(t);
      return {
        label: `$(git-branch) ${t}`,
        description: [t === defaultBranch ? 'default branch' : '', open ? `#${open.pullRequestId} already open` : '']
          .filter(Boolean)
          .join(' · '),
        target: t,
      };
    }),
    { title: `Create pull request: merge ${source} into…`, placeHolder: 'Target branch', matchOnDescription: true },
  );
  if (!targetPick) {
    return;
  }
  const target = targetPick.target;
  const already = openTargets.get(target);
  if (already) {
    const open = 'Open It';
    const answer = await vscode.window.showInformationMessage(
      `Pull request #${already.pullRequestId} "${already.title}" already merges ${source} into ${target}.`,
      open,
    );
    if (answer === open) {
      await hooks.open(already.pullRequestId);
    }
    return;
  }

  // 4. Commits on the branch that are not in the target.
  const commits = await commitsSince(conn, target);
  if (commits && commits.length === 0) {
    const go = 'Create Anyway';
    const answer = await vscode.window.showWarningMessage(
      `${source} has no commits that are not already in ${remote}/${target}.`,
      { modal: true },
      go,
    );
    if (answer !== go) {
      return;
    }
  }
  const known = commits ?? [];

  // 5. Title.
  const title = await vscode.window.showInputBox({
    title: `Pull request title (${source} → ${target})`,
    value: suggestTitle(source, known),
    ignoreFocusOut: true,
    validateInput: (v) =>
      !v.trim() ? 'Enter a title' : v.length > MAX_TITLE ? `At most ${MAX_TITLE} characters` : undefined,
  });
  if (!title?.trim()) {
    return;
  }

  // 6. Description.
  const description = await pickDescription(known);
  if (description === undefined) {
    return;
  }

  // 7. Work items: the ones the branch and commits mention, plus mine.
  const workItemIds = await pickWorkItems(conn, source, known);
  if (!workItemIds) {
    return;
  }

  // 8. Reviewers from my teams. Required reviewers from policies are added by Azure DevOps.
  const reviewers = await pickReviewers(conn);
  if (!reviewers) {
    return;
  }

  // 9. Draft, auto-complete.
  const optionPick = await vscode.window.showQuickPick(
    [
      { label: '$(git-pull-request-draft) Create as draft', detail: 'Reviewers are not notified until you publish it.', key: 'draft', picked: false },
      { label: '$(clock) Set auto-complete', detail: 'Merge automatically once all required policies pass.', key: 'auto', picked: false },
      { label: `$(trash) Delete ${source} after merging`, detail: 'Applies with auto-complete.', key: 'delete', picked: true },
      { label: '$(pass) Complete linked work items after merging', detail: 'Applies with auto-complete.', key: 'transition', picked: false },
      { label: '$(preview) Open the pull request afterwards', key: 'open', picked: true },
    ],
    { title: 'Options', canPickMany: true, placeHolder: 'Press Enter to continue' },
  );
  if (!optionPick) {
    return;
  }
  const has = (k: string) => optionPick.some((o) => o.key === k);
  const isDraft = has('draft');
  let auto = has('auto');
  if (isDraft && auto) {
    auto = false;
    void vscode.window.showInformationMessage('Auto-complete is not set on drafts. Set it after you publish the pull request.');
  }

  // 10. Confirm.
  const lines = [
    `${source} → ${target}`,
    `Title: ${title.trim()}`,
    workItemIds.length ? `Work items: ${workItemIds.map((id) => `#${id}`).join(', ')}` : 'Work items: none',
    reviewers.length ? `Reviewers: ${reviewers.map((r) => r.displayName).join(', ')}` : 'Reviewers: added by branch policies only',
    isDraft ? 'Draft' : auto ? 'Auto-complete when policies pass' : '',
  ].filter(Boolean);
  const confirm = isDraft ? 'Create Draft' : 'Create';
  const answer = await vscode.window.showInformationMessage(
    'Create this pull request?',
    { modal: true, detail: lines.join('\n') },
    confirm,
  );
  if (answer !== confirm) {
    return;
  }

  const body = buildNewPullRequest({
    source,
    target,
    title,
    description,
    isDraft,
    reviewerIds: reviewers.map((r) => r.id),
    workItemIds,
  });
  const pr = await withProgress('Creating the pull request', () => conn.client.createPullRequest(conn.repo.id, body));
  log.info(`Created pull request ${pr.pullRequestId} (${source} -> ${target})`);

  let note = '';
  if (auto) {
    try {
      await conn.client.setAutoComplete(conn.repo.id, pr.pullRequestId, {
        mergeStrategy: 'noFastForward',
        deleteSourceBranch: has('delete'),
        transitionWorkItems: has('transition'),
        mergeCommitMessage: `Merged PR ${pr.pullRequestId}: ${pr.title}`,
      });
      note = ' Auto-complete is set.';
    } catch (e) {
      showError(`Pull request #${pr.pullRequestId} was created, but auto-complete could not be set`, e);
    }
  }

  hooks.refresh();
  if (has('open')) {
    await hooks.open(pr.pullRequestId);
  }
  const browser = 'Open in Browser';
  void vscode.window
    .showInformationMessage(`Created pull request #${pr.pullRequestId}: ${pr.title}.${note}`, browser)
    .then((choice) => {
      if (choice === browser) {
        const base = conn.repo.webUrl ?? conn.remote.webUrl;
        void vscode.env.openExternal(vscode.Uri.parse(`${base}/pullrequest/${pr.pullRequestId}`));
      }
    });
}

function withProgress<T>(title: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task);
}

/** Branch names on the connected remote, from git's local view of it (fetches first). */
async function remoteBranches(conn: AdoConnection): Promise<string[]> {
  const repo = conn.gitRepo;
  try {
    await withProgress(`Fetching ${conn.remoteName}`, () => repo.fetch(conn.remoteName));
  } catch (e) {
    log.warn(`Fetch before creating a pull request failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const refs = repo.getRefs
    ? await repo.getRefs({ pattern: `refs/remotes/${conn.remoteName}/` })
    : repo.state.refs;
  return remoteBranchNames(
    refs.filter((r) => r.type === RefType.RemoteHead),
    conn.remoteName,
  );
}

/** Commits in HEAD but not in the target, newest first; undefined if git could not tell. */
async function commitsSince(conn: AdoConnection, target: string): Promise<CommitInfo[] | undefined> {
  try {
    return await conn.gitRepo.log({ range: `${conn.remoteName}/${target}..HEAD`, maxEntries: 200 });
  } catch (e) {
    log.warn(`Could not list commits since ${target}: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

async function pickDescription(commits: readonly CommitInfo[]): Promise<string | undefined> {
  const fromCommits = suggestDescription(commits);
  type Item = vscode.QuickPickItem & { key: 'commits' | 'type' | 'none' };
  const items: Item[] = [];
  if (fromCommits) {
    const preview = fromCommits.split('\n');
    items.push({
      label: commits.length > 1 ? `$(list-unordered) List the ${commits.length} commits` : '$(git-commit) Use the commit message body',
      detail: preview.slice(0, 3).join('  ') + (preview.length > 3 ? '  …' : ''),
      key: 'commits',
    });
  }
  items.push(
    { label: '$(edit) Type a description…', detail: 'One line here; edit the full Markdown later in the overview or browser.', key: 'type' },
    { label: '$(circle-slash) No description', key: 'none' },
  );
  const pick = await vscode.window.showQuickPick(items, { title: 'Pull request description' });
  if (!pick) {
    return undefined;
  }
  if (pick.key === 'commits') {
    return fromCommits;
  }
  if (pick.key === 'none') {
    return '';
  }
  return vscode.window.showInputBox({
    title: 'Pull request description',
    value: commits.length === 1 ? subject(commits[0].message) : '',
    ignoreFocusOut: true,
  });
}

async function pickWorkItems(conn: AdoConnection, source: string, commits: readonly CommitInfo[]): Promise<number[] | undefined> {
  const detected = detectWorkItemIds(source, commits);
  let mine: number[] = [];
  try {
    const excluded = vscode.workspace.getConfiguration('adoWorkbench.workItems').get<string[]>('excludedStates') ?? [];
    mine = idsFromWiql(await conn.client.queryByWiql(assignedToMeWiql(excluded), 50));
  } catch (e) {
    log.warn(`Could not list work items assigned to you: ${e instanceof Error ? e.message : String(e)}`);
  }
  const ids = [...new Set([...detected, ...mine])];
  if (ids.length === 0) {
    return [];
  }
  let items: WorkItem[] = [];
  try {
    items = await withProgress('Loading work items', () => conn.client.getWorkItems(ids, DEFAULT_WORK_ITEM_FIELDS));
  } catch (e) {
    log.warn(`Could not load work items: ${e instanceof Error ? e.message : String(e)}`);
  }
  const found = new Set(items.map((w) => w.id));
  const missing = detected.filter((id) => !found.has(id));
  if (missing.length) {
    log.info(`Mentioned work items not found or not visible: ${missing.join(', ')}`);
  }
  const detectedSet = new Set(detected);
  const pick = await vscode.window.showQuickPick(
    items.map((w) => {
      const type = field(w, 'System.WorkItemType');
      return {
        label: `$(${workItemIcon(type)}) ${w.id} ${field(w, 'System.Title')}`,
        description: [type, field(w, 'System.State')].filter(Boolean).join(' · '),
        detail: detectedSet.has(w.id) ? 'Mentioned in the branch name or commits' : undefined,
        picked: detectedSet.has(w.id),
        id: w.id,
      };
    }),
    {
      title: 'Link work items',
      canPickMany: true,
      matchOnDescription: true,
      placeHolder: 'Ticked items are linked to the pull request. Press Enter to continue.',
    },
  );
  return pick?.map((p) => p.id);
}

async function pickReviewers(conn: AdoConnection): Promise<IdentityRef[] | undefined> {
  let people: IdentityRef[] = [];
  try {
    people = await withProgress('Loading your teams', async () => {
      const teams = (await conn.client.listTeams(true)).slice(0, 10);
      const members = await Promise.all(teams.map((t) => conn.client.getTeamMembers(t.id).catch(() => [])));
      const byId = new Map<string, IdentityRef>();
      for (const m of members.flat()) {
        if (m.identity?.id && m.identity.id !== conn.user.id && !m.identity.isContainer) {
          byId.set(m.identity.id, m.identity);
        }
      }
      return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
    });
  } catch (e) {
    // Usually a token without the Project and Team (read) scope. Reviewers stay optional.
    log.warn(`Could not list team members for reviewers: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (people.length === 0) {
    return [];
  }
  const pick = await vscode.window.showQuickPick(
    people.map((p) => ({ label: p.displayName, description: p.uniqueName, person: p })),
    {
      title: 'Add reviewers (optional)',
      canPickMany: true,
      matchOnDescription: true,
      placeHolder: 'People from your teams. Required reviewers from branch policies are added automatically.',
    },
  );
  return pick?.map((p) => p.person);
}

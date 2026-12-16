import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { CompletionOptions, GitPullRequest, MergeStrategy, PullRequestUpdate, Vote } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { log } from '../util/log';
import { completionBlockers } from './policyModel';
import { shortRef, VOTES } from './prModel';
import { PrService } from './prSession';

/** Vote, checkout and complete: the write actions on a pull request. */
export class PrActions {
  constructor(
    private readonly connections: ConnectionManager,
    private readonly prs: PrService,
  ) {}

  webUrl(prId: number): string | undefined {
    const conn = this.connections.connection;
    if (!conn) {
      return undefined;
    }
    return `${conn.repo.webUrl ?? conn.remote.webUrl}/pullrequest/${prId}`;
  }

  async openInBrowser(prId: number): Promise<void> {
    const url = this.webUrl(prId);
    if (url) {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }
  }

  async vote(prId: number, vote?: Vote): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    if (vote === undefined) {
      const pick = await vscode.window.showQuickPick(
        VOTES.map((v) => ({ label: `$(${v.icon}) ${v.label}`, vote: v.vote })),
        { title: `Vote on pull request #${prId}` },
      );
      if (!pick) {
        return;
      }
      vote = pick.vote;
    }
    try {
      await conn.client.vote(conn.repo.id, prId, vote);
      const label = VOTES.find((v) => v.vote === vote)?.label ?? 'Vote';
      vscode.window.setStatusBarMessage(`$(check) ${label}: pull request #${prId}`, 4000);
      await this.prs.refreshPullRequest(prId);
    } catch (e) {
      showError('Could not record your vote', e);
    }
  }

  /** Asks first: Azure DevOps removes all votes when a pull request becomes a draft. */
  async markAsDraft(prId: number): Promise<void> {
    if (await confirm(`Mark pull request #${prId} as a draft?`, 'Mark as Draft', 'Existing votes are removed, and it cannot be completed until it is published again.')) {
      await this.update(prId, { isDraft: true }, 'Marked as draft');
    }
  }

  publish(prId: number): Promise<void> {
    return this.update(prId, { isDraft: false }, 'Published');
  }

  async abandon(prId: number): Promise<void> {
    if (await confirm(`Abandon pull request #${prId}?`, 'Abandon', 'It is closed without merging. You can reactivate it later.')) {
      await this.update(prId, { status: 'abandoned' }, 'Abandoned');
    }
  }

  reactivate(prId: number): Promise<void> {
    return this.update(prId, { status: 'active' }, 'Reactivated');
  }

  private async update(prId: number, update: PullRequestUpdate, done: string): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      await conn.client.updatePullRequest(conn.repo.id, prId, update);
      vscode.window.setStatusBarMessage(`$(check) ${done}: pull request #${prId}`, 4000);
      await this.prs.refreshPullRequest(prId);
      void vscode.commands.executeCommand('adoWorkbench.pr.refresh');
    } catch (e) {
      showError(`Could not update pull request #${prId}`, e);
    }
  }

  /** Fetches the PR's source branch and checks it out, creating a tracking branch if needed. */
  async checkout(prId: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const pr = this.prs.get(prId)?.pr ?? (await conn.client.getPullRequest(conn.repo.id, prId));
      if (pr.forkSource) {
        void vscode.window.showWarningMessage(
          `Pull request #${prId} comes from a fork (${pr.forkSource.repository?.name ?? 'another repository'}). Checking out fork branches is not supported yet.`,
        );
        return;
      }
      const branch = shortRef(pr.sourceRefName);
      const remote = conn.remoteName;
      const repo = conn.gitRepo;
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Checking out ${branch}` },
        async () => {
          await repo.fetch(remote, branch);
          let exists = true;
          try {
            await repo.getBranch(branch);
          } catch {
            exists = false;
          }
          if (exists) {
            await repo.checkout(branch);
            const head = repo.state.HEAD;
            if (head?.upstream && (head.behind ?? 0) > 0 && (head.ahead ?? 0) === 0) {
              await repo.pull(); // fast-forward only: we checked there is nothing local to merge
            } else if ((head?.behind ?? 0) > 0) {
              void vscode.window.showWarningMessage(
                `Local branch ${branch} has diverged from ${remote}/${branch}. Pull or rebase it yourself.`,
              );
            }
          } else {
            await repo.createBranch(branch, true, `${remote}/${branch}`);
            await repo.setBranchUpstream(branch, `${remote}/${branch}`);
          }
        },
      );
      vscode.window.setStatusBarMessage(`$(git-branch) Checked out ${branch}`, 4000);
    } catch (e) {
      showError(`Could not check out pull request #${prId}`, e);
    }
  }

  /** Asks how to complete and either completes now or sets auto-complete. */
  async complete(prId: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    let pr: GitPullRequest;
    let blockers: string[];
    try {
      const session = await this.prs.refreshPullRequest(prId);
      pr = session.pr;
      blockers = completionBlockers(pr, session.checks, { includePolicies: true });
    } catch (e) {
      showError(`Could not load pull request #${prId}`, e);
      return;
    }
    if (pr.status !== 'active') {
      void vscode.window.showInformationMessage(`Pull request #${prId} is ${pr.status}.`);
      return;
    }
    if (pr.isDraft) {
      void vscode.window.showWarningMessage(`Pull request #${prId} is a draft. Publish it before completing.`);
      return;
    }
    if (pr.mergeStatus === 'conflicts') {
      void vscode.window.showWarningMessage(`Pull request #${prId} has merge conflicts. Resolve them before completing.`);
      return;
    }

    // Blocked now: lead with auto-complete and say why "now" would fail.
    const now = {
      label: '$(git-merge) Complete now',
      detail: blockers.length
        ? `Blocked: ${blockers[0]}${blockers.length > 1 ? ` (and ${blockers.length - 1} more)` : ''}`
        : 'All required checks have passed. Merge immediately.',
      auto: false,
    };
    const later = { label: '$(clock) Set auto-complete', detail: 'Merge automatically once all required policies pass.', auto: true };
    const mode = await vscode.window.showQuickPick(blockers.length ? [later, now] : [now, later], {
      title: `Complete pull request #${prId}: ${pr.title}`,
      placeHolder: blockers.length ? `${blockers.length} thing${blockers.length === 1 ? '' : 's'} block${blockers.length === 1 ? 's' : ''} completion right now` : 'Ready to complete',
    });
    if (!mode) {
      return;
    }

    const strategies: Array<{ label: string; detail: string; strategy: MergeStrategy }> = [
      { label: 'Merge (no fast-forward)', detail: 'Keep all commits and add a merge commit.', strategy: 'noFastForward' },
      { label: 'Squash commit', detail: 'Combine all commits into one on the target branch.', strategy: 'squash' },
      { label: 'Rebase and fast-forward', detail: 'Rebase the source commits onto the target.', strategy: 'rebase' },
      { label: 'Semi-linear merge', detail: 'Rebase, then add a merge commit.', strategy: 'rebaseMerge' },
    ];
    const preferred = pr.completionOptions?.mergeStrategy;
    strategies.sort((a, b) => (a.strategy === preferred ? -1 : b.strategy === preferred ? 1 : 0));
    const strategy = await vscode.window.showQuickPick(strategies, { title: 'Merge type' });
    if (!strategy) {
      return;
    }

    const optionItems = [
      { label: `Delete ${shortRef(pr.sourceRefName)} after merging`, key: 'delete', picked: pr.completionOptions?.deleteSourceBranch ?? true },
      { label: 'Complete associated work items after merging', key: 'transition', picked: pr.completionOptions?.transitionWorkItems ?? false },
    ];
    const options = await vscode.window.showQuickPick(optionItems, {
      title: 'Post-completion options',
      canPickMany: true,
      placeHolder: 'Press Enter to continue',
    });
    if (!options) {
      return;
    }

    const message = await vscode.window.showInputBox({
      title: 'Merge commit message',
      value: `Merged PR ${prId}: ${pr.title}`,
      ignoreFocusOut: true,
    });
    if (message === undefined) {
      return;
    }

    const completionOptions: CompletionOptions = {
      mergeStrategy: strategy.strategy,
      deleteSourceBranch: options.some((o) => o.key === 'delete'),
      transitionWorkItems: options.some((o) => o.key === 'transition'),
      mergeCommitMessage: message,
    };

    const confirm = mode.auto ? 'Set Auto-complete' : 'Complete';
    const answer = await vscode.window.showWarningMessage(
      mode.auto
        ? `Set auto-complete on #${prId} into ${shortRef(pr.targetRefName)}?`
        : `Complete #${prId} and merge ${shortRef(pr.sourceRefName)} into ${shortRef(pr.targetRefName)}?`,
      { modal: true },
      confirm,
    );
    if (answer !== confirm) {
      return;
    }

    try {
      if (mode.auto) {
        await conn.client.setAutoComplete(conn.repo.id, prId, completionOptions);
        void vscode.window.showInformationMessage(`Auto-complete set on pull request #${prId}.`);
      } else {
        const commit = pr.lastMergeSourceCommit?.commitId;
        if (!commit) {
          throw new Error('The pull request has no source commit to merge.');
        }
        const result = await conn.client.completePullRequest(conn.repo.id, prId, commit, completionOptions);
        log.info(`Completed PR ${prId}: status ${result.status}`);
        void vscode.window.showInformationMessage(
          result.status === 'completed'
            ? `Pull request #${prId} completed.`
            : `Completion of pull request #${prId} was queued; Azure DevOps is merging it.`,
        );
      }
      await this.prs.refreshPullRequest(prId);
      void vscode.commands.executeCommand('adoWorkbench.pr.refresh');
    } catch (e) {
      if (isAdoError(e) && (e.kind === 'conflict' || e.kind === 'validation')) {
        showError(`Could not complete pull request #${prId} (policies or new commits may block it)`, e);
      } else {
        showError(`Could not complete pull request #${prId}`, e);
      }
    }
  }
}

async function confirm(question: string, action: string, detail: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(question, { modal: true, detail }, action)) === action;
}

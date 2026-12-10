import * as vscode from 'vscode';
import { WorkItem } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import {
  branchArtifactUrl,
  branchNameFromTemplate,
  commitArtifactUrl,
  field,
  hasArtifactLink,
  isValidBranchName,
  LINK_NAMES,
  PRIORITY,
  pullRequestArtifactUrl,
  REMAINING_WORK,
  textToCommentHtml,
} from './workItemModel';

/** Write actions on work items. Each one reports success and fires onDidChange. */
export class WorkItemActions implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<number>();
  /** Fires with the id of a work item that was changed. */
  readonly onDidChange = this.emitter.event;

  constructor(private readonly connections: ConnectionManager) {}

  dispose(): void {
    this.emitter.dispose();
  }

  /** Tells views and open item panels that a work item changed. */
  notifyChanged(id: number): void {
    this.emitter.fire(id);
  }

  webUrl(id: number): string | undefined {
    const conn = this.connections.connection;
    return conn ? `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}/_workitems/edit/${id}` : undefined;
  }

  async openInBrowser(id: number): Promise<void> {
    const url = this.webUrl(id);
    if (url) {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }
  }

  async changeState(id: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const type = field(item, 'System.WorkItemType');
      const current = field(item, 'System.State');
      const states = await conn.client.getWorkItemTypeStates(type);
      const pick = await vscode.window.showQuickPick(
        states.map((s) => ({
          label: s.name,
          description: [s.category, s.name === current ? '(current)' : ''].filter(Boolean).join(' '),
          state: s.name,
        })),
        { title: `Change state of ${type} ${id}`, placeHolder: `Currently ${current}` },
      );
      if (!pick || pick.state === current) {
        return;
      }
      await conn.client.updateWorkItem(id, [
        { op: 'test', path: '/rev', value: item.rev },
        { op: 'add', path: '/fields/System.State', value: pick.state },
      ]);
      vscode.window.setStatusBarMessage(`$(check) ${type} ${id} is now ${pick.state}`, 4000);
      this.emitter.fire(id);
    } catch (e) {
      showError(`Could not change the state of work item ${id}`, e);
    }
  }

  /** Assigns the work item to the signed-in user. */
  async assignToMe(id: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const current = item.fields?.['System.AssignedTo'] as { id?: string } | undefined;
      if (current?.id === conn.user.id) {
        void vscode.window.showInformationMessage(`Work item ${id} is already assigned to you.`);
        return;
      }
      // Identity fields take the account name (usually the sign-in email).
      const me = conn.user.uniqueName ?? conn.user.displayName;
      await conn.client.updateWorkItem(id, [
        { op: 'test', path: '/rev', value: item.rev },
        { op: 'add', path: '/fields/System.AssignedTo', value: me },
      ]);
      vscode.window.setStatusBarMessage(`$(account) Assigned ${id} to you`, 4000);
      this.emitter.fire(id);
    } catch (e) {
      showError(`Could not assign work item ${id} to you`, e);
    }
  }

  /** Sets Remaining Work (hours), the field sprint burndown uses. */
  async setRemainingWork(id: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const current = item.fields?.[REMAINING_WORK];
      const value = await vscode.window.showInputBox({
        title: `Remaining work for ${field(item, 'System.WorkItemType')} ${id}`,
        prompt: 'Hours left. 0 when finished.',
        value: current === undefined || current === null ? '' : String(current),
        validateInput: (v) => {
          const n = Number(v.trim());
          return v.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 10_000 ? undefined : 'Enter a number of hours, 0 or more';
        },
      });
      if (value === undefined) {
        return;
      }
      const hours = Number(value.trim());
      if (hours === current) {
        return;
      }
      await conn.client.updateWorkItem(id, [
        { op: 'test', path: '/rev', value: item.rev },
        { op: 'add', path: `/fields/${REMAINING_WORK}`, value: hours },
      ]);
      vscode.window.setStatusBarMessage(`$(clock) ${id}: ${hours}h remaining`, 4000);
      this.emitter.fire(id);
    } catch (e) {
      showError(`Could not set remaining work on ${id}`, e);
    }
  }

  async setPriority(id: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const current = Number(item.fields?.[PRIORITY]);
      const labels = ['1 (highest)', '2', '3', '4 (lowest)'];
      const pick = await vscode.window.showQuickPick(
        labels.map((label, i) => ({ label, description: i + 1 === current ? '(current)' : undefined, value: i + 1 })),
        { title: `Priority of ${field(item, 'System.WorkItemType')} ${id}` },
      );
      if (!pick || pick.value === current) {
        return;
      }
      await conn.client.updateWorkItem(id, [
        { op: 'test', path: '/rev', value: item.rev },
        { op: 'add', path: `/fields/${PRIORITY}`, value: pick.value },
      ]);
      vscode.window.setStatusBarMessage(`$(check) ${id}: priority ${pick.value}`, 4000);
      this.emitter.fire(id);
    } catch (e) {
      showError(`Could not set the priority of ${id}`, e);
    }
  }

  /** Prompts for a comment (when no text is given) and adds it. */
  async addComment(id: number, text?: string): Promise<boolean> {
    const conn = this.connections.connection;
    if (!conn) {
      return false;
    }
    const body =
      text ??
      (await vscode.window.showInputBox({
        title: `Comment on work item ${id}`,
        prompt: 'Plain text. Use the work item panel for multi-line comments.',
        ignoreFocusOut: true,
      }));
    if (!body?.trim()) {
      return false;
    }
    try {
      await conn.client.addWorkItemComment(id, textToCommentHtml(body.trim()));
      vscode.window.setStatusBarMessage(`$(comment) Comment added to ${id}`, 4000);
      this.emitter.fire(id);
      return true;
    } catch (e) {
      showError(`Could not comment on work item ${id}`, e);
      return false;
    }
  }

  /** Creates (and checks out) a branch named from the work item, then offers to push and link it. */
  async createBranch(id: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const template = vscode.workspace.getConfiguration('adoWorkbench.workItems').get<string>('branchNameTemplate') ?? '';
      const suggested = branchNameFromTemplate(template, {
        id,
        title: field(item, 'System.Title'),
        type: field(item, 'System.WorkItemType'),
      });
      const name = await vscode.window.showInputBox({
        title: `Create branch for ${field(item, 'System.WorkItemType')} ${id}`,
        value: suggested,
        valueSelection: [suggested.lastIndexOf('/') + 1, suggested.length],
        validateInput: (v) => (isValidBranchName(v.trim()) ? undefined : 'Not a valid git branch name'),
        ignoreFocusOut: true,
      });
      if (!name) {
        return;
      }
      const branch = name.trim();
      const repo = conn.gitRepo;
      const defaultBranch = (conn.repo.defaultBranch ?? 'refs/heads/main').replace(/^refs\/heads\//, '');
      const head = repo.state.HEAD?.name;
      const bases = [
        { label: `$(cloud) ${conn.remoteName}/${defaultBranch}`, description: 'Latest default branch (fetches first)', ref: `${conn.remoteName}/${defaultBranch}`, fetch: true },
        ...(head ? [{ label: `$(git-branch) ${head}`, description: 'Current branch', ref: head, fetch: false }] : []),
      ];
      const base = await vscode.window.showQuickPick(bases, { title: `Create ${branch} from` });
      if (!base) {
        return;
      }
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Creating ${branch}` }, async () => {
        if (base.fetch) {
          await repo.fetch(conn.remoteName, defaultBranch);
        }
        await repo.createBranch(branch, true, base.ref);
      });

      const push = 'Push and Link';
      const answer = await vscode.window.showInformationMessage(
        `Created and checked out ${branch}. Push it to ${conn.remoteName} and link it to work item ${id}?`,
        push,
        'Not Now',
      );
      if (answer === push) {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Pushing ${branch}` }, () =>
          repo.push(conn.remoteName, branch, true),
        );
        await this.link(item, branchArtifactUrl(conn.repo.project.id, conn.repo.id, branch), LINK_NAMES.branch, `branch ${branch}`);
      }
    } catch (e) {
      showError(`Could not create a branch for work item ${id}`, e);
    }
  }

  /** Links one of the recent commits of the current branch. */
  async linkCommit(id: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      const commits = await conn.gitRepo.log({ maxEntries: 30 });
      const pick = await vscode.window.showQuickPick(
        commits.map((c) => ({
          label: c.message.split('\n')[0],
          description: `${c.hash.slice(0, 8)} · ${c.authorName ?? ''}`,
          detail: c.authorDate ? c.authorDate.toLocaleString() : undefined,
          hash: c.hash,
        })),
        { title: `Link a commit to work item ${id}`, matchOnDescription: true },
      );
      if (!pick) {
        return;
      }
      const item = await conn.client.getWorkItem(id);
      const linked = await this.link(
        item,
        commitArtifactUrl(conn.repo.project.id, conn.repo.id, pick.hash),
        LINK_NAMES.commit,
        `commit ${pick.hash.slice(0, 8)}`,
      );
      if (linked && (conn.gitRepo.state.HEAD?.ahead ?? 0) > 0) {
        void vscode.window.showInformationMessage(
          'The link appears in Azure DevOps once the commit is pushed.',
        );
      }
    } catch (e) {
      showError(`Could not link a commit to work item ${id}`, e);
    }
  }

  /** Links an active pull request of this repository. */
  async linkPullRequest(id: number, prId?: number): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    try {
      let chosen = prId;
      if (chosen === undefined) {
        const prs = await conn.client.listPullRequests(conn.repo.id, {});
        const me = conn.user.id;
        prs.sort((a, b) => Number(b.createdBy.id === me) - Number(a.createdBy.id === me));
        const pick = await vscode.window.showQuickPick(
          prs.map((pr) => ({
            label: `#${pr.pullRequestId} ${pr.title}`,
            description: pr.createdBy.displayName,
            id: pr.pullRequestId,
          })),
          { title: `Link a pull request to work item ${id}`, matchOnDescription: true },
        );
        chosen = pick?.id;
      }
      if (chosen === undefined) {
        return;
      }
      const item = await conn.client.getWorkItem(id);
      await this.link(item, pullRequestArtifactUrl(conn.repo.project.id, conn.repo.id, chosen), LINK_NAMES.pullRequest, `pull request #${chosen}`);
    } catch (e) {
      showError(`Could not link a pull request to work item ${id}`, e);
    }
  }

  private async link(item: WorkItem, url: string, name: string, what: string): Promise<boolean> {
    const conn = this.connections.connection;
    if (!conn) {
      return false;
    }
    if (hasArtifactLink(item, url)) {
      void vscode.window.showInformationMessage(`Work item ${item.id} is already linked to ${what}.`);
      return false;
    }
    await conn.client.addArtifactLink(item.id, url, name);
    vscode.window.setStatusBarMessage(`$(link) Linked ${what} to work item ${item.id}`, 4000);
    this.emitter.fire(item.id);
    return true;
  }
}

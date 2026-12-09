import * as path from 'path';
import * as vscode from 'vscode';
import { GitPullRequest, GitPullRequestChange } from '../api/types';
import { ConnectionManager } from '../connection';
import { colorId, hoverDot, PR_TONE, prTone, voteKey } from '../util/adoTheme';
import { showError } from '../util/errors';
import { CHECK_STATE, completionBlockers } from './policyModel';
import { changeKind, ChangeKind, shortRef, voteLabel } from './prModel';
import { PrService } from './prSession';

type Category = 'createdByMe' | 'reviewing' | 'allActive';

const CATEGORY_LABEL: Record<Category, string> = {
  createdByMe: 'Created by me',
  reviewing: 'Waiting for my review',
  allActive: 'All active',
};

const CATEGORY_ICON: Record<Category, string> = {
  createdByMe: 'adoWorkbench-person',
  reviewing: 'adoWorkbench-review',
  allActive: 'adoWorkbench-pull-request',
};

/**
 * Changed files use their own URI scheme so they can carry a Source
 * Control–style decoration (A/M/D/R badge and color) without decorating real
 * files of the same path in the Explorer.
 */
export const PR_CHANGE_SCHEME = 'ado-pr-change';

const CHANGE_DECORATION: Record<ChangeKind, { badge: string; color: string; tooltip: string }> = {
  add: { badge: 'A', color: 'gitDecoration.addedResourceForeground', tooltip: 'Added' },
  edit: { badge: 'M', color: 'gitDecoration.modifiedResourceForeground', tooltip: 'Modified' },
  delete: { badge: 'D', color: 'gitDecoration.deletedResourceForeground', tooltip: 'Deleted' },
  rename: { badge: 'R', color: 'gitDecoration.renamedResourceForeground', tooltip: 'Renamed' },
};

export class PrChangeDecorations implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== PR_CHANGE_SCHEME) {
      return undefined;
    }
    const d = CHANGE_DECORATION[uri.query as ChangeKind];
    return d ? new vscode.FileDecoration(d.badge, d.tooltip, new vscode.ThemeColor(d.color)) : undefined;
  }
}

export type PrTreeNode =
  | { kind: 'category'; category: Category }
  | { kind: 'pr'; pr: GitPullRequest; category: Category }
  | { kind: 'file'; prId: number; change: GitPullRequestChange; category: Category }
  | { kind: 'message'; text: string; icon?: string };

export class PrTreeProvider implements vscode.TreeDataProvider<PrTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<PrTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly cache = new Map<Category, Promise<GitPullRequest[]>>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connections: ConnectionManager,
    private readonly prs: PrService,
  ) {
    this.disposables.push(
      this.emitter,
      connections.onDidChange(() => this.refresh()),
      prs.onDidUpdate(() => this.emitter.fire(undefined)),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  refresh(): void {
    this.cache.clear();
    this.emitter.fire(undefined);
  }

  getTreeItem(node: PrTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'category': {
        const item = new vscode.TreeItem(
          CATEGORY_LABEL[node.category],
          node.category === 'allActive' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded,
        );
        item.id = `cat:${node.category}`;
        item.iconPath = new vscode.ThemeIcon(CATEGORY_ICON[node.category], new vscode.ThemeColor(colorId('repos')));
        item.contextValue = 'prCategory';
        return item;
      }
      case 'pr':
        return this.prItem(node.pr, node.category);
      case 'file':
        return this.fileItem(node.prId, node.change, node.category);
      case 'message': {
        const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        return item;
      }
    }
  }

  private prItem(pr: GitPullRequest, category: Category): vscode.TreeItem {
    const item = new vscode.TreeItem(`#${pr.pullRequestId} ${pr.title}`, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `pr:${category}:${pr.pullRequestId}`;
    const me = this.connections.connection?.user.id;
    const myVote = pr.reviewers.find((r) => r.id === me)?.vote ?? 0;
    const approvals = pr.reviewers.filter((r) => r.vote >= 5).length;
    const parts = [pr.createdBy.displayName, `${shortRef(pr.sourceRefName)} → ${shortRef(pr.targetRefName)}`];
    if (approvals) {
      parts.push(`✓${approvals}`);
    }
    // Policy results are known once the PR has been opened or expanded.
    const session = this.prs.get(pr.pullRequestId);
    const blockers = session?.checks && pr.status === 'active' ? completionBlockers(session.pr, session.checks) : undefined;
    if (blockers) {
      parts.push(blockers.length ? `${blockers.length} blocking` : 'ready to complete');
    }
    item.description = parts.join(' · ');
    // Colored by where the review stands, so problems stand out in the list.
    const tone = PR_TONE[prTone(pr)];
    item.iconPath = new vscode.ThemeIcon(pr.isDraft ? 'git-pull-request-draft' : 'adoWorkbench-pull-request', new vscode.ThemeColor(colorId(tone.key)));
    const md = new vscode.MarkdownString(undefined, true);
    md.supportHtml = true;
    md.appendMarkdown(`${hoverDot(tone.key)} **#${pr.pullRequestId}** `).appendText(pr.title);
    md.appendMarkdown(`\n\n${hoverDot(tone.key)} `).appendText(tone.label);
    md.appendMarkdown('\n\n').appendText(`${pr.createdBy.displayName} wants to merge ${shortRef(pr.sourceRefName)} into ${shortRef(pr.targetRefName)}`);
    if (pr.isDraft) {
      md.appendMarkdown('\n\n$(git-pull-request-draft) Draft');
    }
    if (pr.mergeStatus === 'conflicts') {
      md.appendMarkdown('\n\n$(warning) Merge conflicts');
    }
    if (pr.reviewers.length) {
      md.appendMarkdown('\n\n**Reviewers**\n');
      for (const r of pr.reviewers) {
        md.appendMarkdown(`\n\n${hoverDot(voteKey(r.vote))} `).appendText(`${r.displayName}: ${voteLabel(r.vote)}${r.isRequired ? ' (required)' : ''}`);
      }
    }
    if (session?.checks?.length) {
      md.appendMarkdown('\n\n**Checks**\n');
      for (const c of session.checks) {
        md.appendMarkdown(`\n\n${hoverDot(CHECK_STATE[c.state].key)} `).appendText(`${c.name}: ${c.detail}${c.required ? '' : ' (optional)'}`);
      }
    }
    if (blockers?.length) {
      md.appendMarkdown('\n\n**Why it cannot complete yet**\n');
      for (const b of blockers) {
        md.appendMarkdown('\n\n- ').appendText(b);
      }
    }
    if (category === 'reviewing' && myVote === 0) {
      md.appendMarkdown('\n\n_You have not voted yet._');
    }
    item.tooltip = md;
    item.contextValue = pr.createdBy.id === me ? 'pullRequest:mine' : 'pullRequest';
    item.command = { command: 'adoWorkbench.pr.open', title: 'Open Pull Request', arguments: [pr.pullRequestId] };
    return item;
  }

  private fileItem(prId: number, change: GitPullRequestChange, category: Category): vscode.TreeItem {
    const filePath = change.item.path;
    const item = new vscode.TreeItem(vscode.Uri.file(filePath), vscode.TreeItemCollapsibleState.None);
    // The same PR can appear under several categories; ids must be unique per tree.
    item.id = `file:${category}:${prId}:${filePath}`;
    item.label = path.posix.basename(filePath);
    const kind = changeKind(change);
    const dir = path.posix.dirname(filePath).replace(/^\//, '');
    item.description = dir;
    item.tooltip = change.originalPath && kind === 'rename' ? `${change.originalPath} → ${filePath}` : filePath;
    // Gives the file-type icon from the icon theme plus the change decoration.
    item.resourceUri = vscode.Uri.from({ scheme: PR_CHANGE_SCHEME, path: filePath.startsWith('/') ? filePath : `/${filePath}`, query: kind });
    item.contextValue = 'prFile';
    item.command = { command: 'adoWorkbench.pr.openDiff', title: 'Open Diff', arguments: [prId, filePath] };
    return item;
  }

  async getChildren(node?: PrTreeNode): Promise<PrTreeNode[]> {
    const conn = this.connections.connection;
    if (!conn) {
      return [];
    }
    if (!node) {
      return (['createdByMe', 'reviewing', 'allActive'] as Category[]).map((category) => ({ kind: 'category', category }));
    }
    try {
      if (node.kind === 'category') {
        const list = await this.list(node.category);
        if (list.length === 0) {
          return [{ kind: 'message', text: 'No pull requests', icon: 'info' }];
        }
        return list.map((pr) => ({ kind: 'pr', pr, category: node.category }));
      }
      if (node.kind === 'pr') {
        const session = await this.prs.load(node.pr.pullRequestId);
        if (session.changes.length === 0) {
          return [{ kind: 'message', text: 'No file changes' }];
        }
        return session.changes.map((change) => ({ kind: 'file', prId: node.pr.pullRequestId, change, category: node.category }));
      }
    } catch (e) {
      showError('Could not load pull requests', e);
      return [{ kind: 'message', text: 'Failed to load. See output for details.', icon: 'error' }];
    }
    return [];
  }

  private list(category: Category): Promise<GitPullRequest[]> {
    let p = this.cache.get(category);
    if (!p) {
      const conn = this.connections.connection!;
      const me = conn.user.id;
      const search =
        category === 'createdByMe' ? { creatorId: me } : category === 'reviewing' ? { reviewerId: me } : {};
      p = conn.client.listPullRequests(conn.repo.id, search).then((list) =>
        list.sort((a, b) => b.creationDate.localeCompare(a.creationDate)),
      );
      p.catch(() => this.cache.delete(category));
      this.cache.set(category, p);
    }
    return p;
  }
}

import * as vscode from 'vscode';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { createPullRequest } from './createPr';
import { PrActions } from './prActions';
import { PrCommentController } from './prComments';
import { PrContentProvider } from './prContentProvider';
import { PrOverviewManager } from './prOverview';
import { PrService } from './prSession';
import { PrChangeDecorations, PrTreeNode, PrTreeProvider } from './prTree';
import { PR_SCHEME } from './prUri';

/** Accepts a PR id (from code or the webview) or a tree node (from menus). */
function prIdFrom(arg: unknown): number | undefined {
  if (typeof arg === 'number') {
    return arg;
  }
  const node = arg as PrTreeNode | undefined;
  if (node?.kind === 'pr') {
    return node.pr.pullRequestId;
  }
  if (node?.kind === 'file') {
    return node.prId;
  }
  return undefined;
}

async function pickPrId(connections: ConnectionManager, arg: unknown): Promise<number | undefined> {
  const id = prIdFrom(arg);
  if (id !== undefined) {
    return id;
  }
  const conn = connections.connection;
  if (!conn) {
    void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
    return undefined;
  }
  try {
    const prs = await conn.client.listPullRequests(conn.repo.id, {});
    const pick = await vscode.window.showQuickPick(
      prs.map((pr) => ({ label: `#${pr.pullRequestId} ${pr.title}`, description: pr.createdBy.displayName, id: pr.pullRequestId })),
      { title: 'Select a pull request', matchOnDescription: true },
    );
    return pick?.id;
  } catch (e) {
    showError('Could not list pull requests', e);
    return undefined;
  }
}

export function registerPullRequests(
  context: vscode.ExtensionContext,
  connections: ConnectionManager,
): { prs: PrService; view: vscode.TreeView<PrTreeNode> } {
  const prs = new PrService(connections);
  const actions = new PrActions(connections, prs);
  const tree = new PrTreeProvider(connections, prs);
  const content = new PrContentProvider(connections);
  const overview = new PrOverviewManager(connections, prs, actions, content);
  const comments = new PrCommentController(connections, prs);
  const view = vscode.window.createTreeView('adoWorkbench.pullRequests', { treeDataProvider: tree, showCollapseAll: true });

  context.subscriptions.push(
    vscode.window.registerFileDecorationProvider(new PrChangeDecorations()),
    prs,
    tree,
    overview,
    comments,
    view,
    vscode.workspace.registerTextDocumentContentProvider(PR_SCHEME, content),

    vscode.commands.registerCommand('adoWorkbench.pr.refresh', () => tree.refresh()),
    vscode.commands.registerCommand('adoWorkbench.pr.create', () =>
      createPullRequest(connections, { open: (id) => overview.open(id), refresh: () => tree.refresh() }),
    ),
    vscode.commands.registerCommand('adoWorkbench.pr.open', async (arg?: unknown) => {
      const id = await pickPrId(connections, arg);
      if (id !== undefined) {
        await overview.open(id);
      }
    }),
    vscode.commands.registerCommand('adoWorkbench.pr.openDiff', async (prId: number, path: string) => {
      try {
        await prs.openDiff(prId, path);
      } catch (e) {
        showError('Could not open the diff', e);
      }
    }),
    vscode.commands.registerCommand('adoWorkbench.pr.vote', async (arg?: unknown) => {
      const id = await pickPrId(connections, arg);
      if (id !== undefined) {
        await actions.vote(id);
        tree.refresh();
      }
    }),
    vscode.commands.registerCommand('adoWorkbench.pr.checkout', async (arg?: unknown) => {
      const id = await pickPrId(connections, arg);
      if (id !== undefined) {
        await actions.checkout(id);
      }
    }),
    vscode.commands.registerCommand('adoWorkbench.pr.complete', async (arg?: unknown) => {
      const id = await pickPrId(connections, arg);
      if (id !== undefined) {
        await actions.complete(id);
      }
    }),
    vscode.commands.registerCommand('adoWorkbench.pr.openInBrowser', async (arg?: unknown) => {
      const id = await pickPrId(connections, arg);
      if (id !== undefined) {
        await actions.openInBrowser(id);
      }
    }),
  );
  return { prs, view };
}

import * as vscode from 'vscode';
import { ConnectionManager } from '../connection';
import { WorkItemActions } from './workItemActions';
import { WorkItemEditor } from './workItemEditor';
import { WorkItemPanelManager } from './workItemPanel';
import { searchWorkItems } from './workItemSearch';
import { WorkItemsTreeProvider, WorkItemTreeNode } from './workItemsTree';

/** Accepts a work item id (from code or a webview) or a tree node (from menus); otherwise asks. */
async function idFrom(arg: unknown): Promise<number | undefined> {
  if (typeof arg === 'number') {
    return arg;
  }
  const node = arg as WorkItemTreeNode | undefined;
  if (node?.kind === 'item') {
    return node.item.id; // also sprint view items, which share this shape
  }
  const text = await vscode.window.showInputBox({
    title: 'Work item ID',
    validateInput: (v) => (/^\d+$/.test(v.trim()) ? undefined : 'Enter a numeric work item ID'),
  });
  return text ? Number(text.trim()) : undefined;
}

export function registerWorkItems(
  context: vscode.ExtensionContext,
  connections: ConnectionManager,
): { actions: WorkItemActions; editor: WorkItemEditor } {
  const actions = new WorkItemActions(connections);
  const tree = new WorkItemsTreeProvider(connections);
  const panels = new WorkItemPanelManager(connections, actions);
  const editor = new WorkItemEditor(connections, actions, (id) => panels.open(id));
  panels.editor = editor;
  const view = vscode.window.createTreeView('adoWorkbench.workItems', { treeDataProvider: tree, showCollapseAll: true });

  const withId = (fn: (id: number) => Promise<unknown>) => async (arg?: unknown) => {
    if (!connections.connection) {
      void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
      return;
    }
    const id = await idFrom(arg);
    if (id !== undefined) {
      await fn(id);
    }
  };

  context.subscriptions.push(
    actions,
    tree,
    panels,
    view,
    actions.onDidChange(() => tree.refresh()),
    vscode.commands.registerCommand('adoWorkbench.workItems.refresh', () => tree.refresh()),
    vscode.commands.registerCommand('adoWorkbench.workItems.open', withId((id) => panels.open(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.search', () =>
      searchWorkItems(
        connections,
        { open: (id) => panels.open(id), openInBrowser: (id) => actions.openInBrowser(id) },
        () => vscode.workspace.getConfiguration('adoWorkbench.workItems').get<string[]>('excludedStates') ?? [],
      ),
    ),
    vscode.commands.registerCommand('adoWorkbench.workItems.changeState', withId((id) => actions.changeState(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.addComment', withId((id) => actions.addComment(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.createBranch', withId((id) => actions.createBranch(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.linkCommit', withId((id) => actions.linkCommit(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.linkPullRequest', withId((id) => actions.linkPullRequest(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.openInBrowser', withId((id) => actions.openInBrowser(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.assignToMe', withId((id) => actions.assignToMe(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.setRemainingWork', withId((id) => actions.setRemainingWork(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.setPriority', withId((id) => actions.setPriority(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.create', () => editor.create()),
    vscode.commands.registerCommand('adoWorkbench.workItems.newChild', withId((id) => editor.create({ parentId: id }))),
    vscode.commands.registerCommand('adoWorkbench.workItems.edit', withId((id) => editor.editField(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.editTitle', withId((id) => editor.editTitle(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.reassign', withId((id) => editor.reassign(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.editTags', withId((id) => editor.editTags(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.setIteration', withId((id) => editor.setIteration(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.setArea', withId((id) => editor.setArea(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.editDescription', withId((id) => panels.editDescription(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.addLink', withId((id) => editor.addLink(id))),
    vscode.commands.registerCommand('adoWorkbench.workItems.removeLink', withId((id) => editor.removeLink(id))),
  );
  return { actions, editor };
}

import * as vscode from 'vscode';
import { QueryHierarchyItem, WorkItem } from '../api/types';
import { ConnectionManager } from '../connection';
import { colorId, hoverDot, stateCategory, stateKey, workItemTypeKey } from '../util/adoTheme';
import { showError } from '../util/errors';
import { assignedToMeWiql, field, idsFromWiql, workItemIcon } from './workItemModel';

export type WorkItemTreeNode =
  | { kind: 'assigned' }
  | { kind: 'folder'; query: QueryHierarchyItem }
  | { kind: 'query'; query: QueryHierarchyItem }
  | { kind: 'item'; item: WorkItem; parent: string }
  | { kind: 'message'; text: string; icon?: string };

const MAX_RESULTS = 200;

export class WorkItemsTreeProvider implements vscode.TreeDataProvider<WorkItemTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<WorkItemTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly connections: ConnectionManager) {
    this.disposables.push(
      this.emitter,
      connections.onDidChange(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('adoWorkbench.workItems.excludedStates')) {
          this.refresh();
        }
      }),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(node: WorkItemTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'assigned': {
        const item = new vscode.TreeItem('Assigned to me', vscode.TreeItemCollapsibleState.Expanded);
        item.id = 'assigned';
        item.iconPath = new vscode.ThemeIcon('adoWorkbench-work-items', new vscode.ThemeColor(colorId('boards')));
        return item;
      }
      case 'folder': {
        const item = new vscode.TreeItem(node.query.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `folder:${node.query.id}`;
        item.iconPath = vscode.ThemeIcon.Folder;
        return item;
      }
      case 'query': {
        const item = new vscode.TreeItem(node.query.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `query:${node.query.id}`;
        item.iconPath = new vscode.ThemeIcon('adoWorkbench-query', new vscode.ThemeColor(colorId('boards')));
        item.tooltip = node.query.path;
        item.contextValue = 'workItemQuery';
        return item;
      }
      case 'item':
        return this.itemNode(node.item, node.parent);
      case 'message': {
        const item = new vscode.TreeItem(node.text);
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        return item;
      }
    }
  }

  private itemNode(w: WorkItem, parent: string): vscode.TreeItem {
    const type = field(w, 'System.WorkItemType');
    const title = field(w, 'System.Title');
    const state = field(w, 'System.State');
    const item = new vscode.TreeItem(`${w.id} ${title}`, vscode.TreeItemCollapsibleState.None);
    item.id = `item:${parent}:${w.id}`;
    item.description = state;
    // Colored by type, as on Azure Boards cards and backlogs.
    const typeKey = workItemTypeKey(type);
    item.iconPath = new vscode.ThemeIcon(workItemIcon(type), new vscode.ThemeColor(colorId(typeKey)));
    const md = new vscode.MarkdownString(undefined, true);
    md.supportHtml = true;
    md.appendMarkdown(`${hoverDot(typeKey)} **`)
      .appendText(`${type} ${w.id}`)
      .appendMarkdown('** ')
      .appendText(title);
    md.appendMarkdown(`\n\n${hoverDot(stateKey(stateCategory(state)))} `).appendText(state);
    const assigned = field(w, 'System.AssignedTo');
    if (assigned) {
      md.appendMarkdown('\n\n').appendText(`Assigned to: ${assigned}`);
    }
    item.tooltip = md;
    item.contextValue = 'workItem';
    item.command = { command: 'adoWorkbench.workItems.open', title: 'Open Work Item', arguments: [w.id] };
    return item;
  }

  async getChildren(node?: WorkItemTreeNode): Promise<WorkItemTreeNode[]> {
    const conn = this.connections.connection;
    if (!conn) {
      return [];
    }
    try {
      if (!node) {
        const roots = await conn.client.listQueryRoots();
        return [
          { kind: 'assigned' },
          ...roots.map<WorkItemTreeNode>((q) => (q.isFolder ? { kind: 'folder', query: q } : { kind: 'query', query: q })),
        ];
      }
      switch (node.kind) {
        case 'assigned': {
          const excluded = vscode.workspace.getConfiguration('adoWorkbench.workItems').get<string[]>('excludedStates') ?? [];
          const result = await conn.client.queryByWiql(assignedToMeWiql(excluded), MAX_RESULTS);
          return this.items(idsFromWiql(result), 'assigned', 'Nothing assigned to you');
        }
        case 'folder': {
          const folder = node.query.children ? node.query : await conn.client.getQueryFolder(node.query.id);
          const children = folder.children ?? [];
          if (children.length === 0) {
            return [{ kind: 'message', text: 'Empty folder' }];
          }
          return children.map((q) => (q.isFolder ? { kind: 'folder', query: q } : { kind: 'query', query: q }));
        }
        case 'query': {
          const result = await conn.client.runSavedQuery(node.query.id, MAX_RESULTS);
          return this.items(idsFromWiql(result), node.query.id, 'No results');
        }
        default:
          return [];
      }
    } catch (e) {
      showError('Could not load work items', e);
      return [{ kind: 'message', text: 'Failed to load. See output for details.', icon: 'error' }];
    }
  }

  private async items(ids: number[], parent: string, empty: string): Promise<WorkItemTreeNode[]> {
    const conn = this.connections.connection;
    if (!conn) {
      return [];
    }
    if (ids.length === 0) {
      return [{ kind: 'message', text: empty, icon: 'info' }];
    }
    const items = await conn.client.getWorkItems(ids.slice(0, MAX_RESULTS));
    const nodes: WorkItemTreeNode[] = items.map((item) => ({ kind: 'item', item, parent }));
    if (ids.length >= MAX_RESULTS) {
      nodes.push({ kind: 'message', text: `Showing the first ${MAX_RESULTS} results`, icon: 'info' });
    }
    return nodes;
  }
}

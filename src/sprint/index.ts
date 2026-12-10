import * as vscode from 'vscode';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { WorkItemActions } from '../workitems/workItemActions';
import { WorkItemEditor } from '../workitems/workItemEditor';
import { SprintTreeProvider } from './sprintTree';

const VIEW_ID = 'adoWorkbench.sprint';
/** Reload when the view is shown again after this long. */
const STALE_MS = 2 * 60_000;

export function registerSprint(
  context: vscode.ExtensionContext,
  connections: ConnectionManager,
  actions: WorkItemActions,
  editor: WorkItemEditor,
): void {
  const tree = new SprintTreeProvider(connections, context.workspaceState);
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: tree, showCollapseAll: true });

  const updateHeader = () => {
    const d = tree.data;
    view.title = d?.iteration ? `Sprint: ${d.iteration.name}` : 'Sprint';
    view.description = undefined;
    view.message = tree.summary();
  };

  context.subscriptions.push(
    tree,
    view,
    tree.onDidLoad(updateHeader),
    actions.onDidChange(() => tree.refresh()),
    view.onDidChangeVisibility((e) => {
      const loadedAt = tree.data?.loadedAt ?? 0;
      if (e.visible && loadedAt && Date.now() - loadedAt > STALE_MS) {
        tree.refresh();
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.sprint.refresh', () => tree.refresh()),
    vscode.commands.registerCommand('adoWorkbench.sprint.showMine', () => tree.setOnlyMine(true)),
    vscode.commands.registerCommand('adoWorkbench.sprint.showAll', () => tree.setOnlyMine(false)),
    vscode.commands.registerCommand('adoWorkbench.sprint.groupByPerson', () => tree.setGroupBy('person')),
    vscode.commands.registerCommand('adoWorkbench.sprint.groupByState', () => tree.setGroupBy('state')),
    vscode.commands.registerCommand('adoWorkbench.sprint.newWorkItem', () => {
      const iteration = tree.data?.iteration;
      return editor.create(iteration?.path ? { iterationPath: iteration.path, iterationName: iteration.name } : {});
    }),

    vscode.commands.registerCommand('adoWorkbench.sprint.selectTeam', async () => {
      const conn = connections.connection;
      const key = tree.teamKey();
      if (!conn || !key) {
        void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
        return;
      }
      try {
        const [mine, all] = await vscode.window.withProgress({ location: { viewId: VIEW_ID } }, () =>
          Promise.all([conn.client.listTeams(true), conn.client.listTeams(false)]),
        );
        const mineIds = new Set(mine.map((t) => t.id));
        const current = tree.data?.team.id;
        const pick = await vscode.window.showQuickPick(
          all
            .sort((a, b) => Number(mineIds.has(b.id)) - Number(mineIds.has(a.id)) || a.name.localeCompare(b.name))
            .map((t) => ({
              label: `${mineIds.has(t.id) ? '$(account)' : '$(organization)'} ${t.name}`,
              description: [mineIds.has(t.id) ? 'your team' : '', t.id === current ? '(showing)' : ''].filter(Boolean).join(' '),
              detail: t.description || undefined,
              team: t,
            })),
          { title: 'Show the current sprint of', matchOnDescription: true, matchOnDetail: true },
        );
        if (pick) {
          await context.workspaceState.update(key, pick.team.id);
          tree.refresh();
        }
      } catch (e) {
        showError('Could not list teams', e);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.sprint.openInBrowser', async () => {
      const conn = connections.connection;
      const d = tree.data;
      if (!conn) {
        return;
      }
      const project = `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}`;
      // Taskboard URLs name the team and the iteration path, with "\" as "/".
      const url =
        d?.iteration?.path
          ? `${project}/_sprints/taskboard/${encodeURIComponent(d.team.name)}/${d.iteration.path.split('\\').map(encodeURIComponent).join('/')}`
          : `${project}/_sprints`;
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }),
  );
}

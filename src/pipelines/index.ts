import * as vscode from 'vscode';
import { Build, TimelineIssue, TimelineRecord } from '../api/types';
import { ConnectionManager } from '../connection';
import { shortRef } from '../pr/prModel';
import { showError } from '../util/errors';
import { LocationResolver, LOG_SCHEME, LogContentProvider, LogLinkProvider, openIssue, openLog } from './logs';
import { PipelinesService } from './pipelinesService';
import { PipelineStatusBar, PipelinesTreeProvider, PipelineTreeNode } from './pipelinesTree';

function buildFrom(arg: unknown): Build | undefined {
  const node = arg as PipelineTreeNode | undefined;
  if (node && (node.kind === 'run' || node.kind === 'record' || node.kind === 'issue')) {
    return node.build;
  }
  return undefined;
}

export function registerPipelines(
  context: vscode.ExtensionContext,
  connections: ConnectionManager,
): { service: PipelinesService; view: vscode.TreeView<PipelineTreeNode> } {
  const service = new PipelinesService(connections);
  const tree = new PipelinesTreeProvider(connections, service);
  const logs = new LogContentProvider(connections);
  const resolver = new LocationResolver(connections);
  const view = vscode.window.createTreeView('adoWorkbench.pipelines', { treeDataProvider: tree, showCollapseAll: true });

  const updateTitle = () => {
    view.description = service.branch ? shortRef(service.branch) : undefined;
  };
  service.onDidChange(updateTitle);

  context.subscriptions.push(
    service,
    tree,
    logs,
    view,
    new PipelineStatusBar(service),
    vscode.workspace.registerTextDocumentContentProvider(LOG_SCHEME, logs),
    vscode.languages.registerDocumentLinkProvider({ scheme: LOG_SCHEME }, new LogLinkProvider(resolver)),

    vscode.commands.registerCommand('adoWorkbench.pipelines.refresh', async () => {
      await service.refresh();
      // reopened in-progress logs show the latest output
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme === LOG_SCHEME && doc.uri.query !== 'final') {
          logs.refresh(doc.uri);
        }
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.openLog', (build: Build, record: TimelineRecord) =>
      openLog(build.id, record, build.status === 'completed'),
    ),

    vscode.commands.registerCommand('adoWorkbench.pipelines.openLogFromTree', (node: PipelineTreeNode) => {
      if (node?.kind === 'record') {
        return openLog(node.build.id, node.node.record, node.build.status === 'completed');
      }
      return undefined;
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.openIssue', (build: Build, record: TimelineRecord, issue: TimelineIssue) =>
      openIssue(resolver, build.id, record, issue, build.status === 'completed'),
    ),

    vscode.commands.registerCommand('adoWorkbench.pipelines.openLocation', (path: string, line: number, column?: number) =>
      resolver.open(path, line, column),
    ),

    vscode.commands.registerCommand('adoWorkbench.pipelines.openInBrowser', async (arg?: unknown) => {
      const node = arg as PipelineTreeNode | undefined;
      const build = buildFrom(arg) ?? service.latest;
      if (!build) {
        return;
      }
      const record = node?.kind === 'record' ? node.node.record : undefined;
      const url = service.webUrl(build, record);
      if (url) {
        await vscode.env.openExternal(vscode.Uri.parse(url));
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.retry', async (arg?: unknown) => {
      const conn = connections.connection;
      const build = buildFrom(arg) ?? service.latest;
      if (!conn || !build) {
        return;
      }
      try {
        await conn.client.retryBuild(build.id);
        service.invalidate(build.id);
        vscode.window.setStatusBarMessage(`$(sync) Re-running failed jobs of ${build.definition.name} #${build.buildNumber}`, 5000);
        await service.refresh();
      } catch (e) {
        showError(
          `Could not re-run ${build.definition.name} #${build.buildNumber} (only completed multi-stage YAML runs with failed jobs can be re-run; use "Run Again" otherwise)`,
          e,
        );
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.runAgain', async (arg?: unknown) => {
      const conn = connections.connection;
      const build = buildFrom(arg) ?? service.latest;
      if (!conn || !build) {
        return;
      }
      try {
        const queued = await conn.client.queueBuild(build.definition.id, build.sourceBranch);
        vscode.window.setStatusBarMessage(`$(play) Queued ${build.definition.name} #${queued.buildNumber}`, 5000);
        await service.refresh();
      } catch (e) {
        showError(`Could not queue ${build.definition.name}`, e);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.cancel', async (arg?: unknown) => {
      const conn = connections.connection;
      const build = buildFrom(arg);
      if (!conn || !build) {
        return;
      }
      const ok = await vscode.window.showWarningMessage(
        `Cancel ${build.definition.name} #${build.buildNumber}?`,
        { modal: true },
        'Cancel Run',
      );
      if (ok !== 'Cancel Run') {
        return;
      }
      try {
        await conn.client.cancelBuild(build.id);
        await service.refresh();
      } catch (e) {
        showError(`Could not cancel ${build.definition.name} #${build.buildNumber}`, e);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.queue', async () => {
      const conn = connections.connection;
      if (!conn) {
        void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
        return;
      }
      try {
        const definitions = await vscode.window.withProgress(
          { location: { viewId: 'adoWorkbench.pipelines' } },
          () => conn.client.listDefinitions(conn.repo.id),
        );
        if (definitions.length === 0) {
          void vscode.window.showInformationMessage(`No pipelines build ${conn.repo.name}.`);
          return;
        }
        const pick = await vscode.window.showQuickPick(
          definitions
            .filter((d) => d.queueStatus !== 'disabled')
            .map((d) => ({ label: d.name, description: d.path && d.path !== '\\' ? d.path : undefined, definition: d })),
          { title: 'Run pipeline', placeHolder: 'Select a pipeline' },
        );
        if (!pick) {
          return;
        }
        const branch = await vscode.window.showInputBox({
          title: `Run ${pick.definition.name}`,
          prompt: 'Branch to run',
          value: shortRef(connections.currentBranchRef ?? conn.repo.defaultBranch),
          validateInput: (v) => (v.trim() ? undefined : 'Enter a branch name'),
        });
        if (!branch) {
          return;
        }
        const ref = branch.startsWith('refs/') ? branch.trim() : `refs/heads/${branch.trim()}`;
        const queued = await conn.client.queueBuild(pick.definition.id, ref);
        vscode.window.setStatusBarMessage(`$(play) Queued ${pick.definition.name} #${queued.buildNumber}`, 5000);
        await service.refresh();
      } catch (e) {
        showError('Could not run the pipeline', e);
      }
    }),
  );

  void service.refresh();
  return { service, view };
}

import * as vscode from 'vscode';
import { Build, PipelineApproval, TimelineIssue, TimelineRecord } from '../api/types';
import { ConnectionManager } from '../connection';
import { shortRef } from '../pr/prModel';
import { showError } from '../util/errors';
import { approvalTitle, decidePipelineApprovals, reassignPipelineApproval } from './approvals';
import { LocationResolver, LOG_SCHEME, LogContentProvider, LogLinkProvider, openIssue, openLog } from './logs';
import { buildStatusKind, relativeTime, STATUS_ICON } from './pipelineModel';
import { PipelinesService } from './pipelinesService';
import { RunPanelManager } from './runPanel';
import { runPipelineInteractive } from './runPipeline';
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

  const runs = new RunPanelManager(connections, service);

  const updateTitle = () => {
    view.description = service.branch ? shortRef(service.branch) : undefined;
  };
  service.onDidChange(updateTitle);

  /** A run picked from the current branch's recent runs, for the Command Palette. */
  const pickRun = async (): Promise<Build | undefined> => {
    if (service.builds.length === 0) {
      void vscode.window.showInformationMessage('No pipeline runs for the current branch.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      service.builds.map((b) => ({
        label: `${b.definition.name} #${b.buildNumber}`,
        description: [STATUS_ICON[buildStatusKind(b)].label, relativeTime(b.finishTime ?? b.queueTime)].filter(Boolean).join(' · '),
        build: b,
      })),
      { title: 'Open a pipeline run', placeHolder: 'Select a run' },
    );
    return pick?.build;
  };

  /** The approval behind a tree node, or one picked from my pending pipeline approvals. */
  const approvalFrom = async (arg: unknown, verb: string): Promise<PipelineApproval | undefined> => {
    const node = arg as PipelineTreeNode | undefined;
    if (node?.kind === 'approval') {
      return node.approval;
    }
    await service.refresh();
    const approvals = service.approvals;
    if (approvals.length === 0) {
      void vscode.window.showInformationMessage('No pipeline approvals are waiting for you.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      approvals.map((a) => ({
        label: a.pipeline?.name ?? 'Pipeline approval',
        description: [a.pipeline?.owner?.name ? `#${a.pipeline.owner.name}` : '', relativeTime(a.createdOn)].filter(Boolean).join(' · '),
        detail: a.instructions,
        approval: a,
      })),
      { title: `${verb} a pipeline approval`, placeHolder: 'Select an approval' },
    );
    return pick?.approval;
  };

  const decide = async (arg: unknown, status: 'approved' | 'rejected') => {
    const conn = connections.connection;
    if (!conn) {
      return;
    }
    const approval = await approvalFrom(arg, status === 'approved' ? 'Approve' : 'Reject');
    if (approval && (await decidePipelineApprovals(conn, [approval], status, approvalTitle(approval)))) {
      await service.refresh();
      runs.refreshAll();
    }
  };

  context.subscriptions.push(
    service,
    runs,
    tree,
    logs,
    view,
    new PipelineStatusBar(service),
    vscode.workspace.registerTextDocumentContentProvider(LOG_SCHEME, logs),
    vscode.languages.registerDocumentLinkProvider({ scheme: LOG_SCHEME }, new LogLinkProvider(resolver)),

    vscode.commands.registerCommand('adoWorkbench.pipelines.refresh', async () => {
      await service.refresh();
      runs.refreshAll();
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
        const run = await runPipelineInteractive(conn, pick.definition, connections.currentBranchRef ?? conn.repo.defaultBranch ?? 'main');
        if (!run) {
          return;
        }
        await service.refresh();
        const open = await vscode.window.showInformationMessage(`Queued ${pick.definition.name} #${run.name}.`, 'Open Run');
        if (open) {
          await runs.open(run.id, `${pick.definition.name} #${run.name}`);
        }
      } catch (e) {
        showError('Could not run the pipeline', e);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.openRun', async (arg?: unknown) => {
      if (typeof arg === 'number' && Number.isInteger(arg) && arg > 0) {
        return runs.open(arg);
      }
      const node = arg as PipelineTreeNode | undefined;
      if (node?.kind === 'approval') {
        const runId = node.approval.pipeline?.owner?.id;
        if (typeof runId === 'number') {
          return runs.open(runId, node.approval.pipeline?.name);
        }
        void vscode.window.showInformationMessage('Azure DevOps did not say which run this approval belongs to.');
        return;
      }
      const build = buildFrom(arg) ?? (arg === undefined ? await pickRun() : undefined);
      if (build) {
        await runs.open(build.id, `${build.definition.name} #${build.buildNumber}`);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.pipelines.approve', (arg?: unknown) => decide(arg, 'approved')),
    vscode.commands.registerCommand('adoWorkbench.pipelines.reject', (arg?: unknown) => decide(arg, 'rejected')),
    vscode.commands.registerCommand('adoWorkbench.pipelines.reassign', async (arg?: unknown) => {
      const conn = connections.connection;
      const approval = await approvalFrom(arg, 'Reassign');
      if (conn && approval && (await reassignPipelineApproval(conn, approval, approvalTitle(approval)))) {
        await service.refresh();
        runs.refreshAll();
      }
    }),
  );

  void service.refresh();
  return { service, view };
}

import * as vscode from 'vscode';
import { Build, PipelineApproval, TimelineIssue, TimelineRecord } from '../api/types';
import { waitingOn } from './runModel';
import { ConnectionManager } from '../connection';
import { colorId, hoverDot } from '../util/adoTheme';
import { showError } from '../util/errors';
import { shortRef } from '../pr/prModel';
import {
  buildStatusKind,
  buildTimelineTree,
  formatDuration,
  recordStatusKind,
  relativeTime,
  STATUS_ICON,
  StatusKind,
  TimelineNode,
} from './pipelineModel';
import { PipelinesService } from './pipelinesService';

export type PipelineTreeNode =
  | { kind: 'approvals'; count: number }
  | { kind: 'approval'; approval: PipelineApproval }
  | { kind: 'run'; build: Build }
  | { kind: 'record'; build: Build; node: TimelineNode }
  | { kind: 'issue'; build: Build; record: TimelineRecord; issue: TimelineIssue; index: number }
  | { kind: 'message'; text: string; icon?: string };

function statusIcon(kind: StatusKind): vscode.ThemeIcon {
  const s = STATUS_ICON[kind];
  return new vscode.ThemeIcon(s.icon, new vscode.ThemeColor(colorId(s.color)));
}

export class PipelinesTreeProvider implements vscode.TreeDataProvider<PipelineTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<PipelineTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly connections: ConnectionManager,
    private readonly service: PipelinesService,
  ) {
    this.subscription = service.onDidChange(() => this.emitter.fire(undefined));
  }

  dispose(): void {
    this.subscription.dispose();
    this.emitter.dispose();
  }

  getTreeItem(node: PipelineTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'approvals': {
        const item = new vscode.TreeItem('Needs my approval', vscode.TreeItemCollapsibleState.Expanded);
        item.id = 'pipelineApprovals';
        item.iconPath = new vscode.ThemeIcon('adoWorkbench-approval', new vscode.ThemeColor(colorId('attention')));
        item.description = `${node.count} waiting`;
        item.tooltip = 'Approvals of YAML pipeline runs (environments and other protected resources) waiting for you or a group you are in, in any pipeline of the project.';
        return item;
      }
      case 'approval':
        return this.approvalItem(node.approval);
      case 'run':
        return this.runItem(node.build);
      case 'record':
        return this.recordItem(node.build, node.node);
      case 'issue': {
        const item = new vscode.TreeItem(node.issue.message.split('\n')[0], vscode.TreeItemCollapsibleState.None);
        item.id = `issue:${node.build.id}:${node.record.id}:${node.index}`;
        item.iconPath = new vscode.ThemeIcon(
          node.issue.type === 'error' ? 'error' : 'warning',
          new vscode.ThemeColor(colorId(node.issue.type === 'error' ? 'failed' : 'warning')),
        );
        item.tooltip = node.issue.message;
        const src = node.issue.data?.sourcepath;
        item.description = src ? `${src.replace(/\\/g, '/').split('/').pop()}:${node.issue.data?.linenumber ?? ''}` : undefined;
        item.command = {
          command: 'adoWorkbench.pipelines.openIssue',
          title: 'Go to Problem',
          arguments: [node.build, node.record, node.issue],
        };
        return item;
      }
      case 'message': {
        const item = new vscode.TreeItem(node.text);
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        return item;
      }
    }
  }

  private approvalItem(a: PipelineApproval): vscode.TreeItem {
    const runName = a.pipeline?.owner?.name;
    const item = new vscode.TreeItem(a.pipeline?.name ?? 'Pipeline approval', vscode.TreeItemCollapsibleState.None);
    item.id = `pipelineApproval:${a.id}`;
    item.iconPath = new vscode.ThemeIcon('adoWorkbench-approval', new vscode.ThemeColor(colorId('attention')));
    const who = waitingOn(a);
    item.description = [runName ? `#${runName}` : '', who.length ? `on ${who.join(', ')}` : '', relativeTime(a.createdOn)].filter(Boolean).join(' · ');
    const md = new vscode.MarkdownString(undefined, true);
    md.supportHtml = true;
    md.appendMarkdown(`${hoverDot('attention')} **Approval needed** `).appendText(`${a.pipeline?.name ?? ''}${runName ? ` #${runName}` : ''}`);
    if (a.instructions) {
      md.appendMarkdown('\n\n').appendText(a.instructions);
    }
    if (who.length) {
      md.appendMarkdown('\n\n').appendText(`Waiting on ${who.join(', ')}`);
    }
    md.appendMarkdown(`\n\n_Use ✓ to approve or ✗ to reject${a.pipeline?.owner?.id ? '; click to open the run' : ''}._`);
    item.tooltip = md;
    item.contextValue = 'pipelineApproval';
    if (a.pipeline?.owner?.id) {
      item.command = { command: 'adoWorkbench.pipelines.openRun', title: 'Open Run', arguments: [a.pipeline.owner.id] };
    }
    return item;
  }

  private runItem(build: Build): vscode.TreeItem {
    const kind = buildStatusKind(build);
    const item = new vscode.TreeItem(`${build.definition.name} #${build.buildNumber}`, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `run:${build.id}`;
    item.iconPath = statusIcon(kind);
    const when = kind === 'running' ? formatDuration(build.startTime) : relativeTime(build.finishTime ?? build.queueTime);
    item.description = [STATUS_ICON[kind].label, when].filter(Boolean).join(' · ');
    const md = new vscode.MarkdownString(undefined, true);
    md.supportHtml = true;
    md.appendMarkdown(`${hoverDot(STATUS_ICON[kind].color)} **${STATUS_ICON[kind].label}** `).appendText(`${build.definition.name} #${build.buildNumber}`);
    md.appendMarkdown('\n\n').appendText(`Branch: ${shortRef(build.sourceBranch)}`);
    if (build.sourceVersion) {
      md.appendMarkdown('\n\n').appendText(`Commit: ${build.sourceVersion.slice(0, 8)}`);
    }
    if (build.requestedFor) {
      md.appendMarkdown('\n\n').appendText(`Requested by ${build.requestedFor.displayName}${build.reason ? ` (${build.reason})` : ''}`);
    }
    const duration = formatDuration(build.startTime, build.finishTime);
    if (duration) {
      md.appendMarkdown('\n\n').appendText(`Duration: ${duration}`);
    }
    md.appendMarkdown('\n\n_Click to open the run; expand to see its jobs and steps._');
    item.tooltip = md;
    item.contextValue = `pipelineRun:${kind}`;
    item.command = { command: 'adoWorkbench.pipelines.openRun', title: 'Open Run', arguments: [{ kind: 'run', build }] };
    return item;
  }

  private recordItem(build: Build, node: TimelineNode): vscode.TreeItem {
    const r = node.record;
    const kind = recordStatusKind(r);
    const hasIssues = (r.issues ?? []).some((i) => i.type === 'error' || i.type === 'warning');
    const expandable = node.children.length > 0 || (r.type === 'Task' && hasIssues);
    const item = new vscode.TreeItem(
      r.name,
      expandable
        ? kind === 'failed' || kind === 'running'
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    item.id = `rec:${build.id}:${r.id}`;
    item.iconPath = statusIcon(kind);
    const duration = formatDuration(r.startTime, r.finishTime);
    item.description = [duration, r.errorCount ? `${r.errorCount} error${r.errorCount > 1 ? 's' : ''}` : '']
      .filter(Boolean)
      .join(' · ');
    item.tooltip = `${r.type}: ${r.name}\n${STATUS_ICON[kind].label}${duration ? ` in ${duration}` : ''}`;
    item.contextValue = r.log ? 'pipelineRecord:log' : 'pipelineRecord';
    if (r.log) {
      item.command = { command: 'adoWorkbench.pipelines.openLog', title: 'Open Log', arguments: [build, r] };
    }
    return item;
  }

  async getChildren(node?: PipelineTreeNode): Promise<PipelineTreeNode[]> {
    if (!this.connections.connection) {
      return [];
    }
    if (!node) {
      const approvals = this.service.approvals;
      const head: PipelineTreeNode[] = approvals.length ? [{ kind: 'approvals', count: approvals.length }] : [];
      if (!this.service.branch) {
        return [...head, { kind: 'message', text: 'Not on a branch (detached HEAD)', icon: 'info' }];
      }
      if (this.service.error && this.service.builds.length === 0) {
        return [...head, { kind: 'message', text: 'Could not load runs. See output for details.', icon: 'error' }];
      }
      if (this.service.builds.length === 0) {
        return [...head, { kind: 'message', text: `No runs for ${shortRef(this.service.branch)}`, icon: 'info' }];
      }
      return [...head, ...this.service.builds.map((build): PipelineTreeNode => ({ kind: 'run', build }))];
    }
    if (node.kind === 'approvals') {
      return this.service.approvals.map((approval) => ({ kind: 'approval', approval }));
    }
    if (node.kind === 'run') {
      try {
        const records = await this.service.timeline(node.build);
        const tree = buildTimelineTree(records);
        if (tree.length === 0) {
          return [{ kind: 'message', text: buildStatusKind(node.build) === 'queued' ? 'Waiting for an agent…' : 'No steps' }];
        }
        return tree.map((n) => ({ kind: 'record', build: node.build, node: n }));
      } catch (e) {
        showError('Could not load the run timeline', e);
        return [{ kind: 'message', text: 'Failed to load timeline', icon: 'error' }];
      }
    }
    if (node.kind === 'record') {
      const children: PipelineTreeNode[] = node.node.children.map((n) => ({ kind: 'record', build: node.build, node: n }));
      if (node.node.record.type === 'Task') {
        (node.node.record.issues ?? [])
          .filter((i) => i.type === 'error' || i.type === 'warning')
          .slice(0, 50)
          .forEach((issue, index) => children.push({ kind: 'issue', build: node.build, record: node.node.record, issue, index }));
      }
      return children;
    }
    return [];
  }
}

/** Status bar item for the latest run on the current branch. */
export class PipelineStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('adoWorkbench.pipeline', vscode.StatusBarAlignment.Left, 89);
  private readonly subscription: vscode.Disposable;

  constructor(private readonly service: PipelinesService) {
    this.item.name = 'Azure Pipelines: Latest Run';
    this.item.command = 'adoWorkbench.pipelines.focus';
    this.subscription = service.onDidChange(() => this.update());
  }

  private update(): void {
    const build = this.service.latest;
    if (!build) {
      this.item.hide();
      return;
    }
    const kind = buildStatusKind(build);
    const s = STATUS_ICON[kind];
    this.item.text = `$(${s.icon}) ${build.definition.name}`;
    // The status bar only has readable backgrounds for errors and warnings.
    const background = kind === 'failed' ? 'error' : kind === 'partial' ? 'warning' : undefined;
    this.item.color = background ? new vscode.ThemeColor(`statusBarItem.${background}Foreground`) : undefined;
    this.item.backgroundColor = background ? new vscode.ThemeColor(`statusBarItem.${background}Background`) : undefined;
    const md = new vscode.MarkdownString(undefined, true);
    md.supportHtml = true;
    md.appendMarkdown(`${hoverDot(s.color)} **${s.label}** `).appendText(`${build.definition.name} #${build.buildNumber}`);
    md.appendMarkdown('\n\n').appendText(`Branch ${shortRef(build.sourceBranch)} · ${relativeTime(build.finishTime ?? build.queueTime)}`);
    md.appendMarkdown('\n\nClick to show pipeline runs');
    this.item.tooltip = md;
    this.item.show();
  }

  dispose(): void {
    this.subscription.dispose();
    this.item.dispose();
  }
}

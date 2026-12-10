import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { Release, ReleaseApproval, ReleaseDefinition, ReleaseEnvironment } from '../api/types';
import { ConnectionManager } from '../connection';
import { relativeTime } from '../pipelines/pipelineModel';
import { colorId, hoverDot, PaletteKey } from '../util/adoTheme';
import { log } from '../util/log';
import {
  APPROVAL_PHASE,
  approvalPhase,
  ApprovalPhase,
  approvalStatus,
  deploymentKind,
  folderContents,
  lastAttempt,
  releaseSummary,
  sortedStages,
  STAGE_ICON,
  stageActions,
  stageApprovals,
  stageKind,
  stageProgress,
} from './releaseModel';
import { ReleasesService } from './releasesService';

export type ReleaseTreeNode =
  | { kind: 'approvals'; count: number; error?: unknown }
  | { kind: 'approval'; approval: ReleaseApproval }
  | { kind: 'pipelines' }
  | { kind: 'folder'; name: string; path: string }
  | { kind: 'definition'; definition: ReleaseDefinition }
  | { kind: 'release'; release: Release }
  | { kind: 'stage'; release: Release; env: ReleaseEnvironment; approval?: ReleaseApproval }
  | { kind: 'stageApproval'; release: Release; env: ReleaseEnvironment; approval: ReleaseApproval; mine: boolean }
  | { kind: 'deployment'; release: Release; env: ReleaseEnvironment }
  | { kind: 'message'; text: string; icon?: string };

function themeIcon(icon: string, color: PaletteKey): vscode.ThemeIcon {
  return new vscode.ThemeIcon(icon, new vscode.ThemeColor(colorId(color)));
}

function hover(): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.supportHtml = true;
  return md;
}

function errorText(what: string, e: unknown): string {
  // A token without a Release scope gets 401 or 403 from the release host while the rest works.
  if (isAdoError(e) && (e.kind === 'forbidden' || e.kind === 'auth')) {
    return `No access to ${what}. A personal access token needs the Release (manage) scope.`;
  }
  return `Could not load ${what}. See output for details.`;
}

function approverName(a: ReleaseApproval): string {
  return a.approver?.displayName ?? 'an approver';
}

export class ReleasesTreeProvider implements vscode.TreeDataProvider<ReleaseTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ReleaseTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly connections: ConnectionManager,
    private readonly service: ReleasesService,
  ) {
    this.subscription = service.onDidChange(() => this.emitter.fire(undefined));
  }

  dispose(): void {
    this.subscription.dispose();
    this.emitter.dispose();
  }

  // ------------------------------------------------------------------ items

  getTreeItem(node: ReleaseTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'approvals':
        return this.approvalsGroupItem(node.count, node.error);
      case 'approval':
        return this.myApprovalItem(node.approval);
      case 'pipelines': {
        const item = new vscode.TreeItem('Release pipelines', vscode.TreeItemCollapsibleState.Expanded);
        item.id = 'pipelines';
        item.iconPath = themeIcon('adoWorkbench-release', 'pipelines');
        return item;
      }
      case 'folder': {
        const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `folder:${node.path.toLowerCase()}`;
        item.iconPath = vscode.ThemeIcon.Folder;
        return item;
      }
      case 'definition': {
        const item = new vscode.TreeItem(node.definition.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `def:${node.definition.id}`;
        item.iconPath = themeIcon('adoWorkbench-pipeline', 'pipelines');
        item.contextValue = 'releaseDefinition';
        item.tooltip = `Release pipeline ${node.definition.name}\nExpand to see its latest releases. Use + to create a release.`;
        return item;
      }
      case 'release':
        return this.releaseItem(node.release);
      case 'stage':
        return this.stageItem(node.release, node.env, node.approval);
      case 'stageApproval':
        return this.stageApprovalItem(node.release, node.env, node.approval, node.mine);
      case 'deployment':
        return this.deploymentItem(node.release, node.env);
      case 'message': {
        const item = new vscode.TreeItem(node.text);
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        return item;
      }
    }
  }

  private approvalsGroupItem(count: number, error: unknown): vscode.TreeItem {
    const item = new vscode.TreeItem(
      'Needs my approval',
      count > 0 || error ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
    );
    item.id = 'approvals';
    item.iconPath = themeIcon('adoWorkbench-approval', count > 0 ? 'attention' : 'neutral');
    item.description = error ? 'could not load' : count > 0 ? `${count} waiting` : 'nothing waiting';
    item.tooltip = 'Pre- and post-deployment approvals assigned to you or to a group you are in.';
    return item;
  }

  /** An approval in "Needs my approval": the stage and phase first, then where it is from. */
  private myApprovalItem(a: ReleaseApproval): vscode.TreeItem {
    const phase = APPROVAL_PHASE[approvalPhase(a)];
    const stage = a.releaseEnvironment?.name ?? 'stage';
    const releaseName = a.release?.name ?? `Release ${a.release?.id ?? '?'}`;
    const item = new vscode.TreeItem(`${stage}: ${phase.label.toLowerCase()}`, vscode.TreeItemCollapsibleState.None);
    item.id = `approval:${a.id}`;
    item.iconPath = themeIcon(phase.icon, 'attention');
    item.description = [`${a.releaseDefinition?.name ?? ''} › ${releaseName}`, relativeTime(a.createdOn)].filter(Boolean).join(' · ');
    const md = hover();
    md.appendMarkdown(`${hoverDot('attention')} **${phase.label}** `).appendText(`for ${stage}`);
    md.appendMarkdown('\n\n').appendText(phase.explain(stage));
    md.appendMarkdown('\n\n').appendText(`${a.releaseDefinition?.name ?? ''} › ${releaseName}`);
    md.appendMarkdown('\n\n').appendText(`Assigned to ${approverName(a)}`);
    md.appendMarkdown('\n\n_Use ✓ to approve or ✗ to reject. Click to open the release._');
    item.tooltip = md;
    item.contextValue = 'releaseApproval';
    item.command = { command: 'adoWorkbench.releases.open', title: 'Open Release', arguments: [{ kind: 'approval', approval: a }] };
    return item;
  }

  private releaseItem(release: Release): vscode.TreeItem {
    const summary = releaseSummary(release);
    const item = new vscode.TreeItem(release.name, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `rel:${release.id}`;
    let icon: { icon: string; color: PaletteKey };
    if (summary.kind === 'abandoned') {
      icon = { icon: 'circle-slash', color: 'neutral' };
    } else if (summary.kind === 'draft') {
      icon = { icon: 'edit', color: 'neutral' };
    } else {
      icon = STAGE_ICON[summary.kind];
    }
    item.iconPath = themeIcon(icon.icon, icon.color);
    // The stages at a glance, in order: "✓ Dev  ›  ⟳ QA  ›  ○ Prod"
    item.description = release.status === 'active' ? stageProgress(release) : summary.text;
    const md = hover();
    md.appendMarkdown(`${hoverDot(icon.color)} **`).appendText(release.name).appendMarkdown('** · ').appendText(summary.text);
    if (release.description) {
      md.appendMarkdown('\n\n').appendText(release.description);
    }
    if (release.createdBy) {
      md.appendMarkdown('\n\n').appendText(`Created by ${release.createdBy.displayName} ${relativeTime(release.createdOn)}`);
    }
    const stages = sortedStages(release);
    if (stages.length) {
      md.appendMarkdown('\n\n**Stages**\n\n');
      for (const s of stages) {
        const st = STAGE_ICON[stageKind(s)];
        md.appendMarkdown(`${hoverDot(st.color)} `).appendText(`${s.name}: ${st.label}`).appendMarkdown('  \n');
      }
    }
    md.appendMarkdown('\n\n_Click to open the release; expand to see each stage, its approvals and actions._');
    item.tooltip = md;
    item.contextValue = 'release';
    item.command = { command: 'adoWorkbench.releases.open', title: 'Open Release', arguments: [{ kind: 'release', release }] };
    return item;
  }

  private stageItem(release: Release, env: ReleaseEnvironment, myApproval: ReleaseApproval | undefined): vscode.TreeItem {
    const kind = stageKind(env);
    const st = STAGE_ICON[kind];
    const hasApprovals = stageApprovals(env, 'pre').length > 0 || stageApprovals(env, 'post').length > 0;
    const waiting = kind === 'preApproval' || kind === 'postApproval';
    const item = new vscode.TreeItem(
      env.name,
      hasApprovals
        ? waiting
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    item.id = `stage:${release.id}:${env.id}`;
    item.iconPath = themeIcon(st.icon, st.color);
    const attempt = lastAttempt(env);
    item.description = [st.label, waiting ? '' : relativeTime(attempt?.lastModifiedOn ?? attempt?.queuedOn)].filter(Boolean).join(' · ');
    const md = hover();
    md.appendMarkdown(`${hoverDot(st.color)} **${st.label}** `).appendText(`${release.name} › ${env.name}`);
    for (const phase of ['pre', 'post'] as ApprovalPhase[]) {
      for (const a of stageApprovals(env, phase).filter((x) => x.status === 'pending')) {
        md.appendMarkdown('\n\n').appendText(`${APPROVAL_PHASE[phase].label} waiting for ${approverName(a)}`);
      }
    }
    if (attempt?.requestedFor?.displayName) {
      md.appendMarkdown('\n\n').appendText(`Last deployment requested for ${attempt.requestedFor.displayName}`);
    }
    const actions = stageActions(release, env);
    const hints = [actions.deploy ? '🚀 deploy' : '', actions.cancel ? '■ cancel' : '', myApproval ? '✓ approve / ✗ reject' : ''].filter(Boolean);
    if (hints.length) {
      md.appendMarkdown(`\n\n_Actions: ${hints.join(', ')}_`);
    }
    item.tooltip = md;
    // ';'-separated flags so menus can match each one with a regex
    item.contextValue = `releaseStage;${actions.deploy ? 'deploy;' : ''}${actions.cancel ? 'cancel;' : ''}${myApproval ? 'approve;' : ''}`;
    item.command = { command: 'adoWorkbench.releases.open', title: 'Open Release', arguments: [{ kind: 'stage', release, env }] };
    return item;
  }

  /** One approval under a stage: "Pre-deployment approval · Pending · Bob" with a phase icon in the status color. */
  private stageApprovalItem(release: Release, env: ReleaseEnvironment, a: ReleaseApproval, mine: boolean): vscode.TreeItem {
    const phase = APPROVAL_PHASE[approvalPhase(a)];
    const status = approvalStatus(a);
    const item = new vscode.TreeItem(phase.label, vscode.TreeItemCollapsibleState.None);
    item.id = `stageApproval:${release.id}:${env.id}:${a.id}`;
    item.iconPath = themeIcon(phase.icon, status.color);
    const who = a.status === 'pending' ? approverName(a) : (a.approvedBy ?? a.approver)?.displayName;
    item.description = [
      status.label,
      who ? (a.status === 'pending' ? who : `by ${who}`) : '',
      a.status === 'pending' ? '' : relativeTime(a.modifiedOn),
      mine ? 'you can approve' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const md = hover();
    md.appendMarkdown(`${hoverDot(status.color)} **${phase.label}: ${status.label}**`);
    md.appendMarkdown('\n\n').appendText(phase.explain(env.name));
    md.appendMarkdown('\n\n').appendText(`Approver: ${approverName(a)}`);
    if (a.comments) {
      md.appendMarkdown('\n\n').appendText(`Comment: ${a.comments}`);
    }
    item.tooltip = md;
    item.contextValue = mine && a.status === 'pending' ? 'releaseApproval' : 'releaseApprovalDone';
    return item;
  }

  /** The deployment step between the two approval phases. */
  private deploymentItem(release: Release, env: ReleaseEnvironment): vscode.TreeItem {
    const kind = deploymentKind(env);
    const st = STAGE_ICON[kind];
    const item = new vscode.TreeItem('Deployment', vscode.TreeItemCollapsibleState.None);
    item.id = `deployment:${release.id}:${env.id}`;
    item.iconPath = themeIcon(st.icon, st.color);
    const attempt = lastAttempt(env);
    item.description = [
      st.label,
      attempt?.attempt && attempt.attempt > 1 ? `attempt ${attempt.attempt}` : '',
      relativeTime(attempt?.lastModifiedOn ?? attempt?.queuedOn),
    ]
      .filter(Boolean)
      .join(' · ');
    item.tooltip = `Deployment of ${release.name} to ${env.name}: ${st.label}`;
    item.contextValue = 'releaseDeployment';
    return item;
  }

  // --------------------------------------------------------------- children

  async getChildren(node?: ReleaseTreeNode): Promise<ReleaseTreeNode[]> {
    if (!this.connections.connection) {
      return [];
    }
    if (!node) {
      return this.rootChildren();
    }
    switch (node.kind) {
      case 'approvals':
        return this.approvalChildren(node.error);
      case 'pipelines':
        return this.pipelineChildren('\\');
      case 'folder':
        return this.pipelineChildren(node.path);
      case 'definition':
        return this.definitionChildren(node.definition);
      case 'release':
        return this.releaseChildren(node.release);
      case 'stage':
        return this.stageChildren(node.release, node.env);
      default:
        return [];
    }
  }

  private async rootChildren(): Promise<ReleaseTreeNode[]> {
    let count = 0;
    let error: unknown;
    try {
      count = (await this.service.getApprovals()).length;
    } catch (e) {
      error = e;
      log.warn(`Could not load release approvals: ${e instanceof Error ? e.message : String(e)}`);
    }
    return [{ kind: 'approvals', count, error }, { kind: 'pipelines' }];
  }

  private async approvalChildren(error: unknown): Promise<ReleaseTreeNode[]> {
    if (error) {
      return [{ kind: 'message', text: errorText('approvals', error), icon: 'error' }];
    }
    try {
      const approvals = await this.service.getApprovals();
      return approvals.map((approval) => ({ kind: 'approval', approval }));
    } catch (e) {
      return [{ kind: 'message', text: errorText('approvals', e), icon: 'error' }];
    }
  }

  private async pipelineChildren(path: string): Promise<ReleaseTreeNode[]> {
    try {
      const definitions = await this.service.getDefinitions();
      if (definitions.length === 0) {
        const project = this.connections.connection?.client.project ?? 'this project';
        return [{ kind: 'message', text: `No classic release pipelines in ${project}`, icon: 'info' }];
      }
      const contents = folderContents(definitions, path);
      return [
        ...contents.folders.map((f): ReleaseTreeNode => ({ kind: 'folder', name: f.name, path: f.path })),
        ...contents.definitions.map((definition): ReleaseTreeNode => ({ kind: 'definition', definition })),
      ];
    } catch (e) {
      log.warn(`Could not load release pipelines: ${e instanceof Error ? e.message : String(e)}`);
      return [{ kind: 'message', text: errorText('release pipelines', e), icon: 'error' }];
    }
  }

  private async definitionChildren(definition: ReleaseDefinition): Promise<ReleaseTreeNode[]> {
    try {
      const releases = await this.service.getReleases(definition.id);
      if (releases.length === 0) {
        return [{ kind: 'message', text: 'No releases yet. Use + to create one.', icon: 'info' }];
      }
      return releases.map((release) => ({ kind: 'release', release }));
    } catch (e) {
      log.warn(`Could not load releases of ${definition.name}: ${e instanceof Error ? e.message : String(e)}`);
      return [{ kind: 'message', text: errorText('releases', e), icon: 'error' }];
    }
  }

  private async releaseChildren(summary: Release): Promise<ReleaseTreeNode[]> {
    try {
      // The list API leaves out approvals and deployment attempts; the single-release API has them.
      const [release] = await Promise.all([this.service.getRelease(summary.id), this.service.getApprovals().catch(() => [])]);
      const stages = sortedStages(release);
      if (stages.length === 0) {
        return [{ kind: 'message', text: 'No stages', icon: 'info' }];
      }
      return stages.map((env) => ({
        kind: 'stage',
        release,
        env,
        approval: this.service.approvalFor(release.id, env.id),
      }));
    } catch (e) {
      log.warn(`Could not load release ${summary.name}: ${e instanceof Error ? e.message : String(e)}`);
      return [{ kind: 'message', text: errorText('this release', e), icon: 'error' }];
    }
  }

  /** Pre-deployment approvals, then the deployment, then post-deployment approvals: the order they happen in. */
  private stageChildren(release: Release, env: ReleaseEnvironment): ReleaseTreeNode[] {
    const approvalNode = (approval: ReleaseApproval): ReleaseTreeNode => ({
      kind: 'stageApproval',
      release,
      env,
      approval,
      mine: !!this.service.myApproval(approval.id),
    });
    return [
      ...stageApprovals(env, 'pre').map(approvalNode),
      { kind: 'deployment', release, env },
      ...stageApprovals(env, 'post').map(approvalNode),
    ];
  }
}

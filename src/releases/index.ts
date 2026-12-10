import * as vscode from 'vscode';
import { ArtifactMetadata, Release, ReleaseApproval, ReleaseDefinition, ReleaseEnvironment } from '../api/types';
import { ConnectionManager } from '../connection';
import { relativeTime } from '../pipelines/pipelineModel';
import { shortRef } from '../pr/prModel';
import { showError } from '../util/errors';
import {
  APPROVAL_PHASE,
  approvalPhase,
  buildArtifactSource,
  buildVersion,
  definitionStages,
  definitionWebUrl,
  planStages,
  releaseWebUrl,
  stageProgress,
  stageActions,
  stageTrigger,
  triggerLabel,
} from './releaseModel';
import { ReleaseLogProvider, RELEASE_LOG_SCHEME } from './releaseLogs';
import { ReleasePanelManager } from './releasePanel';
import { ReleasesService } from './releasesService';
import { ReleasesTreeProvider, ReleaseTreeNode } from './releasesTree';

const VIEW_ID = 'adoWorkbench.releases';

function stageFrom(arg: unknown): { release: Release; env: ReleaseEnvironment; approval?: ReleaseApproval } | undefined {
  const node = arg as ReleaseTreeNode | undefined;
  return node?.kind === 'stage' ? node : undefined;
}

function approvalLabel(a: ReleaseApproval): string {
  const phase = APPROVAL_PHASE[approvalPhase(a)].label.toLowerCase();
  return `${phase} of ${a.releaseEnvironment?.name ?? 'stage'} (${a.release?.name ?? `Release ${a.release?.id ?? '?'}`})`;
}

export function registerReleases(
  context: vscode.ExtensionContext,
  connections: ConnectionManager,
): { service: ReleasesService; view: vscode.TreeView<ReleaseTreeNode> } {
  const service = new ReleasesService(connections);
  const panels = new ReleasePanelManager(connections, service);
  const tree = new ReleasesTreeProvider(connections, service);
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: tree, showCollapseAll: true });
  service.setVisible(view.visible);

  const progress = <T>(task: Promise<T>): Thenable<T> => vscode.window.withProgress({ location: { viewId: VIEW_ID } }, () => task);

  const requireConnection = () => {
    const conn = connections.connection;
    if (!conn) {
      void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
    }
    return conn;
  };

  /** The approval behind a tree node, or one picked from my pending approvals. */
  const approvalFrom = async (arg: unknown, verb: string): Promise<ReleaseApproval | undefined> => {
    const node = arg as ReleaseTreeNode | undefined;
    if (node?.kind === 'approval') {
      return node.approval;
    }
    if (node?.kind === 'stage') {
      return node.approval;
    }
    if (node?.kind === 'stageApproval') {
      return node.mine ? node.approval : undefined;
    }
    const approvals = await progress(service.getApprovals());
    if (approvals.length === 0) {
      void vscode.window.showInformationMessage('No release approvals are waiting for you.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      approvals.map((a) => ({
        label: `${a.releaseEnvironment?.name ?? 'stage'}: ${APPROVAL_PHASE[approvalPhase(a)].label.toLowerCase()}`,
        description: `${a.releaseDefinition?.name ?? ''} › ${a.release?.name ?? ''}`,
        approval: a,
      })),
      { title: `${verb} a release approval`, placeHolder: 'Select an approval' },
    );
    return pick?.approval;
  };

  const pickDefinition = async (): Promise<ReleaseDefinition | undefined> => {
    const definitions = await progress(service.getDefinitions());
    if (definitions.length === 0) {
      void vscode.window.showInformationMessage('This project has no classic release pipelines.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      definitions.map((d) => ({
        label: d.name,
        description: d.path && d.path !== '\\' ? d.path : undefined,
        definition: d,
      })),
      { title: 'Create release', placeHolder: 'Select a release pipeline', matchOnDescription: true },
    );
    return pick?.definition;
  };

  const createRelease = async (arg?: unknown) => {
    const conn = requireConnection();
    if (!conn) {
      return;
    }
    try {
      const node = arg as ReleaseTreeNode | undefined;
      const chosen = node?.kind === 'definition' ? node.definition : await pickDefinition();
      if (!chosen) {
        return;
      }
      const definition = await progress(conn.client.getReleaseDefinition(chosen.id));
      const title = `Create release of ${definition.name}`;

      // 1. Artifact versions. Build artifacts can be pinned to a run; others use their default version.
      const artifacts: ArtifactMetadata[] = [];
      for (const artifact of definition.artifacts ?? []) {
        const source = buildArtifactSource(artifact);
        if (!source) {
          continue;
        }
        const builds = await progress(conn.client.listSuccessfulBuilds(source.definitionId, 20, source.project));
        const pick = await vscode.window.showQuickPick(
          [
            {
              label: '$(star-empty) Default version',
              description: 'as configured in the release pipeline',
              build: undefined,
            },
            ...builds.map((b) => ({
              label: b.buildNumber,
              description: [shortRef(b.sourceBranch), relativeTime(b.finishTime)].filter(Boolean).join(' · '),
              detail: b.sourceVersion ? `Commit ${b.sourceVersion.slice(0, 8)}${b.result === 'partiallySucceeded' ? ' · partially succeeded' : ''}` : undefined,
              build: b,
            })),
          ],
          {
            title,
            placeHolder: `Version of artifact "${artifact.alias}"${artifact.isPrimary ? ' (primary)' : ''}`,
            matchOnDescription: true,
          },
        );
        if (!pick) {
          return;
        }
        if (pick.build) {
          artifacts.push({ alias: artifact.alias, instanceReference: buildVersion(pick.build) });
        }
      }

      // 2. Stages: every stage is listed with its trigger; ticked stages start deploying right away.
      const stages = definitionStages(definition);
      let ticked: string[] = [];
      if (stages.length > 0) {
        const picks = await vscode.window.showQuickPick(
          stages.map((e) => {
            const trigger = stageTrigger(e);
            const automatic = trigger.kind === 'automatic';
            return {
              label: e.name,
              description: triggerLabel(trigger),
              detail: automatic
                ? 'Ticked: deploys as soon as the release is created. Untick to deploy it manually later.'
                : trigger.kind === 'afterStage'
                  ? `Unticked: waits for ${trigger.after.join(' and ')}. Tick to deploy it now instead.`
                  : 'Unticked: you deploy it later. Tick to deploy it as soon as the release is created.',
              picked: automatic,
            };
          }),
          {
            title: `${title}: stages`,
            canPickMany: true,
            placeHolder: 'Tick the stages to deploy as soon as the release is created',
          },
        );
        if (!picks) {
          return;
        }
        ticked = picks.map((p) => p.label);
      }
      const plan = planStages(definition, ticked);

      // 3. Description, then confirm with a plain summary of what will happen.
      const description = await vscode.window.showInputBox({ title, prompt: 'Release description (optional)' });
      if (description === undefined) {
        return;
      }
      const startNow = [...plan.automatic, ...plan.deployNow];
      const lines = [
        startNow.length ? `Deploys now: ${startNow.join(', ')}` : 'No stage deploys right away.',
        plan.manual.length + plan.untouched.length
          ? `Waits (for its trigger or for you): ${[...plan.manual, ...plan.untouched].join(', ')}`
          : '',
        'Stages with pre-deployment approvals wait for their approvers first.',
      ].filter(Boolean);
      const ok = await vscode.window.showWarningMessage(
        `Create a release of ${definition.name}?`,
        { modal: true, detail: lines.join('\n') },
        'Create Release',
      );
      if (ok !== 'Create Release') {
        return;
      }

      const release = await progress(
        conn.client.createRelease({
          definitionId: definition.id,
          description: description.trim() || undefined,
          isDraft: false,
          reason: 'manual',
          artifacts: artifacts.length ? artifacts : undefined,
          manualEnvironments: plan.manual.length ? plan.manual : undefined,
        }),
      );

      // 4. Stages the user ticked that would not start on their own: deploy them now.
      const failed: string[] = [];
      for (const name of plan.deployNow) {
        const definitionEnv = stages.find((e) => e.name === name);
        const env = (release.environments ?? []).find(
          (e) => (definitionEnv && e.definitionEnvironmentId === definitionEnv.id) || e.name === name,
        );
        try {
          if (!env) {
            throw new Error('stage not found in the new release');
          }
          await progress(conn.client.deployReleaseEnvironment(release.id, env.id));
        } catch (e) {
          failed.push(name);
          showError(`Created ${release.name}, but could not start deploying to ${name}`, e);
        }
      }
      service.invalidate();
      const started = startNow.filter((name) => !failed.includes(name));
      const open = await vscode.window.showInformationMessage(
        `Created ${release.name} of ${definition.name}.${started.length ? ` Deploying to ${started.join(', ')}.` : ''}`,
        'Open in Browser',
      );
      if (open) {
        await vscode.env.openExternal(vscode.Uri.parse(releaseWebUrl(conn.remote.orgUrl, conn.client.project, release)));
      }
    } catch (e) {
      showError('Could not create the release', e);
    }
  };

  const deployStage = async (arg?: unknown) => {
    const conn = requireConnection();
    const stage = stageFrom(arg);
    if (!conn || !stage || !stageActions(stage.release, stage.env).deploy) {
      return;
    }
    const { release, env } = stage;
    const verb = env.status === 'notStarted' || env.status === 'undefined' ? 'Deploy' : 'Redeploy';
    const ok = await vscode.window.showWarningMessage(
      `${verb} ${release.name} to ${env.name}?`,
      { modal: true, detail: 'If the stage needs approval, the deployment waits for its approvers.' },
      verb,
    );
    if (ok !== verb) {
      return;
    }
    try {
      await progress(conn.client.deployReleaseEnvironment(release.id, env.id));
      vscode.window.setStatusBarMessage(`$(rocket) Deploying ${release.name} to ${env.name}`, 5000);
      service.invalidate();
    } catch (e) {
      showError(`Could not deploy ${release.name} to ${env.name}`, e);
    }
  };

  const cancelStage = async (arg?: unknown) => {
    const conn = requireConnection();
    const stage = stageFrom(arg);
    if (!conn || !stage || !stageActions(stage.release, stage.env).cancel) {
      return;
    }
    const { release, env } = stage;
    const ok = await vscode.window.showWarningMessage(
      `Cancel the deployment of ${release.name} to ${env.name}?`,
      { modal: true },
      'Cancel Deployment',
    );
    if (ok !== 'Cancel Deployment') {
      return;
    }
    try {
      await progress(conn.client.cancelReleaseEnvironment(release.id, env.id));
      service.invalidate();
    } catch (e) {
      showError(`Could not cancel the deployment of ${release.name} to ${env.name}`, e);
    }
  };

  const decide = (status: 'approved' | 'rejected') => async (arg?: unknown) => {
    const conn = requireConnection();
    if (!conn) {
      return;
    }
    const verb = status === 'approved' ? 'Approve' : 'Reject';
    try {
      const approval = await approvalFrom(arg, verb);
      if (!approval) {
        return;
      }
      const label = approvalLabel(approval);
      const comment = await vscode.window.showInputBox({
        title: `${verb} ${label}`,
        prompt:
          status === 'approved'
            ? 'Comment (optional). Press Enter to approve, Escape to cancel.'
            : 'Reason for rejecting (optional). Press Enter to continue, Escape to cancel.',
      });
      if (comment === undefined) {
        return;
      }
      if (status === 'rejected') {
        const ok = await vscode.window.showWarningMessage(
          `Reject ${label}?`,
          { modal: true, detail: 'The deployment to this stage will not go ahead.' },
          'Reject',
        );
        if (ok !== 'Reject') {
          return;
        }
      }
      await progress(conn.client.updateApproval(approval.id, status, comment.trim() || undefined));
      vscode.window.setStatusBarMessage(`$(check) ${status === 'approved' ? 'Approved' : 'Rejected'} ${label}`, 5000);
      service.invalidate();
    } catch (e) {
      showError(`Could not ${verb.toLowerCase()} the approval`, e);
    }
  };

  const openInBrowser = async (arg?: unknown) => {
    const conn = requireConnection();
    const node = arg as ReleaseTreeNode | undefined;
    if (!conn || !node) {
      return;
    }
    const org = conn.remote.orgUrl;
    const project = conn.client.project;
    let url: string | undefined;
    switch (node.kind) {
      case 'definition':
        url = node.definition._links?.web?.href ?? definitionWebUrl(org, project, node.definition);
        break;
      case 'release':
      case 'stage':
      case 'stageApproval':
      case 'deployment':
        url = releaseWebUrl(org, project, node.release);
        break;
      case 'approval':
        if (node.approval.release) {
          url = releaseWebUrl(org, project, node.approval.release);
        }
        break;
    }
    if (url) {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }
  };

  /** Opens the release of a tree node, or one picked from a release pipeline. */
  const openRelease = async (arg?: unknown) => {
    const conn = requireConnection();
    if (!conn) {
      return;
    }
    const node = arg as ReleaseTreeNode | undefined;
    try {
      switch (node?.kind) {
        case 'release':
        case 'stage':
        case 'stageApproval':
        case 'deployment':
          return await panels.open(node.release.id, node.release.name);
        case 'approval':
          if (node.approval.release) {
            return await panels.open(node.approval.release.id, node.approval.release.name);
          }
          return;
      }
      const definition = node?.kind === 'definition' ? node.definition : await pickDefinition();
      if (!definition) {
        return;
      }
      const releases = await progress(service.getReleases(definition.id));
      if (releases.length === 0) {
        void vscode.window.showInformationMessage(`${definition.name} has no releases yet.`);
        return;
      }
      const pick = await vscode.window.showQuickPick(
        releases.map((release) => ({
          label: release.name,
          description: release.status === 'active' ? stageProgress(release) : release.status,
          detail: [release.createdBy?.displayName, relativeTime(release.createdOn)].filter(Boolean).join(' · ') || undefined,
          release,
        })),
        { title: `Open a release of ${definition.name}`, placeHolder: 'Select a release', matchOnDescription: true },
      );
      if (pick) {
        await panels.open(pick.release.id, pick.release.name);
      }
    } catch (e) {
      showError('Could not open the release', e);
    }
  };

  const logs = new ReleaseLogProvider(connections);

  const openLogs = async (arg?: unknown) => {
    const stage = stageFrom(arg);
    if (stage) {
      await logs.pickAndOpen(stage.release, stage.env);
    }
  };

  /** The release behind a tree node or view. */
  const releaseOf = (arg: unknown): Release | undefined => {
    const node = arg as ReleaseTreeNode | undefined;
    switch (node?.kind) {
      case 'release':
      case 'stage':
      case 'stageApproval':
      case 'deployment':
        return node.release;
      default:
        return undefined;
    }
  };

  const abandon = async (arg?: unknown) => {
    const conn = requireConnection();
    const release = releaseOf(arg);
    if (!conn || !release) {
      return;
    }
    if (release.status !== 'active') {
      void vscode.window.showInformationMessage(`${release.name} is ${release.status === 'abandoned' ? 'already abandoned' : 'not active'}.`);
      return;
    }
    const comment = await vscode.window.showInputBox({
      title: `Abandon ${release.name}`,
      prompt: 'Reason (optional). Press Enter to continue, Escape to cancel.',
    });
    if (comment === undefined) {
      return;
    }
    const ok = await vscode.window.showWarningMessage(
      `Abandon ${release.name} of ${release.releaseDefinition.name}?`,
      {
        modal: true,
        detail: 'Deployments in progress are canceled, pending approvals are dropped, and the release can no longer be deployed.',
      },
      'Abandon Release',
    );
    if (ok !== 'Abandon Release') {
      return;
    }
    try {
      await progress(conn.client.abandonRelease(release.id, comment.trim() || undefined));
      vscode.window.setStatusBarMessage(`$(circle-slash) Abandoned ${release.name}`, 5000);
      service.invalidate();
    } catch (e) {
      showError(`Could not abandon ${release.name}`, e);
    }
  };

  context.subscriptions.push(
    service,
    panels,
    logs,
    vscode.workspace.registerTextDocumentContentProvider(RELEASE_LOG_SCHEME, logs),
    vscode.commands.registerCommand('adoWorkbench.releases.openLogs', openLogs),
    vscode.commands.registerCommand('adoWorkbench.releases.abandon', abandon),
    tree,
    view,
    view.onDidChangeVisibility((e) => service.setVisible(e.visible)),
    vscode.commands.registerCommand('adoWorkbench.releases.refresh', () => service.refresh(true)),
    vscode.commands.registerCommand('adoWorkbench.releases.create', createRelease),
    vscode.commands.registerCommand('adoWorkbench.releases.deploy', deployStage),
    vscode.commands.registerCommand('adoWorkbench.releases.cancel', cancelStage),
    vscode.commands.registerCommand('adoWorkbench.releases.approve', decide('approved')),
    vscode.commands.registerCommand('adoWorkbench.releases.reject', decide('rejected')),
    vscode.commands.registerCommand('adoWorkbench.releases.openInBrowser', openInBrowser),
    vscode.commands.registerCommand('adoWorkbench.releases.open', openRelease),
  );
  return { service, view };
}

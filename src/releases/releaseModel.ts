/**
 * Pure helpers for classic releases: stage status, which actions a stage
 * allows, stages that deploy automatically, and the definition folder tree.
 * No vscode dependency, so they are unit tested.
 */
import {
  Build,
  EnvironmentStatus,
  Release,
  ReleaseApproval,
  ReleaseArtifact,
  ReleaseDefinition,
  ReleaseDefinitionEnvironment,
  ReleaseEnvironment,
} from '../api/types';
import { PaletteKey } from '../util/adoTheme';

export type StageKind =
  | 'notStarted'
  | 'queued'
  | 'scheduled'
  | 'inProgress'
  | 'preApproval'
  | 'postApproval'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'rejected'
  | 'canceled';

/** Icon, color, label and a one-character symbol (for one-line summaries) per stage state. */
export const STAGE_ICON: Record<StageKind, { icon: string; color: PaletteKey; label: string; symbol: string }> = {
  notStarted: { icon: 'circle-large-outline', color: 'neutral', label: 'Not deployed', symbol: '○' },
  queued: { icon: 'clock', color: 'neutral', label: 'Queued', symbol: '◷' },
  scheduled: { icon: 'calendar', color: 'running', label: 'Scheduled', symbol: '◷' },
  inProgress: { icon: 'sync~spin', color: 'running', label: 'Deploying', symbol: '⟳' },
  preApproval: { icon: 'sign-in', color: 'attention', label: 'Pre-deployment approval pending', symbol: '⏸' },
  postApproval: { icon: 'sign-out', color: 'attention', label: 'Post-deployment approval pending', symbol: '⏸' },
  succeeded: { icon: 'pass-filled', color: 'succeeded', label: 'Succeeded', symbol: '✓' },
  partial: { icon: 'warning', color: 'warning', label: 'Partially succeeded', symbol: '◐' },
  failed: { icon: 'error', color: 'failed', label: 'Failed', symbol: '✗' },
  rejected: { icon: 'circle-slash', color: 'failed', label: 'Rejected', symbol: '✗' },
  canceled: { icon: 'circle-slash', color: 'neutral', label: 'Canceled', symbol: '⊘' },
};

/** Stage statuses during which a deployment is under way or about to start. */
const ACTIVE: ReadonlySet<EnvironmentStatus> = new Set<EnvironmentStatus>(['inProgress', 'queued', 'scheduled']);

// ------------------------------------------------------------- approvals

export type ApprovalPhase = 'pre' | 'post';

export const APPROVAL_PHASE: Record<ApprovalPhase, { label: string; short: string; icon: string; explain: (stage: string) => string }> = {
  pre: {
    label: 'Pre-deployment approval',
    short: 'Before deployment',
    icon: 'sign-in',
    explain: (stage) => `Must be approved before the deployment to ${stage} starts.`,
  },
  post: {
    label: 'Post-deployment approval',
    short: 'After deployment',
    icon: 'sign-out',
    explain: (stage) => `Must be approved after ${stage} has been deployed, before the release moves on to the next stage.`,
  },
};

export function approvalPhase(a: Pick<ReleaseApproval, 'approvalType'>): ApprovalPhase {
  return a.approvalType === 'postDeploy' ? 'post' : 'pre';
}

/** Icon color and label for an approval's status. */
export function approvalStatus(a: Pick<ReleaseApproval, 'status'>): { color: PaletteKey; label: string; icon?: string } {
  switch (a.status) {
    case 'pending':
      return { color: 'attention', label: 'Pending' };
    case 'approved':
      return { color: 'succeeded', label: 'Approved', icon: 'pass-filled' };
    case 'rejected':
      return { color: 'failed', label: 'Rejected', icon: 'error' };
    case 'reassigned':
      return { color: 'neutral', label: 'Reassigned' };
    case 'canceled':
      return { color: 'neutral', label: 'Canceled', icon: 'circle-slash' };
    case 'skipped':
      return { color: 'neutral', label: 'Skipped', icon: 'debug-step-over' };
    default:
      return { color: 'neutral', label: 'Unknown' };
  }
}

/**
 * Manual approvals of one phase for the stage's latest deployment attempt,
 * in approver order. Automated approvals (stages with no approvers) are left out.
 */
export function stageApprovals(env: ReleaseEnvironment, phase: ApprovalPhase): ReleaseApproval[] {
  const list = (phase === 'pre' ? env.preDeployApprovals : env.postDeployApprovals) ?? [];
  const manual = list.filter((a) => !a.isAutomated);
  const attempts = manual.map((a) => a.attempt ?? 0);
  const latest = attempts.length ? Math.max(...attempts) : 0;
  return manual.filter((a) => (a.attempt ?? 0) === latest).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || a.id - b.id);
}

export function pendingApprovals(env: ReleaseEnvironment): ReleaseApproval[] {
  return [...(env.preDeployApprovals ?? []), ...(env.postDeployApprovals ?? [])].filter(
    (a) => a.status === 'pending' && !a.isAutomated,
  );
}

/** The latest deployment attempt of a stage, if any. */
export function lastAttempt(env: ReleaseEnvironment) {
  const steps = env.deploySteps ?? [];
  return steps.reduce<(typeof steps)[number] | undefined>(
    (latest, s) => (!latest || (s.attempt ?? s.id ?? 0) >= (latest.attempt ?? latest.id ?? 0) ? s : latest),
    undefined,
  );
}

/** The deployment itself, ignoring approvals. */
export function deploymentKind(env: ReleaseEnvironment): StageKind {
  switch (env.status) {
    case 'inProgress':
      return 'inProgress';
    case 'queued':
      return 'queued';
    case 'scheduled':
      return 'scheduled';
    case 'succeeded':
      return 'succeeded';
    case 'partiallySucceeded':
      return 'partial';
    case 'canceled':
      return 'canceled';
    case 'rejected':
      // "rejected" covers both failed deployments and rejected approvals
      return lastAttempt(env)?.status === 'failed' ? 'failed' : 'rejected';
    default:
      return 'notStarted';
  }
}

/** The stage as a whole: a pending approval wins, since that is what the stage waits for. */
export function stageKind(env: ReleaseEnvironment): StageKind {
  const pending = pendingApprovals(env);
  if (pending.some((a) => approvalPhase(a) === 'pre')) {
    return 'preApproval';
  }
  if (pending.length > 0) {
    return 'postApproval';
  }
  return deploymentKind(env);
}

export function isActiveStage(env: ReleaseEnvironment): boolean {
  return ACTIVE.has(env.status);
}

/** A release is still moving if any stage is deploying, queued or scheduled. */
export function isActiveRelease(release: Release): boolean {
  return (release.environments ?? []).some(isActiveStage);
}

export interface StageActions {
  deploy: boolean;
  cancel: boolean;
}

/** What can be done to a stage: deploy (or redeploy) when idle, cancel while deploying. */
export function stageActions(release: Release, env: ReleaseEnvironment): StageActions {
  if (release.status !== 'active') {
    return { deploy: false, cancel: false };
  }
  const active = isActiveStage(env);
  return {
    deploy: !active && pendingApprovals(env).length === 0,
    cancel: active,
  };
}

export function sortedStages(release: Release): ReleaseEnvironment[] {
  return [...(release.environments ?? [])].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
}

/** One-line summary of where a release is: the furthest stage that has been touched. */
export function releaseSummary(release: Release): { kind: StageKind | 'abandoned' | 'draft'; text: string } {
  if (release.status === 'abandoned') {
    return { kind: 'abandoned', text: 'Abandoned' };
  }
  if (release.status === 'draft') {
    return { kind: 'draft', text: 'Draft' };
  }
  const stages = sortedStages(release);
  const waiting = stages.find((s) => pendingApprovals(s).length > 0);
  if (waiting) {
    const kind = stageKind(waiting);
    return { kind, text: `${STAGE_ICON[kind].label}: ${waiting.name}` };
  }
  const active = stages.find(isActiveStage);
  if (active) {
    const kind = stageKind(active);
    return { kind, text: `${STAGE_ICON[kind].label}: ${active.name}` };
  }
  const touched = stages.filter((s) => s.status !== 'notStarted' && s.status !== 'undefined');
  const last = touched.at(-1);
  if (!last) {
    return { kind: 'notStarted', text: 'Not deployed' };
  }
  const kind = stageKind(last);
  return { kind, text: `${STAGE_ICON[kind].label}: ${last.name}` };
}

/** The stages of a release as a one-line pipeline: "✓ Dev › ⟳ QA › ○ Prod". */
export function stageProgress(release: Release): string {
  return sortedStages(release)
    .map((s) => `${STAGE_ICON[stageKind(s)].symbol} ${s.name}`)
    .join('  ›  ');
}

// ---------------------------------------------------------------- triggers

export type StageTrigger =
  | { kind: 'automatic' }
  | { kind: 'afterStage'; after: string[] }
  | { kind: 'manual' };

/** How a stage of a release pipeline starts: on release creation, after other stages, or by hand. */
export function stageTrigger(env: ReleaseDefinitionEnvironment): StageTrigger {
  const conditions = env.conditions ?? [];
  if (conditions.some((c) => c.conditionType === 'event' && c.name === 'ReleaseStarted')) {
    return { kind: 'automatic' };
  }
  const after = conditions.filter((c) => c.conditionType === 'environmentState').map((c) => c.name);
  if (after.length) {
    return { kind: 'afterStage', after };
  }
  return { kind: 'manual' };
}

export function triggerLabel(trigger: StageTrigger): string {
  switch (trigger.kind) {
    case 'automatic':
      return 'Starts automatically when the release is created';
    case 'afterStage':
      return `Starts after ${trigger.after.join(' and ')}`;
    case 'manual':
      return 'Manual only';
  }
}

export function definitionStages(definition: ReleaseDefinition): ReleaseDefinitionEnvironment[] {
  return [...(definition.environments ?? [])].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
}

/** Stages that start deploying as soon as a release is created ("After release" trigger). */
export function autoDeployedStages(definition: ReleaseDefinition): ReleaseDefinitionEnvironment[] {
  return definitionStages(definition).filter((e) => stageTrigger(e).kind === 'automatic');
}

/** Names of auto-deployed stages the user unticked, for ReleaseStartMetadata.manualEnvironments. */
export function manualEnvironments(definition: ReleaseDefinition, keepAutomatic: ReadonlyArray<string>): string[] {
  const keep = new Set(keepAutomatic);
  return autoDeployedStages(definition)
    .map((e) => e.name)
    .filter((name) => !keep.has(name));
}

export interface StagePlan {
  /** Automatic stages left ticked: they start on their own. */
  automatic: string[];
  /** Automatic stages unticked: sent as manualEnvironments so they wait. */
  manual: string[];
  /** Non-automatic stages ticked: deployed right after the release is created. */
  deployNow: string[];
  /** Stages that keep their own trigger (after another stage) or stay manual. */
  untouched: string[];
}

/**
 * What creating a release does, given the stages the user ticked ("deploy
 * now"). Ticked stages start right away (automatic ones on their own, others
 * by a deploy request after creation); unticked automatic stages are held back.
 */
export function planStages(definition: ReleaseDefinition, ticked: ReadonlyArray<string>): StagePlan {
  const pick = new Set(ticked);
  const plan: StagePlan = { automatic: [], manual: [], deployNow: [], untouched: [] };
  for (const env of definitionStages(definition)) {
    const auto = stageTrigger(env).kind === 'automatic';
    if (auto) {
      (pick.has(env.name) ? plan.automatic : plan.manual).push(env.name);
    } else {
      (pick.has(env.name) ? plan.deployNow : plan.untouched).push(env.name);
    }
  }
  return plan;
}

/** A Build artifact's pipeline and project, so its versions can be listed from the Build API. */
export function buildArtifactSource(artifact: ReleaseArtifact): { definitionId: number; project?: string } | undefined {
  if (artifact.type !== 'Build') {
    return undefined;
  }
  const id = Number(artifact.definitionReference?.definition?.id);
  if (!Number.isInteger(id) || id <= 0) {
    return undefined;
  }
  return { definitionId: id, project: artifact.definitionReference?.project?.id || undefined };
}

/** The instanceReference that pins a Build artifact to one run. */
export function buildVersion(build: Pick<Build, 'id' | 'buildNumber' | 'sourceBranch'>) {
  return { id: String(build.id), name: build.buildNumber, sourceBranch: build.sourceBranch };
}

// -------------------------------------------------------------- folders

/** Normalizes a release definition folder path to `\a\b` form; the root is `\`. */
export function normalizeFolder(path: string | undefined): string {
  const parts = (path ?? '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? `\\${parts.join('\\')}` : '\\';
}

export interface FolderContents {
  folders: { name: string; path: string }[];
  definitions: ReleaseDefinition[];
}

/** Sub-folders and definitions directly inside `folder`, each sorted by name. */
export function folderContents(definitions: ReleaseDefinition[], folder: string): FolderContents {
  // Folder paths are case-insensitive in Azure DevOps.
  const base = normalizeFolder(folder);
  const prefix = base === '\\' ? '\\' : `${base}\\`;
  const folders = new Map<string, string>();
  const direct: ReleaseDefinition[] = [];
  for (const d of definitions) {
    const path = normalizeFolder(d.path);
    if (path.toLowerCase() === base.toLowerCase()) {
      direct.push(d);
    } else if (path.toLowerCase().startsWith(prefix.toLowerCase())) {
      const name = path.slice(prefix.length).split('\\')[0];
      const key = name.toLowerCase();
      if (!folders.has(key)) {
        folders.set(key, name);
      }
    }
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  return {
    folders: [...folders.values()].sort(byName).map((name) => ({ name, path: `${prefix}${name}` })),
    definitions: direct.sort((a, b) => byName(a.name, b.name)),
  };
}

// --------------------------------------------------------------- links

export function releaseWebUrl(orgUrl: string, project: string, release: Pick<Release, 'id' | '_links'>): string {
  return (
    release._links?.web?.href ??
    `${orgUrl.replace(/\/+$/, '')}/${encodeURIComponent(project)}/_releaseProgress?releaseId=${release.id}&_a=release-pipeline-progress`
  );
}

export function definitionWebUrl(orgUrl: string, project: string, definition: Pick<ReleaseDefinition, 'id'>): string {
  return `${orgUrl.replace(/\/+$/, '')}/${encodeURIComponent(project)}/_release?definitionId=${definition.id}&view=mine&_a=releases`;
}

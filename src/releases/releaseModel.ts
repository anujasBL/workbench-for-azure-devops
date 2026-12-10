/**
 * Pure helpers for classic releases: stage status, which actions a stage
 * allows, stages that deploy automatically, and the definition folder tree.
 * No vscode dependency, so they are unit tested.
 */
import {
  Build,
  EnvironmentStatus,
  GateStatus,
  ReleaseTask,
  Release,
  ReleaseApproval,
  ReleaseArtifact,
  ReleaseDefinition,
  ReleaseDefinitionEnvironment,
  ReleaseEnvironment,
} from '../api/types';
import { relativeTime } from '../pipelines/pipelineModel';
import { PaletteKey } from '../util/adoTheme';

export type StageKind =
  | 'notStarted'
  | 'queued'
  | 'scheduled'
  | 'inProgress'
  | 'preApproval'
  | 'postApproval'
  | 'gates'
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
  gates: { icon: 'watch', color: 'running', label: 'Evaluating gates', symbol: '⟳' },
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

/** The stage as a whole: a pending approval wins, since that is what the stage waits for, then gates being evaluated. */
export function stageKind(env: ReleaseEnvironment): StageKind {
  const pending = pendingApprovals(env);
  if (pending.some((a) => approvalPhase(a) === 'pre')) {
    return 'preApproval';
  }
  if (pending.length > 0) {
    return 'postApproval';
  }
  if (gatesEvaluating(env)) {
    return 'gates';
  }
  return deploymentKind(env);
}

// ------------------------------------------------------------------- gates

const EVALUATING: ReadonlySet<GateStatus | undefined> = new Set<GateStatus | undefined>(['pending', 'inProgress']);

/** Gates of the latest deployment attempt are being evaluated, before or after the deployment. */
export function gatesEvaluating(env: ReleaseEnvironment): boolean {
  const attempt = lastAttempt(env);
  return EVALUATING.has(attempt?.preDeploymentGates?.status) || EVALUATING.has(attempt?.postDeploymentGates?.status);
}

export interface StageGates {
  /** Names of the enabled gates, from the stage's configuration. */
  names: string[];
  /** Status in the latest deployment attempt; undefined before they have run. */
  status?: GateStatus;
  startedOn?: string;
  succeedingSince?: string;
  ignored: string[];
}

/** A stage's pre- or post-deployment gates, or undefined when it has none. */
export function stageGates(env: ReleaseEnvironment, phase: ApprovalPhase): StageGates | undefined {
  const snapshot = phase === 'pre' ? env.preDeploymentGatesSnapshot : env.postDeploymentGatesSnapshot;
  const names = (snapshot?.gates ?? [])
    .flatMap((g) => g.tasks ?? [])
    .filter((t) => t.enabled !== false && t.name)
    .map((t) => t.name as string);
  const attempt = lastAttempt(env);
  const run = phase === 'pre' ? attempt?.preDeploymentGates : attempt?.postDeploymentGates;
  const status = run?.status && run.status !== 'none' ? run.status : undefined;
  if (!(snapshot?.gatesOptions?.isEnabled && names.length) && !status) {
    return undefined;
  }
  return {
    names,
    status,
    startedOn: run?.startedOn,
    succeedingSince: run?.succeedingSince,
    ignored: (run?.ignoredGates ?? []).map((g) => g.name).filter((n): n is string => !!n),
  };
}

export function gatesLabel(g: StageGates): string {
  switch (g.status) {
    case 'pending':
    case 'inProgress':
      return 'Evaluating gates';
    case 'succeeded':
      return 'Gates succeeded';
    case 'failed':
      return 'Gates failed';
    case 'canceled':
      return 'Gates canceled';
    default:
      return `${g.names.length} gate${g.names.length === 1 ? '' : 's'}`;
  }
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

// ---------------------------------------------------------- release view

/** A stage placed on the release view's graph: a column per step of the chain, a row per branch. */
export interface StageNode {
  env: ReleaseEnvironment;
  row: number;
  col: number;
  /** Ids of the stages this one starts after. */
  after: number[];
  /** Starts as soon as the release is created. */
  fromRelease: boolean;
}

/**
 * Lays the stages out the way Azure DevOps draws them: a stage's column is
 * how many stages come before it, a chain stays on its row, and each extra
 * branch gets the next free row under it. Cycles (which Azure DevOps does not
 * allow) cannot loop forever.
 */
export function stageGraph(release: Release): StageNode[] {
  const stages = sortedStages(release);
  const byName = new Map(stages.map((s) => [s.name.toLowerCase(), s.id]));
  const preds = new Map<number, number[]>();
  const children = new Map<number, ReleaseEnvironment[]>();
  for (const s of stages) {
    const ids = (s.conditions ?? [])
      .filter((c) => c.conditionType === 'environmentState')
      .map((c) => byName.get(c.name.toLowerCase()))
      .filter((id): id is number => id !== undefined && id !== s.id);
    const unique = [...new Set(ids)];
    preds.set(s.id, unique);
    for (const p of unique) {
      children.set(p, [...(children.get(p) ?? []), s]);
    }
  }

  const depth = new Map<number, number>();
  const visiting = new Set<number>();
  const depthOf = (id: number): number => {
    const known = depth.get(id);
    if (known !== undefined) {
      return known;
    }
    if (visiting.has(id)) {
      return 0;
    }
    visiting.add(id);
    const d = Math.max(-1, ...(preds.get(id) ?? []).map(depthOf)) + 1;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };

  const rows = new Map<number, number>();
  const taken = new Set<string>();
  let nextRow = 0;
  const place = (s: ReleaseEnvironment, preferred: number | undefined): void => {
    if (rows.has(s.id)) {
      return;
    }
    const col = depthOf(s.id);
    const row = preferred !== undefined && !taken.has(`${preferred}:${col}`) ? preferred : nextRow++;
    rows.set(s.id, row);
    taken.add(`${row}:${col}`);
    (children.get(s.id) ?? []).forEach((c, i) => place(c, i === 0 ? row : undefined));
  };
  stages.filter((s) => (preds.get(s.id) ?? []).length === 0).forEach((s) => place(s, undefined));
  stages.forEach((s) => place(s, undefined)); // stages only reachable through a cycle

  return stages.map((env) => ({
    env,
    row: rows.get(env.id) ?? 0,
    col: depthOf(env.id),
    after: preds.get(env.id) ?? [],
    fromRelease: (env.conditions ?? []).some((c) => c.conditionType === 'event' && c.name === 'ReleaseStarted'),
  }));
}

/** "Manually triggered", "Continuous deployment", … for a release's reason. */
export function releaseReasonLabel(reason: string | undefined): string {
  switch (reason) {
    case 'manual':
      return 'Manually triggered';
    case 'continuousIntegration':
      return 'Continuous deployment';
    case 'schedule':
      return 'Scheduled';
    case 'pullRequest':
      return 'Pull request';
    default:
      return 'Created';
  }
}

/** How long something has been waiting: "for 17 hours". */
export function waitingFor(iso: string | undefined, now = Date.now()): string {
  const t = Date.parse(iso ?? '');
  if (Number.isNaN(t)) {
    return '';
  }
  const minutes = Math.max(0, Math.floor((now - t) / 60000));
  const plural = (n: number, unit: string) => `for ${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 1) {
    return 'for less than a minute';
  }
  if (minutes < 60) {
    return plural(minutes, 'minute');
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    return plural(hours, 'hour');
  }
  return plural(Math.floor(hours / 24), 'day');
}

/** A pre- or post-deployment conditions circle: its color, a label, and the approvals and gates behind it. */
export interface GateState {
  tone: PaletteKey;
  label: string;
  approvals: ReleaseApproval[];
  gates?: StageGates;
}

export function gateState(env: ReleaseEnvironment, phase: ApprovalPhase): GateState {
  const approvals = stageApprovals(env, phase);
  const gates = stageGates(env, phase);
  const base: Pick<GateState, 'approvals' | 'gates'> = gates ? { approvals, gates } : { approvals };
  if (approvals.some((a) => a.status === 'pending')) {
    return { ...base, tone: 'attention', label: 'Approval pending' };
  }
  if (approvals.some((a) => a.status === 'rejected')) {
    return { ...base, tone: 'failed', label: 'Rejected' };
  }
  if (gates?.status === 'pending' || gates?.status === 'inProgress') {
    return { ...base, tone: 'running', label: 'Evaluating gates' };
  }
  if (gates?.status === 'failed') {
    return { ...base, tone: 'failed', label: 'Gates failed' };
  }
  if (approvals.length === 0) {
    if (gates?.status === 'succeeded') {
      return { ...base, tone: 'succeeded', label: 'Gates succeeded' };
    }
    return { ...base, tone: 'neutral', label: gates ? gatesLabel(gates) : 'No approvers' };
  }
  if (approvals.every((a) => a.status === 'approved' || a.status === 'skipped')) {
    return { ...base, tone: 'succeeded', label: 'Approved' };
  }
  return { ...base, tone: 'neutral', label: approvalStatus(approvals[0]).label };
}

/** Short trigger text for a stage that has not deployed yet. */
export function stageTriggerShort(env: ReleaseEnvironment): string {
  const trigger = stageTrigger(env);
  switch (trigger.kind) {
    case 'automatic':
      return 'Deploys after release creation';
    case 'afterStage':
      return `Deploys after ${trigger.after.join(', ')}`;
    case 'manual':
      return 'Manual deployment';
  }
}

/** The one or two lines under a stage's status on its card. */
export function stageLines(env: ReleaseEnvironment, now = Date.now()): string[] {
  const pending = pendingApprovals(env);
  if (pending.length) {
    const who = [...new Set(pending.map((a) => a.approver?.displayName).filter((n): n is string => !!n))];
    const since = pending
      .map((a) => a.createdOn)
      .filter((d): d is string => !!d)
      .sort()[0];
    return [who.length ? `On ${who.join(', ')}` : 'Waiting for approval', waitingFor(since, now)].filter(Boolean);
  }
  const attempt = lastAttempt(env);
  const by = attempt?.requestedFor?.displayName ?? attempt?.requestedBy?.displayName;
  if (gatesEvaluating(env)) {
    const evaluating = [stageGates(env, 'pre'), stageGates(env, 'post')].find((g) => g?.status === 'pending' || g?.status === 'inProgress');
    const count = evaluating?.names.length ?? 0;
    return [
      count ? `${count} gate${count === 1 ? '' : 's'}: ${evaluating?.names.join(', ')}` : 'Checking gates',
      evaluating?.succeedingSince ? `Succeeding since ${relativeTime(evaluating.succeedingSince, now)}` : `Started ${relativeTime(evaluating?.startedOn, now)}`,
    ].filter((s) => s && !/ $/.test(s));
  }
  switch (deploymentKind(env)) {
    case 'notStarted':
      return [stageTriggerShort(env)];
    case 'scheduled':
      return [env.scheduledDeploymentTime ? `At ${new Date(env.scheduledDeploymentTime).toLocaleString()}` : 'Scheduled'];
    case 'inProgress':
    case 'queued':
      return [by ? `For ${by}` : '', attempt?.queuedOn ? `Started ${relativeTime(attempt.queuedOn, now)}` : ''].filter(Boolean);
    default:
      return [relativeTime(attempt?.lastModifiedOn ?? attempt?.queuedOn, now), by ? `By ${by}` : ''].filter(Boolean);
  }
}

export interface ArtifactSummary {
  alias: string;
  type: string;
  primary: boolean;
  /** Build number or other version name. */
  version?: string;
  branch?: string;
  /** The version's page (a build's results), only when it is an https URL. */
  url?: string;
}

export function artifactSummary(artifact: ReleaseArtifact): ArtifactSummary {
  const ref = artifact.definitionReference ?? {};
  const branch = ref.branch?.name ?? ref.branch?.id;
  const url = ref.artifactSourceVersionUrl?.id;
  return {
    alias: artifact.alias,
    type: artifact.type,
    primary: !!artifact.isPrimary,
    version: ref.version?.name ?? ref.version?.id,
    branch: branch ? branch.replace(/^refs\/heads\//, '') : undefined,
    url: url && /^https:\/\//i.test(url) ? url : undefined,
  };
}

// --------------------------------------------------------------- variables

export interface VariableRow {
  name: string;
  /** The value, or undefined for a secret. */
  value?: string;
  secret: boolean;
}

export interface VariableSection {
  title: string;
  /** "Release", "Stage" or "Variable group", for grouping. */
  kind: 'release' | 'stage' | 'group';
  rows: VariableRow[];
}

function rowsOf(vars: Record<string, { value?: string; isSecret?: boolean } | undefined> | undefined): VariableRow[] {
  return Object.entries(vars ?? {})
    .map(([name, v]) => ({ name, value: v?.isSecret ? undefined : (v?.value ?? ''), secret: !!v?.isSecret }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The variables a release was created with, as the web's Variables tab shows
 * them: release variables, then each stage's, then linked variable groups.
 * Secrets never have a value (the service does not return them).
 */
export function releaseVariables(release: Release): VariableSection[] {
  const sections: VariableSection[] = [];
  const add = (title: string, kind: VariableSection['kind'], rows: VariableRow[]) => {
    if (rows.length) {
      sections.push({ title, kind, rows });
    }
  };
  add('Release', 'release', rowsOf(release.variables));
  for (const env of sortedStages(release)) {
    add(env.name, 'stage', rowsOf(env.variables));
  }
  const groups = new Map<number, { name: string; vars: VariableRow[]; scope: string[] }>();
  const addGroups = (list: Release['variableGroups'], scope: string) => {
    for (const g of list ?? []) {
      const known = groups.get(g.id);
      if (known) {
        known.scope.push(scope);
      } else {
        groups.set(g.id, { name: g.name, vars: rowsOf(g.variables), scope: [scope] });
      }
    }
  };
  addGroups(release.variableGroups, 'Release');
  for (const env of sortedStages(release)) {
    addGroups(env.variableGroups, env.name);
  }
  for (const g of groups.values()) {
    add(`${g.name} (${g.scope.join(', ')})`, 'group', g.vars);
  }
  return sections;
}

// ----------------------------------------------------------------- history

export interface HistoryEvent {
  when: string;
  text: string;
  who?: string;
  tone: PaletteKey;
  detail?: string;
}

const ATTEMPT_RESULT: Record<string, { text: string; tone: PaletteKey } | undefined> = {
  succeeded: { text: 'deployed', tone: 'succeeded' },
  partiallySucceeded: { text: 'partially deployed', tone: 'warning' },
  failed: { text: 'deployment failed', tone: 'failed' },
};

/**
 * What happened to a release, newest first, from its own record: creation,
 * deployment requests and results, approvals and gates, and abandonment.
 * Edits to the release's definition snapshot are not part of this.
 */
export function releaseHistory(release: Release): HistoryEvent[] {
  const events: HistoryEvent[] = [];
  events.push({
    when: release.createdOn,
    text: `Release created (${releaseReasonLabel(release.reason).toLowerCase()})`,
    who: release.createdBy?.displayName,
    tone: 'running',
    detail: release.description || undefined,
  });
  for (const env of sortedStages(release)) {
    for (const step of env.deploySteps ?? []) {
      const attempt = step.attempt && step.attempt > 1 ? ` (attempt ${step.attempt})` : '';
      if (step.queuedOn) {
        events.push({
          when: step.queuedOn,
          text: `${env.name}: deployment requested${attempt}`,
          who: step.requestedFor?.displayName ?? step.requestedBy?.displayName,
          tone: 'neutral',
        });
      }
      const result = step.status ? ATTEMPT_RESULT[step.status] : undefined;
      if (result && step.lastModifiedOn) {
        events.push({ when: step.lastModifiedOn, text: `${env.name}: ${result.text}${attempt}`, tone: result.tone });
      }
      for (const [gates, label] of [
        [step.preDeploymentGates, 'pre-deployment gates'],
        [step.postDeploymentGates, 'post-deployment gates'],
      ] as const) {
        if (gates?.status === 'succeeded' || gates?.status === 'failed' || gates?.status === 'canceled') {
          events.push({
            when: gates.lastModifiedOn ?? gates.stabilizationCompletedOn ?? step.lastModifiedOn ?? '',
            text: `${env.name}: ${label} ${gates.status}`,
            tone: gates.status === 'succeeded' ? 'succeeded' : gates.status === 'failed' ? 'failed' : 'neutral',
          });
        }
        for (const ignored of gates?.ignoredGates ?? []) {
          if (ignored.lastModifiedOn) {
            events.push({ when: ignored.lastModifiedOn, text: `${env.name}: gate "${ignored.name ?? '?'}" ignored`, tone: 'warning' });
          }
        }
      }
    }
    for (const a of [...(env.preDeployApprovals ?? []), ...(env.postDeployApprovals ?? [])]) {
      if (a.isAutomated) {
        continue;
      }
      const phase = APPROVAL_PHASE[approvalPhase(a)].label.toLowerCase();
      if (a.status === 'pending') {
        events.push({ when: a.createdOn ?? '', text: `${env.name}: waiting for ${phase}`, who: a.approver?.displayName, tone: 'attention' });
      } else if (a.status === 'approved' || a.status === 'rejected' || a.status === 'reassigned' || a.status === 'canceled' || a.status === 'skipped') {
        events.push({
          when: a.modifiedOn ?? a.createdOn ?? '',
          text: `${env.name}: ${phase} ${a.status}`,
          who: (a.approvedBy ?? a.approver)?.displayName,
          tone: approvalStatus(a).color,
          detail: a.comments || undefined,
        });
      }
    }
  }
  if (release.status === 'abandoned' && release.modifiedOn) {
    events.push({ when: release.modifiedOn, text: 'Release abandoned', who: release.modifiedBy?.displayName, tone: 'neutral' });
  }
  return events.filter((e) => !Number.isNaN(Date.parse(e.when))).sort((a, b) => Date.parse(b.when) - Date.parse(a.when));
}

// -------------------------------------------------------------------- logs

export interface DeployTask {
  phaseId: number;
  phaseName: string;
  jobName?: string;
  task: ReleaseTask;
}

/** The tasks of a stage's latest deployment, in order, with their phase and job; tasks without a phase id are left out. */
export function deploymentTasks(env: ReleaseEnvironment): DeployTask[] {
  const attempt = lastAttempt(env);
  const out: DeployTask[] = [];
  const phases = [...(attempt?.releaseDeployPhases ?? [])].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  for (const phase of phases) {
    if (typeof phase.id !== 'number') {
      continue;
    }
    for (const job of phase.deploymentJobs ?? []) {
      const tasks = [...(job.tasks ?? [])].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
      for (const task of tasks) {
        out.push({ phaseId: phase.id, phaseName: phase.name ?? 'Phase', jobName: job.job?.name, task });
      }
    }
  }
  return out;
}

/** Palette color for a release task's status. */
export function taskTone(status: ReleaseTask['status']): PaletteKey {
  switch (status) {
    case 'succeeded':
    case 'success':
      return 'succeeded';
    case 'failed':
    case 'failure':
      return 'failed';
    case 'partiallySucceeded':
      return 'warning';
    case 'inProgress':
      return 'running';
    default:
      return 'neutral';
  }
}

// --------------------------------------------------------------- links

/** A stage's deployment logs on the web. */
export function stageLogsUrl(orgUrl: string, project: string, releaseId: number, environmentId: number): string {
  return `${orgUrl.replace(/\/+$/, '')}/${encodeURIComponent(project)}/_releaseProgress?_a=release-environment-logs&releaseId=${releaseId}&environmentId=${environmentId}`;
}

export function releaseWebUrl(orgUrl: string, project: string, release: Pick<Release, 'id' | '_links'>): string {
  return (
    release._links?.web?.href ??
    `${orgUrl.replace(/\/+$/, '')}/${encodeURIComponent(project)}/_releaseProgress?releaseId=${release.id}&_a=release-pipeline-progress`
  );
}

export function definitionWebUrl(orgUrl: string, project: string, definition: Pick<ReleaseDefinition, 'id'>): string {
  return `${orgUrl.replace(/\/+$/, '')}/${encodeURIComponent(project)}/_release?definitionId=${definition.id}&view=mine&_a=releases`;
}

/**
 * Pure helpers for the run view and for running YAML pipelines: a run's
 * stages with their jobs, approvals and checks; runtime parameters read from
 * the pipeline's YAML; the stages of an expanded pipeline; settable variables.
 * No vscode dependency, so they are unit tested.
 */
import { parse, stringify } from 'yaml';
import { BuildArtifact, BuildDefinition, PipelineApproval, TimelineRecord } from '../api/types';
import { recordStatusKind, StatusKind } from './pipelineModel';

// ------------------------------------------------------------------ stages

export interface RunStage {
  /** The Stage record, or a stand-in for pipelines without stages. */
  record: TimelineRecord;
  /** What the Stages API calls the stage (its YAML name); undefined for the stand-in. */
  refName?: string;
  jobs: TimelineRecord[];
  /** Approval ids: the ids of the stage's Checkpoint.Approval records. */
  approvalIds: string[];
  /** Other checks on the stage (business hours, Azure Function, …). */
  checks: TimelineRecord[];
  /** The stage's Checkpoint record, while checks are being evaluated or once they have been. */
  checkpoint?: TimelineRecord;
}

const byOrder = (a: TimelineRecord, b: TimelineRecord) =>
  (a.order ?? 0) - (b.order ?? 0) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.name.localeCompare(b.name);

/**
 * Groups a run's timeline into stages. Jobs sit under phases under stages;
 * approvals and checks sit under a Checkpoint record under the stage (the
 * record types are what the service returns; the reference docs do not list them).
 */
export function runStages(records: TimelineRecord[]): RunStage[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const type = (r: TimelineRecord) => r.type.toLowerCase();
  /** The stage a record belongs to, by walking up its parents. */
  const stageOf = (r: TimelineRecord): string | undefined => {
    const seen = new Set<string>();
    let current: TimelineRecord | undefined = r;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (type(current) === 'stage') {
        return current.id;
      }
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return undefined;
  };

  const stages = records.filter((r) => type(r) === 'stage').sort(byOrder);
  if (stages.length === 0) {
    const jobs = records.filter((r) => type(r) === 'job').sort(byOrder);
    if (jobs.length === 0) {
      return [];
    }
    const state = jobs.some((j) => j.state === 'inProgress')
      ? 'inProgress'
      : jobs.every((j) => j.state === 'completed')
        ? 'completed'
        : 'pending';
    const worst = (['failed', 'canceled', 'succeededWithIssues', 'succeeded', 'skipped'] as const).find((res) =>
      jobs.some((j) => j.result === res),
    );
    return [
      {
        record: { id: '__jobs__', type: 'Stage', name: 'Jobs', state, result: state === 'completed' ? (worst ?? null) : null },
        jobs,
        approvalIds: [],
        checks: [],
      },
    ];
  }

  return stages.map((stage) => {
    const inStage = records.filter((r) => r.id !== stage.id && stageOf(r) === stage.id);
    const checkpoint = inStage.filter((r) => type(r) === 'checkpoint').sort(byOrder)[0];
    const checkRecords = inStage.filter((r) => type(r).startsWith('checkpoint.'));
    return {
      record: stage,
      refName: stage.identifier ?? stage.name,
      jobs: inStage.filter((r) => type(r) === 'job').sort(byOrder),
      approvalIds: checkRecords.filter((r) => type(r) === 'checkpoint.approval').map((r) => r.id),
      checks: checkRecords.filter((r) => type(r) !== 'checkpoint.approval').sort(byOrder),
      checkpoint,
    };
  });
}

export type RunStageKind = StatusKind | 'waiting';

/** A stage's status; a stage held by a pending approval or check is "waiting". */
export function runStageKind(stage: RunStage, approvals: PipelineApproval[]): RunStageKind {
  const pending = approvals.some((a) => stage.approvalIds.includes(a.id) && a.status === 'pending');
  const checking = stage.checkpoint?.state === 'inProgress' || stage.checks.some((c) => c.state === 'inProgress');
  if (pending || (checking && stage.record.state !== 'completed')) {
    return 'waiting';
  }
  return recordStatusKind(stage.record);
}

/** How a finished stage can be re-run: its failed jobs, all of its jobs, or not at all. */
export function stageRerunOptions(stage: RunStage): { failedJobs: boolean; allJobs: boolean } {
  if (!stage.refName || stage.record.state !== 'completed' || stage.record.result === 'skipped') {
    return { failedJobs: false, allJobs: false };
  }
  const failed = stage.record.result !== 'succeeded';
  return { failedJobs: failed, allJobs: true };
}

/** Approvers a pending approval is waiting on, by name. */
export function waitingOn(approval: PipelineApproval): string[] {
  const steps = (approval.steps ?? []).filter((s) => s.status === 'pending' || s.status === 'uninitiated' || !s.status);
  const sorted = approval.executionOrder === 'inSequence' ? [...steps].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).slice(0, 1) : steps;
  return [...new Set(sorted.map((s) => s.assignedApprover?.displayName).filter((n): n is string => !!n))];
}

/** Who approved or rejected, with their comments, for a finished approval. */
export function approvalOutcome(approval: PipelineApproval): string {
  const acted = (approval.steps ?? []).filter((s) => s.status === 'approved' || s.status === 'rejected');
  return acted
    .map((s) => `${s.status === 'approved' ? 'Approved' : 'Rejected'} by ${(s.actualApprover ?? s.assignedApprover)?.displayName ?? 'someone'}${s.comment ? `: “${s.comment}”` : ''}`)
    .join('\n');
}

// --------------------------------------------------------------- artifacts

/** Size of an artifact in bytes when the service reports it (pipeline artifacts do, as a property). */
export function artifactSize(a: BuildArtifact): number | undefined {
  const raw = a.resource?.properties?.artifactsize;
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function formatBytes(n: number | undefined): string {
  if (n === undefined) {
    return '';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** A safe file name for a downloaded artifact. */
export function artifactFileName(name: string): string {
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/^\.+/, '').trim() || 'artifact';
  return `${safe}.zip`;
}

// -------------------------------------------------------------- parameters

export type ParameterType = 'string' | 'number' | 'boolean' | 'object' | 'step' | 'stepList' | 'job' | 'jobList' | 'deployment' | 'deploymentList' | 'stage' | 'stageList' | string;

export interface PipelineParameter {
  name: string;
  displayName?: string;
  type: ParameterType;
  default?: unknown;
  /** Allowed values, when the parameter restricts them. */
  values?: unknown[];
}

/** True for parameter types entered as one line of text; the others are YAML structures. */
export function isScalarType(type: ParameterType): boolean {
  return type === 'string' || type === 'number' || type === 'boolean';
}

/**
 * Runtime parameters declared at the top of a pipeline's YAML file, in
 * order. Both forms are read: the list form (name, displayName, type,
 * default, values) and the older map form (name: default).
 */
export function parseParameters(yamlText: string): PipelineParameter[] {
  let doc: unknown;
  try {
    doc = parse(yamlText);
  } catch {
    return [];
  }
  const params = (doc as { parameters?: unknown } | null)?.parameters;
  if (Array.isArray(params)) {
    return params
      .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof (p as { name?: unknown }).name === 'string')
      .map((p) => ({
        name: p.name as string,
        displayName: typeof p.displayName === 'string' ? p.displayName : undefined,
        type: typeof p.type === 'string' ? p.type : 'string',
        default: p.default,
        values: Array.isArray(p.values) ? p.values : undefined,
      }));
  }
  if (params && typeof params === 'object') {
    return Object.entries(params as Record<string, unknown>).map(([name, value]) => ({
      name,
      type: typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : typeof value === 'object' && value !== null ? 'object' : 'string',
      default: value,
    }));
  }
  return [];
}

/** A parameter value as text: scalars as they are, structures as one-line YAML. */
export function formatParameter(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return stringify(value, { collectionStyle: 'flow' }).trim();
}

/** Turns typed text into a parameter value, or explains why it is not valid. */
export function coerceParameter(p: PipelineParameter, text: string): { value: unknown } | { error: string } {
  const trimmed = text.trim();
  let value: unknown;
  switch (p.type) {
    case 'boolean':
      if (!/^(true|false)$/i.test(trimmed)) {
        return { error: 'Enter true or false' };
      }
      value = trimmed.toLowerCase() === 'true';
      break;
    case 'number': {
      const n = Number(trimmed);
      if (!trimmed || !Number.isFinite(n)) {
        return { error: 'Enter a number' };
      }
      value = n;
      break;
    }
    case 'string':
      value = text;
      break;
    default:
      try {
        value = parse(trimmed);
      } catch (e) {
        return { error: `Not valid YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` };
      }
  }
  if (p.values?.length && !p.values.some((v) => String(v) === String(value))) {
    return { error: `Must be one of: ${p.values.map(String).join(', ')}` };
  }
  return { value };
}

/** Values for templateParameters: only the parameters the user changed, as the service expects them (strings for scalars). */
export function templateParameters(params: PipelineParameter[], chosen: Map<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of params) {
    if (!chosen.has(p.name)) {
      continue;
    }
    const value = chosen.get(p.name);
    out[p.name] = isScalarType(p.type) ? String(value) : stringify(value).trim();
  }
  return out;
}

// ----------------------------------------------------------------- stages

export interface YamlStage {
  name: string;
  displayName?: string;
}

/** Stages of an expanded (final) pipeline YAML, in order; empty for single-stage pipelines. */
export function yamlStages(finalYaml: string | undefined): YamlStage[] {
  if (!finalYaml) {
    return [];
  }
  let doc: unknown;
  try {
    doc = parse(finalYaml);
  } catch {
    return [];
  }
  const stages = (doc as { stages?: unknown } | null)?.stages;
  if (!Array.isArray(stages)) {
    return [];
  }
  return stages
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && typeof (s as { stage?: unknown }).stage === 'string')
    .map((s) => ({ name: s.stage as string, displayName: typeof s.displayName === 'string' ? s.displayName : undefined }));
}

// --------------------------------------------------------------- variables

/** Pipeline variables that may be set when queuing ("Let users override this value when running this pipeline"). */
export function settableVariables(definition: Pick<BuildDefinition, 'variables'>): Array<{ name: string; value: string; isSecret: boolean }> {
  return Object.entries(definition.variables ?? {})
    .filter(([, v]) => v?.allowOverride)
    .map(([name, v]) => ({ name, value: v?.isSecret ? '' : (v?.value ?? ''), isSecret: !!v?.isSecret }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** True for YAML pipelines (process type 2), which the Runs API can start with parameters. */
export function isYamlPipeline(definition: Pick<BuildDefinition, 'process'>): boolean {
  return definition.process?.type === 2 && !!definition.process.yamlFilename;
}

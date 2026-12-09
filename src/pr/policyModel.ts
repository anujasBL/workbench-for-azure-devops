/**
 * Pure helpers that turn branch policy evaluations into readable checks and
 * explain what stops a pull request from completing. No vscode dependency.
 */
import { GitPullRequest, PolicyEvaluationRecord } from '../api/types';
import { PaletteKey } from '../util/adoTheme';

/** Well-known policy type ids (the same in every organization). */
export const POLICY_TYPE = {
  build: '0609b952-1397-4640-95ec-e00a01b2c241',
  minimumReviewers: 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd',
  requiredReviewers: 'fd2167ab-b0be-447a-8ec8-39368250530e',
  comments: 'c6a1889d-b943-4856-b76f-9e46bb6b0df2',
  workItemLinking: '40e92b44-2fe1-4dd6-b3d8-74a9c21d0c6e',
  mergeStrategy: 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab',
  status: 'cbdc66da-9728-4af8-aada-9a5a32e4a226',
} as const;

export type PolicyKind = keyof typeof POLICY_TYPE | 'other';

export type CheckState = 'passed' | 'failed' | 'running' | 'queued' | 'expired' | 'broken';

export interface PolicyCheck {
  id: string;
  kind: PolicyKind;
  name: string;
  /** What the state means for this policy, e.g. "Build failed" or "Not run yet". */
  detail: string;
  state: CheckState;
  /** Required (blocking) policies must pass before the pull request can complete. */
  required: boolean;
  buildId?: number;
}

export const CHECK_STATE: Record<CheckState, { key: PaletteKey; icon: string; symbol: string; label: string }> = {
  passed: { key: 'succeeded', icon: 'pass-filled', symbol: '✓', label: 'Passed' },
  failed: { key: 'failed', icon: 'error', symbol: '✗', label: 'Failed' },
  running: { key: 'running', icon: 'sync~spin', symbol: '⟳', label: 'Running' },
  queued: { key: 'neutral', icon: 'clock', symbol: '◷', label: 'Waiting' },
  expired: { key: 'warning', icon: 'warning', symbol: '!', label: 'Expired' },
  broken: { key: 'failed', icon: 'error', symbol: '✗', label: 'Broken' },
};

function policyKind(type: { id?: string; displayName?: string }): PolicyKind {
  const id = (type.id ?? '').toLowerCase();
  for (const [kind, typeId] of Object.entries(POLICY_TYPE)) {
    if (typeId === id) {
      return kind as PolicyKind;
    }
  }
  // Fall back on the display name in case an id ever differs.
  switch ((type.displayName ?? '').toLowerCase()) {
    case 'build':
      return 'build';
    case 'minimum number of reviewers':
      return 'minimumReviewers';
    case 'required reviewers':
      return 'requiredReviewers';
    case 'comment requirements':
      return 'comments';
    case 'work item linking':
      return 'workItemLinking';
    case 'require a merge strategy':
      return 'mergeStrategy';
    case 'status':
      return 'status';
    default:
      return 'other';
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function checkName(kind: PolicyKind, record: PolicyEvaluationRecord): string {
  const settings = record.configuration.settings ?? {};
  const context = record.context ?? {};
  switch (kind) {
    case 'build': {
      const name = str(settings.displayName) ?? str(context.buildDefinitionName);
      return name ? `Build: ${name}` : 'Build validation';
    }
    case 'minimumReviewers': {
      const n = num(settings.minimumApproverCount) ?? 1;
      return `At least ${n} reviewer${n === 1 ? '' : 's'} must approve`;
    }
    case 'requiredReviewers':
      return str(settings.message) ?? 'Required reviewers must approve';
    case 'comments':
      return 'All comments must be resolved';
    case 'workItemLinking':
      return 'Work items must be linked';
    case 'mergeStrategy':
      return 'Allowed merge types';
    case 'status': {
      const name = str(settings.defaultDisplayName) ?? [str(settings.statusGenre), str(settings.statusName)].filter(Boolean).join('/');
      return name ? `Status: ${name}` : 'Status check';
    }
    default:
      return record.configuration.type.displayName ?? 'Policy';
  }
}

function checkState(kind: PolicyKind, record: PolicyEvaluationRecord): CheckState | undefined {
  const context = record.context ?? {};
  if (kind === 'build' && context.isExpired === true) {
    return 'expired';
  }
  switch (record.status) {
    case 'approved':
      return 'passed';
    case 'rejected':
      return 'failed';
    case 'running':
      return 'running';
    case 'queued':
      return 'queued';
    case 'broken':
      return 'broken';
    default:
      return undefined; // notApplicable or missing
  }
}

function checkDetail(kind: PolicyKind, state: CheckState, record: PolicyEvaluationRecord): string {
  const hasBuild = num(record.context?.buildId) !== undefined;
  if (kind === 'build') {
    switch (state) {
      case 'passed':
        return 'Build succeeded';
      case 'failed':
        return 'Build failed';
      case 'running':
        return 'Build in progress';
      case 'expired':
        return 'Build expired: the target branch changed. Queue it again.';
      case 'queued':
        return hasBuild ? 'Build queued' : 'Build not run yet. Queue it from the browser if it is manual.';
      case 'broken':
        return 'Policy is misconfigured';
    }
  }
  if (kind === 'comments' && state === 'failed') {
    return 'Some comments are still active';
  }
  if ((kind === 'minimumReviewers' || kind === 'requiredReviewers') && state !== 'passed') {
    return state === 'failed' ? 'Not enough approvals, or someone rejected' : 'Waiting for approval';
  }
  if (kind === 'workItemLinking' && state === 'failed') {
    return 'No work item is linked';
  }
  if (state === 'queued') {
    return 'Waiting';
  }
  return CHECK_STATE[state].label;
}

/**
 * Checks for every policy that applies to the pull request, required ones
 * first, problems before passes.
 */
export function policyChecks(records: readonly PolicyEvaluationRecord[]): PolicyCheck[] {
  const checks: PolicyCheck[] = [];
  for (const r of records) {
    const cfg = r.configuration;
    if (!cfg || cfg.isDeleted || cfg.isEnabled === false) {
      continue;
    }
    const kind = policyKind(cfg.type ?? {});
    const state = checkState(kind, r);
    if (!state) {
      continue;
    }
    checks.push({
      id: r.evaluationId,
      kind,
      name: checkName(kind, r),
      detail: checkDetail(kind, state, r),
      state,
      required: cfg.isBlocking !== false,
      buildId: kind === 'build' ? num(r.context?.buildId) : undefined,
    });
  }
  const order: Record<CheckState, number> = { failed: 0, broken: 0, expired: 1, queued: 2, running: 3, passed: 4 };
  return checks.sort(
    (a, b) => Number(b.required) - Number(a.required) || order[a.state] - order[b.state] || a.name.localeCompare(b.name),
  );
}

export interface ChecksSummary {
  requiredTotal: number;
  requiredPassed: number;
  optionalTotal: number;
  /** Required checks that have not passed. */
  blocking: PolicyCheck[];
  running: boolean;
}

export function summarizeChecks(checks: readonly PolicyCheck[]): ChecksSummary {
  const required = checks.filter((c) => c.required);
  return {
    requiredTotal: required.length,
    requiredPassed: required.filter((c) => c.state === 'passed').length,
    optionalTotal: checks.length - required.length,
    blocking: required.filter((c) => c.state !== 'passed'),
    running: checks.some((c) => c.state === 'running' || c.state === 'queued'),
  };
}

/**
 * Plain-language reasons the pull request cannot be completed now. Empty
 * means it can. `checks` undefined means policies could not be read.
 */
export function completionBlockers(
  pr: GitPullRequest,
  checks: readonly PolicyCheck[] | undefined,
  options: { includePolicies?: boolean } = {},
): string[] {
  const includePolicies = options.includePolicies ?? true;
  if (pr.status !== 'active') {
    return [`The pull request is ${pr.status}.`];
  }
  const reasons: string[] = [];
  if (pr.isDraft) {
    reasons.push('It is a draft. Publish it first.');
  }
  if (pr.mergeStatus === 'conflicts') {
    reasons.push('It has merge conflicts with the target branch.');
  } else if (pr.mergeStatus === 'failure') {
    reasons.push('Azure DevOps could not test-merge it.');
  }
  for (const c of includePolicies ? checks ?? [] : []) {
    if (c.required && c.state !== 'passed') {
      reasons.push(`${c.name}: ${c.detail}.`);
    }
  }
  // A reviewer marked required must approve even without a reviewer policy.
  if (!checks?.some((c) => c.kind === 'requiredReviewers')) {
    for (const r of pr.reviewers ?? []) {
      if (r.isRequired && r.vote < 5) {
        reasons.push(`${r.displayName} is a required reviewer and has not approved.`);
      }
    }
  }
  return reasons.map((r) => r.replace(/\.\.$/, '.'));
}

/** One-line status of the checks, e.g. "2 of 3 required checks passed". */
export function checksHeadline(summary: ChecksSummary, blockers: readonly string[]): { text: string; key: PaletteKey } {
  if (blockers.length === 0) {
    return { text: 'Ready to complete', key: 'succeeded' };
  }
  if (summary.requiredTotal && summary.blocking.length) {
    const failing = summary.blocking.some((c) => c.state === 'failed' || c.state === 'broken');
    return {
      text: `${summary.requiredPassed} of ${summary.requiredTotal} required checks passed`,
      key: failing ? 'failed' : summary.running ? 'running' : 'warning',
    };
  }
  return { text: blockers.length === 1 ? 'Cannot complete yet' : `${blockers.length} things block completion`, key: 'warning' };
}

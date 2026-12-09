import * as assert from 'assert';
import { GitPullRequest, PolicyEvaluationRecord } from '../../src/api/types';
import { checksHeadline, completionBlockers, POLICY_TYPE, policyChecks, summarizeChecks } from '../../src/pr/policyModel';

function record(
  type: string,
  status: PolicyEvaluationRecord['status'],
  extra: { blocking?: boolean; settings?: Record<string, unknown>; context?: Record<string, unknown>; enabled?: boolean; name?: string } = {},
): PolicyEvaluationRecord {
  return {
    evaluationId: `${type}-${status}-${Math.random()}`,
    status,
    configuration: {
      id: 1,
      isBlocking: extra.blocking ?? true,
      isEnabled: extra.enabled ?? true,
      settings: extra.settings,
      type: { id: type, displayName: extra.name },
    },
    context: extra.context,
  };
}

function pr(over: Partial<GitPullRequest> = {}): GitPullRequest {
  return {
    pullRequestId: 1,
    title: 't',
    status: 'active',
    createdBy: { id: 'a', displayName: 'A' },
    creationDate: '2026-01-01',
    sourceRefName: 'refs/heads/x',
    targetRefName: 'refs/heads/main',
    reviewers: [],
    repository: { id: 'r', name: 'r', project: { id: 'p', name: 'p' } },
    ...over,
  };
}

describe('policyModel', () => {
  it('names checks from policy settings and context', () => {
    const checks = policyChecks([
      record(POLICY_TYPE.build, 'approved', { settings: { displayName: 'CI' } }),
      record(POLICY_TYPE.build, 'approved', { context: { buildDefinitionName: 'Nightly' } }),
      record(POLICY_TYPE.minimumReviewers, 'approved', { settings: { minimumApproverCount: 2 } }),
      record(POLICY_TYPE.comments, 'approved'),
      record(POLICY_TYPE.workItemLinking, 'approved'),
      record(POLICY_TYPE.status, 'approved', { settings: { statusGenre: 'sonar', statusName: 'quality' } }),
      record('unknown-id', 'approved', { name: 'Custom gate' }),
    ]);
    assert.deepStrictEqual(
      checks.map((c) => c.name).sort(),
      [
        'All comments must be resolved',
        'At least 2 reviewers must approve',
        'Build: CI',
        'Build: Nightly',
        'Custom gate',
        'Status: sonar/quality',
        'Work items must be linked',
      ],
    );
  });

  it('recognizes policy types by display name when the id is unknown', () => {
    const [c] = policyChecks([record('other', 'rejected', { name: 'Comment requirements' })]);
    assert.strictEqual(c.kind, 'comments');
    assert.strictEqual(c.detail, 'Some comments are still active');
  });

  it('maps statuses and marks expired builds', () => {
    const checks = policyChecks([
      record(POLICY_TYPE.build, 'approved', { context: { isExpired: true, buildId: 77 } }),
      record(POLICY_TYPE.build, 'queued', { settings: { displayName: 'Manual' } }),
      record(POLICY_TYPE.build, 'running', { settings: { displayName: 'Running' }, context: { buildId: '78' } }),
    ]);
    const expired = checks.find((c) => c.buildId === 77)!;
    assert.strictEqual(expired.state, 'expired');
    assert.match(expired.detail, /expired/);
    const manual = checks.find((c) => c.name === 'Build: Manual')!;
    assert.strictEqual(manual.state, 'queued');
    assert.match(manual.detail, /not run yet/);
    assert.strictEqual(checks.find((c) => c.name === 'Build: Running')!.buildId, 78);
  });

  it('drops not applicable, disabled and deleted policies', () => {
    const deleted = record(POLICY_TYPE.comments, 'rejected');
    deleted.configuration.isDeleted = true;
    const checks = policyChecks([
      record(POLICY_TYPE.comments, 'notApplicable'),
      record(POLICY_TYPE.comments, 'rejected', { enabled: false }),
      deleted,
    ]);
    assert.strictEqual(checks.length, 0);
  });

  it('sorts required before optional and problems before passes', () => {
    const checks = policyChecks([
      record(POLICY_TYPE.comments, 'approved'),
      record(POLICY_TYPE.build, 'rejected', { blocking: false, settings: { displayName: 'Opt' } }),
      record(POLICY_TYPE.workItemLinking, 'rejected'),
    ]);
    assert.deepStrictEqual(
      checks.map((c) => [c.kind, c.required, c.state]),
      [
        ['workItemLinking', true, 'failed'],
        ['comments', true, 'passed'],
        ['build', false, 'failed'],
      ],
    );
  });

  it('summarizes required checks', () => {
    const s = summarizeChecks(
      policyChecks([
        record(POLICY_TYPE.comments, 'approved'),
        record(POLICY_TYPE.build, 'running', { settings: { displayName: 'CI' } }),
        record(POLICY_TYPE.status, 'rejected', { blocking: false }),
      ]),
    );
    assert.strictEqual(s.requiredTotal, 2);
    assert.strictEqual(s.requiredPassed, 1);
    assert.strictEqual(s.optionalTotal, 1);
    assert.strictEqual(s.blocking.length, 1);
    assert.ok(s.running);
  });

  it('explains what blocks completion', () => {
    const checks = policyChecks([
      record(POLICY_TYPE.build, 'rejected', { settings: { displayName: 'CI' } }),
      record(POLICY_TYPE.status, 'rejected', { blocking: false }),
    ]);
    const reasons = completionBlockers(pr({ isDraft: true, mergeStatus: 'conflicts' }), checks);
    assert.deepStrictEqual(reasons, [
      'It is a draft. Publish it first.',
      'It has merge conflicts with the target branch.',
      'Build: CI: Build failed.',
    ]);
  });

  it('counts required reviewers only when no required reviewer policy covers them', () => {
    const reviewers = [
      { id: 'r', displayName: 'Rae', vote: 0 as const, isRequired: true },
      { id: 's', displayName: 'Sam', vote: 10 as const, isRequired: true },
    ];
    assert.deepStrictEqual(completionBlockers(pr({ reviewers }), []), ['Rae is a required reviewer and has not approved.']);
    const policy = policyChecks([record(POLICY_TYPE.requiredReviewers, 'rejected')]);
    assert.deepStrictEqual(completionBlockers(pr({ reviewers }), policy), ['Required reviewers must approve: Not enough approvals, or someone rejected.']);
  });

  it('leaves policy reasons out on request and reports closed PRs', () => {
    const checks = policyChecks([record(POLICY_TYPE.comments, 'rejected')]);
    assert.deepStrictEqual(completionBlockers(pr(), checks, { includePolicies: false }), []);
    assert.deepStrictEqual(completionBlockers(pr({ status: 'completed' }), checks), ['The pull request is completed.']);
  });

  it('gives a headline', () => {
    const passing = policyChecks([record(POLICY_TYPE.comments, 'approved')]);
    assert.deepStrictEqual(checksHeadline(summarizeChecks(passing), []), { text: 'Ready to complete', key: 'succeeded' });
    const failing = policyChecks([record(POLICY_TYPE.comments, 'rejected'), record(POLICY_TYPE.workItemLinking, 'approved')]);
    assert.deepStrictEqual(checksHeadline(summarizeChecks(failing), ['x']), { text: '1 of 2 required checks passed', key: 'failed' });
    const running = policyChecks([record(POLICY_TYPE.build, 'running')]);
    assert.strictEqual(checksHeadline(summarizeChecks(running), ['x']).key, 'running');
    assert.deepStrictEqual(checksHeadline(summarizeChecks([]), ['draft']), { text: 'Cannot complete yet', key: 'warning' });
  });
});

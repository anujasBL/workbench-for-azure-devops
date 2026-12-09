import * as assert from 'assert';
import { Release, ReleaseDefinition, ReleaseEnvironment } from '../../src/api/types';
import {
  approvalPhase,
  approvalStatus,
  autoDeployedStages,
  deploymentKind,
  planStages,
  stageApprovals,
  stageProgress,
  stageTrigger,
  triggerLabel,
  buildArtifactSource,
  buildVersion,
  definitionWebUrl,
  folderContents,
  isActiveRelease,
  manualEnvironments,
  normalizeFolder,
  pendingApprovals,
  releaseSummary,
  releaseWebUrl,
  stageActions,
  stageKind,
} from '../../src/releases/releaseModel';

function env(name: string, status: ReleaseEnvironment['status'], extra: Partial<ReleaseEnvironment> = {}): ReleaseEnvironment {
  return { id: name.length, name, status, ...extra };
}

function release(environments: ReleaseEnvironment[], status: Release['status'] = 'active'): Release {
  return { id: 3, name: 'Release-3', status, createdOn: '2026-12-01T00:00:00Z', releaseDefinition: { id: 7, name: 'Web' }, environments };
}

describe('releaseModel', () => {
  describe('stageKind', () => {
    it('maps stage statuses', () => {
      assert.strictEqual(stageKind(env('Dev', 'succeeded')), 'succeeded');
      assert.strictEqual(stageKind(env('Dev', 'partiallySucceeded')), 'partial');
      assert.strictEqual(stageKind(env('Dev', 'inProgress')), 'inProgress');
      assert.strictEqual(stageKind(env('Dev', 'notStarted')), 'notStarted');
      assert.strictEqual(stageKind(env('Dev', 'undefined')), 'notStarted');
      assert.strictEqual(stageKind(env('Dev', 'canceled')), 'canceled');
    });

    it('tells a failed deployment from a rejected approval', () => {
      assert.strictEqual(stageKind(env('QA', 'rejected', { deploySteps: [{ attempt: 1, status: 'failed' }] })), 'failed');
      assert.strictEqual(stageKind(env('QA', 'rejected', { deploySteps: [{ attempt: 1, status: 'notDeployed' }] })), 'rejected');
      assert.strictEqual(
        stageKind(env('QA', 'rejected', { deploySteps: [{ attempt: 1, status: 'failed' }, { attempt: 2, status: 'succeeded' }] })),
        'rejected',
      );
    });

    it('shows a pending manual approval as awaiting approval, ignoring automated ones', () => {
      const pending = env('Prod', 'notStarted', {
        preDeployApprovals: [{ id: 1, status: 'pending', approver: { id: 'u', displayName: 'Ada' } }],
      });
      assert.strictEqual(stageKind(pending), 'preApproval');
      assert.strictEqual(pendingApprovals(pending).length, 1);
      const automated = env('Prod', 'inProgress', { preDeployApprovals: [{ id: 2, status: 'pending', isAutomated: true }] });
      assert.strictEqual(stageKind(automated), 'inProgress');
    });
  });

  describe('stageActions', () => {
    it('allows deploy when idle and cancel while deploying, queued or scheduled', () => {
      const r = release([]);
      assert.deepStrictEqual(stageActions(r, env('Dev', 'notStarted')), { deploy: true, cancel: false });
      assert.deepStrictEqual(stageActions(r, env('Dev', 'succeeded')), { deploy: true, cancel: false });
      assert.deepStrictEqual(stageActions(r, env('Dev', 'rejected')), { deploy: true, cancel: false });
      assert.deepStrictEqual(stageActions(r, env('Dev', 'inProgress')), { deploy: false, cancel: true });
      assert.deepStrictEqual(stageActions(r, env('Dev', 'queued')), { deploy: false, cancel: true });
      assert.deepStrictEqual(stageActions(r, env('Dev', 'scheduled')), { deploy: false, cancel: true });
    });

    it('does not deploy a stage that is waiting for approval', () => {
      const waiting = env('Prod', 'notStarted', { preDeployApprovals: [{ id: 1, status: 'pending' }] });
      assert.deepStrictEqual(stageActions(release([]), waiting), { deploy: false, cancel: false });
    });

    it('allows nothing on abandoned or draft releases', () => {
      assert.deepStrictEqual(stageActions(release([], 'abandoned'), env('Dev', 'notStarted')), { deploy: false, cancel: false });
      assert.deepStrictEqual(stageActions(release([], 'draft'), env('Dev', 'inProgress')), { deploy: false, cancel: false });
    });
  });

  describe('releaseSummary', () => {
    it('reports the stage being deployed first', () => {
      const r = release([env('Dev', 'succeeded', { rank: 1 }), env('QA', 'inProgress', { rank: 2 }), env('Prod', 'notStarted', { rank: 3 })]);
      assert.deepStrictEqual(releaseSummary(r), { kind: 'inProgress', text: 'Deploying: QA' });
      assert.ok(isActiveRelease(r));
    });

    it('otherwise reports the furthest stage that was touched, by rank', () => {
      const r = release([env('Prod', 'notStarted', { rank: 3 }), env('QA', 'succeeded', { rank: 2 }), env('Dev', 'succeeded', { rank: 1 })]);
      assert.deepStrictEqual(releaseSummary(r), { kind: 'succeeded', text: 'Succeeded: QA' });
      assert.ok(!isActiveRelease(r));
    });

    it('handles untouched, abandoned and draft releases', () => {
      assert.deepStrictEqual(releaseSummary(release([env('Dev', 'notStarted')])), { kind: 'notStarted', text: 'Not deployed' });
      assert.strictEqual(releaseSummary(release([], 'abandoned')).kind, 'abandoned');
      assert.strictEqual(releaseSummary(release([], 'draft')).kind, 'draft');
    });
  });

  describe('pre- and post-deployment approvals', () => {
    it('tells pre-deployment from post-deployment waits', () => {
      const post = env('QA', 'inProgress', {
        preDeployApprovals: [{ id: 1, status: 'approved', approvalType: 'preDeploy' }],
        postDeployApprovals: [{ id: 2, status: 'pending', approvalType: 'postDeploy' }],
      });
      assert.strictEqual(stageKind(post), 'postApproval');
      assert.strictEqual(deploymentKind(post), 'inProgress');
      const both = env('QA', 'notStarted', {
        preDeployApprovals: [{ id: 1, status: 'pending', approvalType: 'preDeploy' }],
        postDeployApprovals: [{ id: 2, status: 'pending', approvalType: 'postDeploy' }],
      });
      assert.strictEqual(stageKind(both), 'preApproval');
      assert.strictEqual(approvalPhase({ approvalType: 'postDeploy' }), 'post');
      assert.strictEqual(approvalPhase({ approvalType: 'preDeploy' }), 'pre');
    });

    it('lists manual approvals of the latest attempt in approver order', () => {
      const e = env('Prod', 'notStarted', {
        preDeployApprovals: [
          { id: 1, status: 'rejected', attempt: 1, rank: 1 },
          { id: 5, status: 'pending', attempt: 2, rank: 2 },
          { id: 4, status: 'approved', attempt: 2, rank: 1 },
          { id: 6, status: 'approved', attempt: 2, isAutomated: true },
        ],
      });
      assert.deepStrictEqual(
        stageApprovals(e, 'pre').map((a) => a.id),
        [4, 5],
      );
      assert.deepStrictEqual(stageApprovals(e, 'post'), []);
    });

    it('labels approval statuses', () => {
      assert.deepStrictEqual(approvalStatus({ status: 'pending' }), { color: 'attention', label: 'Pending' });
      assert.strictEqual(approvalStatus({ status: 'approved' }).color, 'succeeded');
      assert.strictEqual(approvalStatus({ status: 'rejected' }).color, 'failed');
      assert.strictEqual(approvalStatus({ status: 'skipped' }).label, 'Skipped');
    });
  });

  it('summarizes the stages of a release on one line', () => {
    const r = release([
      env('Prod', 'notStarted', { rank: 3, preDeployApprovals: [{ id: 1, status: 'pending' }] }),
      env('Dev', 'succeeded', { rank: 1 }),
      env('QA', 'inProgress', { rank: 2 }),
    ]);
    assert.strictEqual(stageProgress(r), '✓ Dev  ›  ⟳ QA  ›  ⏸ Prod');
    assert.deepStrictEqual(releaseSummary(r), { kind: 'preApproval', text: 'Pre-deployment approval pending: Prod' });
  });

  describe('stage triggers and the create-release plan', () => {
    const def: ReleaseDefinition = {
      id: 7,
      name: 'Web',
      environments: [
        { id: 3, name: 'Prod', rank: 3, conditions: [{ conditionType: 'environmentState', name: 'QA', value: '4' }] },
        { id: 1, name: 'Dev', rank: 1, conditions: [{ conditionType: 'event', name: 'ReleaseStarted' }] },
        { id: 2, name: 'QA', rank: 2, conditions: [{ conditionType: 'event', name: 'ReleaseStarted' }] },
        { id: 4, name: 'Hotfix', rank: 4, conditions: [] },
      ],
    };

    it('describes how each stage starts', () => {
      assert.deepStrictEqual(stageTrigger(def.environments![1]), { kind: 'automatic' });
      assert.deepStrictEqual(stageTrigger(def.environments![0]), { kind: 'afterStage', after: ['QA'] });
      assert.deepStrictEqual(stageTrigger(def.environments![3]), { kind: 'manual' });
      assert.strictEqual(triggerLabel({ kind: 'afterStage', after: ['QA', 'UAT'] }), 'Starts after QA and UAT');
      assert.strictEqual(triggerLabel({ kind: 'manual' }), 'Manual only');
    });

    it('keeps ticked automatic stages, holds back unticked ones and deploys other ticked stages', () => {
      assert.deepStrictEqual(planStages(def, ['Dev', 'Hotfix']), {
        automatic: ['Dev'],
        manual: ['QA'],
        deployNow: ['Hotfix'],
        untouched: ['Prod'],
      });
      assert.deepStrictEqual(planStages(def, ['Dev', 'QA']), {
        automatic: ['Dev', 'QA'],
        manual: [],
        deployNow: [],
        untouched: ['Prod', 'Hotfix'],
      });
      assert.deepStrictEqual(planStages(def, []).manual, ['Dev', 'QA']);
    });
  });

  describe('stages that deploy when a release is created', () => {
    const def: ReleaseDefinition = {
      id: 7,
      name: 'Web',
      environments: [
        { id: 3, name: 'Prod', rank: 3, conditions: [{ conditionType: 'environmentState', name: 'QA', value: '4' }] },
        { id: 1, name: 'Dev', rank: 1, conditions: [{ conditionType: 'event', name: 'ReleaseStarted' }] },
        { id: 2, name: 'QA', rank: 2, conditions: [{ conditionType: 'event', name: 'ReleaseStarted' }] },
        { id: 4, name: 'Manual', rank: 4, conditions: [] },
      ],
    };

    it('finds stages triggered by ReleaseStarted, in rank order', () => {
      assert.deepStrictEqual(
        autoDeployedStages(def).map((e) => e.name),
        ['Dev', 'QA'],
      );
    });

    it('turns unticked automatic stages into manualEnvironments', () => {
      assert.deepStrictEqual(manualEnvironments(def, ['Dev', 'QA']), []);
      assert.deepStrictEqual(manualEnvironments(def, ['Dev']), ['QA']);
      assert.deepStrictEqual(manualEnvironments(def, []), ['Dev', 'QA']);
    });
  });

  describe('artifacts', () => {
    it('finds the build pipeline behind a Build artifact', () => {
      assert.deepStrictEqual(
        buildArtifactSource({
          alias: '_Web-CI',
          type: 'Build',
          definitionReference: { definition: { id: '42', name: 'Web-CI' }, project: { id: 'p-guid', name: 'Other' } },
        }),
        { definitionId: 42, project: 'p-guid' },
      );
      assert.strictEqual(buildArtifactSource({ alias: 'repo', type: 'Git', definitionReference: { definition: { id: '1' } } }), undefined);
      assert.strictEqual(buildArtifactSource({ alias: 'x', type: 'Build', definitionReference: {} }), undefined);
    });

    it('pins a Build artifact to a run', () => {
      assert.deepStrictEqual(buildVersion({ id: 120, buildNumber: '20261208.2', sourceBranch: 'refs/heads/main' }), {
        id: '120',
        name: '20261208.2',
        sourceBranch: 'refs/heads/main',
      });
    });
  });

  describe('folders', () => {
    it('normalizes folder paths', () => {
      assert.strictEqual(normalizeFolder(undefined), '\\');
      assert.strictEqual(normalizeFolder('\\'), '\\');
      assert.strictEqual(normalizeFolder('\\Team\\Sub\\'), '\\Team\\Sub');
      assert.strictEqual(normalizeFolder('Team/Sub'), '\\Team\\Sub');
    });

    it('lists direct sub-folders and definitions of a folder', () => {
      const defs: ReleaseDefinition[] = [
        { id: 1, name: 'zeta', path: '\\' },
        { id: 2, name: 'Alpha', path: '\\' },
        { id: 3, name: 'Api', path: '\\Team' },
        { id: 4, name: 'Deep', path: '\\Team\\Sub' },
        { id: 5, name: 'Other', path: '\\Apps' },
        { id: 6, name: 'Case', path: '\\team\\sub' },
      ];
      const root = folderContents(defs, '\\');
      assert.deepStrictEqual(
        root.folders.map((f) => f.path),
        ['\\Apps', '\\Team'],
      );
      assert.deepStrictEqual(
        root.definitions.map((d) => d.name),
        ['Alpha', 'zeta'],
      );
      const team = folderContents(defs, '\\Team');
      assert.deepStrictEqual(
        team.folders.map((f) => f.name),
        ['Sub'],
      );
      assert.deepStrictEqual(
        team.definitions.map((d) => d.name),
        ['Api'],
      );
      assert.deepStrictEqual(
        folderContents(defs, '\\Team\\Sub').definitions.map((d) => d.name),
        ['Case', 'Deep'],
      );
    });
  });

  describe('web links', () => {
    it('prefers the API link and falls back to the release progress page', () => {
      assert.strictEqual(releaseWebUrl('https://dev.azure.com/contoso', 'P', { id: 3, _links: { web: { href: 'https://x/y' } } }), 'https://x/y');
      assert.strictEqual(
        releaseWebUrl('https://dev.azure.com/contoso', 'My Project', { id: 3 }),
        'https://dev.azure.com/contoso/My%20Project/_releaseProgress?releaseId=3&_a=release-pipeline-progress',
      );
      assert.ok(definitionWebUrl('https://dev.azure.com/contoso', 'P', { id: 7 }).includes('_release?definitionId=7'));
    });
  });
});

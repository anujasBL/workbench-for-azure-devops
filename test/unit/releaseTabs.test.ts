import * as assert from 'assert';
import { DeploymentAttempt, Release, ReleaseApproval, ReleaseEnvironment } from '../../src/api/types';
import {
  deploymentTasks,
  gateState,
  releaseHistory,
  releaseVariables,
  stageGates,
  stageKind,
  stageLines,
  taskTone,
} from '../../src/releases/releaseModel';

const who = (displayName: string) => ({ id: displayName.toLowerCase(), displayName });

function env(id: number, name: string, extra: Partial<ReleaseEnvironment> = {}): ReleaseEnvironment {
  return { id, name, status: 'notStarted', rank: id, ...extra };
}

function release(environments: ReleaseEnvironment[], extra: Partial<Release> = {}): Release {
  return {
    id: 12,
    name: 'Release-12',
    status: 'active',
    createdOn: '2026-12-09T10:00:00Z',
    createdBy: who('Ana'),
    reason: 'manual',
    releaseDefinition: { id: 4, name: 'Fabrikam Web' },
    environments,
    ...extra,
  };
}

const gatesSnapshot = { gatesOptions: { isEnabled: true }, gates: [{ tasks: [{ name: 'Query work items' }, { name: 'Disabled', enabled: false }, { name: 'Invoke REST API' }] }] };

function withGates(status: NonNullable<DeploymentAttempt['preDeploymentGates']>['status'], extra: Partial<ReleaseEnvironment> = {}): ReleaseEnvironment {
  return env(1, 'Prod', {
    status: 'inProgress',
    preDeploymentGatesSnapshot: gatesSnapshot,
    deploySteps: [{ id: 1, attempt: 1, preDeploymentGates: { status, startedOn: '2026-12-10T09:00:00Z', ignoredGates: [{ name: 'Invoke REST API' }] } }],
    ...extra,
  });
}

describe('release view: gates, variables, history and tasks', () => {
  describe('gates', () => {
    it('reads the enabled gates and the latest attempt status', () => {
      const g = stageGates(withGates('inProgress'), 'pre');
      assert.deepStrictEqual(g?.names, ['Query work items', 'Invoke REST API']);
      assert.strictEqual(g?.status, 'inProgress');
      assert.deepStrictEqual(g?.ignored, ['Invoke REST API']);
      assert.strictEqual(stageGates(withGates('inProgress'), 'post'), undefined);
    });

    it('is undefined for a stage without gates', () => {
      assert.strictEqual(stageGates(env(1, 'Dev'), 'pre'), undefined);
      assert.strictEqual(stageGates(env(1, 'Dev', { preDeploymentGatesSnapshot: { gatesOptions: { isEnabled: false }, gates: gatesSnapshot.gates } }), 'pre'), undefined);
    });

    it('makes evaluating gates the stage status, after pending approvals', () => {
      assert.strictEqual(stageKind(withGates('inProgress')), 'gates');
      assert.strictEqual(stageKind(withGates('succeeded')), 'inProgress');
      const pending: ReleaseApproval = { id: 9, status: 'pending', approvalType: 'preDeploy', attempt: 1, approver: who('Ben') };
      assert.strictEqual(stageKind(withGates('inProgress', { preDeployApprovals: [pending] })), 'preApproval');
    });

    it('shows the gate state beside approvals', () => {
      assert.deepStrictEqual(
        ['pending', 'inProgress', 'failed', 'succeeded'].map((s) => {
          const g = gateState(withGates(s as 'pending'), 'pre');
          return [g.tone, g.label];
        }),
        [
          ['running', 'Evaluating gates'],
          ['running', 'Evaluating gates'],
          ['failed', 'Gates failed'],
          ['succeeded', 'Gates succeeded'],
        ],
      );
      const notRun = gateState(env(1, 'Prod', { preDeploymentGatesSnapshot: gatesSnapshot }), 'pre');
      assert.deepStrictEqual([notRun.tone, notRun.label], ['neutral', '2 gates']);
      assert.strictEqual(gateState(env(1, 'Dev'), 'pre').label, 'No approvers');
    });

    it('says which gates are being evaluated on the card', () => {
      const lines = stageLines(withGates('inProgress'), Date.parse('2026-12-10T09:05:00Z'));
      assert.strictEqual(lines[0], '2 gates: Query work items, Invoke REST API');
      assert.match(lines[1], /^Started /);
    });
  });

  describe('releaseVariables', () => {
    it('lists release, stage and variable group variables, hiding secrets', () => {
      const r = release(
        [
          env(2, 'Prod', { variables: { region: { value: 'westus' } }, variableGroups: [{ id: 1, name: 'Shared', variables: { a: { value: '1' } } }] }),
          env(1, 'Dev', { variables: {} }),
        ],
        {
          variables: { zeta: { value: 'z' }, password: { value: 'leaked?', isSecret: true } },
          variableGroups: [{ id: 1, name: 'Shared', variables: { a: { value: '1' } } }],
        },
      );
      assert.deepStrictEqual(releaseVariables(r), [
        {
          title: 'Release',
          kind: 'release',
          rows: [
            { name: 'password', value: undefined, secret: true },
            { name: 'zeta', value: 'z', secret: false },
          ],
        },
        { title: 'Prod', kind: 'stage', rows: [{ name: 'region', value: 'westus', secret: false }] },
        { title: 'Shared (Release, Prod)', kind: 'group', rows: [{ name: 'a', value: '1', secret: false }] },
      ]);
    });

    it('is empty when there are no variables', () => {
      assert.deepStrictEqual(releaseVariables(release([env(1, 'Dev')])), []);
    });
  });

  describe('releaseHistory', () => {
    it('lists what happened, newest first', () => {
      const r = release(
        [
          env(1, 'Dev', {
            status: 'succeeded',
            deploySteps: [
              {
                id: 1,
                attempt: 1,
                status: 'succeeded',
                queuedOn: '2026-12-09T10:01:00Z',
                lastModifiedOn: '2026-12-09T10:05:00Z',
                requestedFor: who('Ana'),
                preDeploymentGates: { status: 'succeeded', lastModifiedOn: '2026-12-09T10:02:00Z' },
              },
            ],
            preDeployApprovals: [
              { id: 3, status: 'approved', approvalType: 'preDeploy', attempt: 1, approver: who('Team'), approvedBy: who('Ben'), modifiedOn: '2026-12-09T10:01:30Z', comments: 'go' },
              { id: 4, status: 'approved', approvalType: 'preDeploy', attempt: 1, isAutomated: true, modifiedOn: '2026-12-09T10:01:10Z' },
            ],
          }),
        ],
        { status: 'abandoned', modifiedOn: '2026-12-10T08:00:00Z', modifiedBy: who('Cy') },
      );
      const history = releaseHistory(r);
      assert.deepStrictEqual(
        history.map((e) => [e.when, e.text, e.who ?? '']),
        [
          ['2026-12-10T08:00:00Z', 'Release abandoned', 'Cy'],
          ['2026-12-09T10:05:00Z', 'Dev: deployed', ''],
          ['2026-12-09T10:02:00Z', 'Dev: pre-deployment gates succeeded', ''],
          ['2026-12-09T10:01:30Z', 'Dev: pre-deployment approval approved', 'Ben'],
          ['2026-12-09T10:01:00Z', 'Dev: deployment requested', 'Ana'],
          ['2026-12-09T10:00:00Z', 'Release created (manually triggered)', 'Ana'],
        ].map(([when, text, by]) => [when, text, by]),
      );
      assert.strictEqual(history.find((e) => e.who === 'Ben')?.detail, 'go');
    });
  });

  describe('deploymentTasks', () => {
    it('lists the latest attempt’s tasks in phase and task order, skipping phases without an id', () => {
      const e = env(1, 'Prod', {
        deploySteps: [
          { id: 1, attempt: 1, releaseDeployPhases: [{ id: 99, name: 'Old', rank: 1, deploymentJobs: [{ tasks: [{ id: 1, name: 'old' }] }] }] },
          {
            id: 2,
            attempt: 2,
            releaseDeployPhases: [
              { id: 21, name: 'Second', rank: 2, deploymentJobs: [{ job: { id: 1, name: 'Agent job' }, tasks: [{ id: 3, name: 'deploy', rank: 1 }] }] },
              { name: 'No id', rank: 0, deploymentJobs: [{ tasks: [{ id: 9, name: 'lost' }] }] },
              {
                id: 20,
                name: 'First',
                rank: 1,
                deploymentJobs: [{ tasks: [{ id: 2, name: 'b', rank: 2 }, { id: 1, name: 'a', rank: 1, status: 'failed' }] }],
              },
            ],
          },
        ],
      });
      assert.deepStrictEqual(
        deploymentTasks(e).map((t) => [t.phaseId, t.phaseName, t.jobName, t.task.name]),
        [
          [20, 'First', undefined, 'a'],
          [20, 'First', undefined, 'b'],
          [21, 'Second', 'Agent job', 'deploy'],
        ],
      );
      assert.deepStrictEqual(deploymentTasks(env(2, 'Dev')), []);
    });

    it('colors task statuses', () => {
      assert.strictEqual(taskTone('failed'), 'failed');
      assert.strictEqual(taskTone('succeeded'), 'succeeded');
      assert.strictEqual(taskTone('inProgress'), 'running');
      assert.strictEqual(taskTone(undefined), 'neutral');
    });
  });
});

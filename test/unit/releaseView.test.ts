import * as assert from 'assert';
import { Release, ReleaseApproval, ReleaseCondition, ReleaseEnvironment } from '../../src/api/types';
import {
  artifactSummary,
  gateState,
  releaseReasonLabel,
  stageGraph,
  stageLines,
  stageLogsUrl,
  waitingFor,
} from '../../src/releases/releaseModel';

const afterRelease: ReleaseCondition = { conditionType: 'event', name: 'ReleaseStarted' };
const after = (...names: string[]): ReleaseCondition[] => names.map((name) => ({ conditionType: 'environmentState', name, value: '4' }));

let nextId = 1;
function stage(name: string, conditions: ReleaseCondition[] = [], extra: Partial<ReleaseEnvironment> = {}): ReleaseEnvironment {
  const id = nextId++;
  return { id, name, status: 'notStarted', rank: id, conditions, ...extra };
}

function release(environments: ReleaseEnvironment[]): Release {
  return { id: 12, name: 'Release-12', status: 'active', createdOn: '2026-12-09T14:52:00Z', releaseDefinition: { id: 4, name: 'Fabrikam Web' }, environments };
}

function layout(r: Release): Record<string, [number, number]> {
  return Object.fromEntries(stageGraph(r).map((n) => [n.env.name, [n.row, n.col]]));
}

function approval(id: number, status: ReleaseApproval['status'], extra: Partial<ReleaseApproval> = {}): ReleaseApproval {
  return { id, status, approvalType: 'preDeploy', attempt: 1, approver: { id: 'g', displayName: '[Fabrikam]\\Fabrikam Team' }, ...extra };
}

describe('release view', () => {
  describe('stageGraph', () => {
    it('puts parallel chains that start with the release on their own rows', () => {
      const stages = [
        stage('App Dev', [afterRelease]),
        stage('Api Dev', [afterRelease]),
        stage('App Staging', after('App Dev')),
        stage('Api Staging', after('Api Dev')),
        stage('App RC', after('App Staging')),
        stage('Api RC', after('Api Staging')),
      ];
      assert.deepStrictEqual(layout(release(stages)), {
        'App Dev': [0, 0],
        'App Staging': [0, 1],
        'App RC': [0, 2],
        'Api Dev': [1, 0],
        'Api Staging': [1, 1],
        'Api RC': [1, 2],
      });
      const nodes = stageGraph(release(stages));
      assert.ok(nodes.find((n) => n.env.name === 'App Dev')?.fromRelease);
      assert.deepStrictEqual(nodes.find((n) => n.env.name === 'App RC')?.after, [stages[2].id]);
    });

    it('gives a second branch the row under its parent, before later chains', () => {
      const stages = [
        stage('Dev', [afterRelease]),
        stage('Docs', [afterRelease]),
        stage('QA', after('Dev')),
        stage('Perf', after('Dev')),
        stage('Prod', after('QA', 'Perf')),
      ];
      assert.deepStrictEqual(layout(release(stages)), {
        Dev: [0, 0],
        QA: [0, 1],
        Prod: [0, 2],
        Perf: [1, 1],
        Docs: [2, 0],
      });
    });

    it('places a stage after the longest chain before it', () => {
      const stages = [stage('A', [afterRelease]), stage('B', after('A')), stage('C', after('A', 'B'))];
      assert.deepStrictEqual(layout(release(stages)), { A: [0, 0], B: [0, 1], C: [0, 2] });
    });

    it('lays out manual stages, unknown stage names and cycles without failing', () => {
      const stages = [stage('Manual'), stage('Orphan', after('Gone')), stage('X', after('Y')), stage('Y', after('X'))];
      const nodes = stageGraph(release(stages));
      assert.strictEqual(nodes.length, 4);
      assert.ok(!nodes[0].fromRelease);
      assert.deepStrictEqual(nodes[1].after, []);
      const cells = new Set(nodes.map((n) => `${n.row}:${n.col}`));
      assert.strictEqual(cells.size, 4, 'no two stages share a cell');
    });

    it('matches stage names case-insensitively', () => {
      const stages = [stage('Dev', [afterRelease]), stage('QA', after('dev'))];
      assert.deepStrictEqual(layout(release(stages)), { Dev: [0, 0], QA: [0, 1] });
    });
  });

  describe('gateState', () => {
    it('reports no approvers when only automated approvals exist', () => {
      const env = stage('Dev', [], { preDeployApprovals: [approval(1, 'approved', { isAutomated: true })] });
      assert.deepStrictEqual(gateState(env, 'pre'), { tone: 'neutral', label: 'No approvers', approvals: [] });
    });

    it('is pending, rejected or approved from the latest attempt', () => {
      const pending = stage('Dev', [], { preDeployApprovals: [approval(1, 'approved'), approval(2, 'pending', { rank: 2 })] });
      assert.strictEqual(gateState(pending, 'pre').tone, 'attention');
      const rejected = stage('Dev', [], { postDeployApprovals: [approval(3, 'rejected', { approvalType: 'postDeploy' })] });
      assert.strictEqual(gateState(rejected, 'post').tone, 'failed');
      const retried = stage('Dev', [], { preDeployApprovals: [approval(4, 'rejected'), approval(5, 'approved', { attempt: 2 })] });
      assert.deepStrictEqual(
        { tone: gateState(retried, 'pre').tone, label: gateState(retried, 'pre').label },
        { tone: 'succeeded', label: 'Approved' },
      );
    });
  });

  describe('waitingFor', () => {
    const now = Date.parse('2026-12-10T08:00:00Z');
    it('says how long, in the largest sensible unit', () => {
      assert.strictEqual(waitingFor('2026-12-10T07:59:40Z', now), 'for less than a minute');
      assert.strictEqual(waitingFor('2026-12-10T07:59:00Z', now), 'for 1 minute');
      assert.strictEqual(waitingFor('2026-12-10T07:15:00Z', now), 'for 45 minutes');
      assert.strictEqual(waitingFor('2026-12-09T15:00:00Z', now), 'for 17 hours');
      assert.strictEqual(waitingFor('2026-12-07T08:00:00Z', now), 'for 3 days');
      assert.strictEqual(waitingFor(undefined, now), '');
    });
  });

  describe('stageLines', () => {
    const now = Date.parse('2026-12-10T08:00:00Z');
    it('names the approvers and how long the stage has waited', () => {
      const env = stage('Dev', [], { preDeployApprovals: [approval(1, 'pending', { createdOn: '2026-12-09T15:00:00Z' })] });
      assert.deepStrictEqual(stageLines(env, now), ['On [Fabrikam]\\Fabrikam Team', 'for 17 hours']);
    });

    it('shows the trigger of a stage that has not deployed', () => {
      assert.deepStrictEqual(stageLines(stage('Dev', [afterRelease]), now), ['Deploys after release creation']);
      assert.deepStrictEqual(stageLines(stage('QA', after('Dev')), now), ['Deploys after Dev']);
      assert.deepStrictEqual(stageLines(stage('Prod'), now), ['Manual deployment']);
    });

    it('shows when and for whom a stage deployed', () => {
      const env = stage('Dev', [], {
        status: 'succeeded',
        deploySteps: [{ attempt: 1, status: 'succeeded', lastModifiedOn: '2026-12-10T06:00:00Z', requestedFor: { id: 'u', displayName: 'Contoso Dev' } }],
      });
      assert.deepStrictEqual(stageLines(env, now), ['2h ago', 'By Contoso Dev']);
    });
  });

  describe('artifactSummary', () => {
    it('reads the version, branch and an https link of a build artifact', () => {
      const s = artifactSummary({
        alias: '_Fabrikam',
        type: 'Build',
        isPrimary: true,
        definitionReference: {
          version: { id: '881', name: '20261208.2' },
          branch: { id: 'refs/heads/feature/wallet', name: 'refs/heads/feature/wallet' },
          artifactSourceVersionUrl: { id: 'https://dev.azure.com/contoso/Fabrikam/_build/results?buildId=881' },
        },
      });
      assert.deepStrictEqual(s, {
        alias: '_Fabrikam',
        type: 'Build',
        primary: true,
        version: '20261208.2',
        branch: 'feature/wallet',
        url: 'https://dev.azure.com/contoso/Fabrikam/_build/results?buildId=881',
      });
    });

    it('drops links that are not https', () => {
      const s = artifactSummary({ alias: 'a', type: 'Git', definitionReference: { artifactSourceVersionUrl: { id: 'javascript:alert(1)' } } });
      assert.strictEqual(s.url, undefined);
      assert.strictEqual(s.version, undefined);
    });
  });

  it('labels release reasons', () => {
    assert.strictEqual(releaseReasonLabel('manual'), 'Manually triggered');
    assert.strictEqual(releaseReasonLabel('continuousIntegration'), 'Continuous deployment');
    assert.strictEqual(releaseReasonLabel(undefined), 'Created');
  });

  it('builds the stage logs link', () => {
    assert.strictEqual(
      stageLogsUrl('https://dev.azure.com/contoso/', 'Fabrikam Web', 12, 40),
      'https://dev.azure.com/contoso/Fabrikam%20Web/_releaseProgress?_a=release-environment-logs&releaseId=12&environmentId=40',
    );
  });
});

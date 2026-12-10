import * as assert from 'assert';
import { PipelineApproval, TimelineRecord } from '../../src/api/types';
import {
  approvalOutcome,
  artifactFileName,
  artifactSize,
  coerceParameter,
  formatBytes,
  formatParameter,
  isYamlPipeline,
  parseParameters,
  runStageKind,
  runStages,
  settableVariables,
  stageRerunOptions,
  templateParameters,
  waitingOn,
  yamlStages,
} from '../../src/pipelines/runModel';

function rec(id: string, type: string, extra: Partial<TimelineRecord> = {}): TimelineRecord {
  return { id, type, name: id, ...extra };
}

const person = (displayName: string) => ({ id: displayName.toLowerCase(), displayName });

describe('run model', () => {
  describe('runStages', () => {
    const records: TimelineRecord[] = [
      rec('deploy', 'Stage', { identifier: 'Deploy', order: 2, state: 'pending' }),
      rec('build', 'Stage', { identifier: 'Build', order: 1, state: 'completed', result: 'succeeded' }),
      rec('build-phase', 'Phase', { parentId: 'build' }),
      rec('compile', 'Job', { parentId: 'build-phase', order: 1 }),
      rec('test', 'Job', { parentId: 'build-phase', order: 2 }),
      rec('compile-task', 'Task', { parentId: 'compile' }),
      rec('cp', 'Checkpoint', { parentId: 'deploy', state: 'inProgress' }),
      rec('approval-1', 'Checkpoint.Approval', { parentId: 'cp' }),
      rec('hours', 'Checkpoint.BusinessHours', { parentId: 'cp', state: 'inProgress' }),
      rec('deploy-phase', 'Phase', { parentId: 'deploy' }),
      rec('release', 'Job', { parentId: 'deploy-phase' }),
    ];

    it('orders stages and groups their jobs, approvals and checks', () => {
      const stages = runStages(records);
      assert.deepStrictEqual(
        stages.map((s) => [s.record.id, s.refName, s.jobs.map((j) => j.id), s.approvalIds, s.checks.map((c) => c.id), s.checkpoint?.id]),
        [
          ['build', 'Build', ['compile', 'test'], [], [], undefined],
          ['deploy', 'Deploy', ['release'], ['approval-1'], ['hours'], 'cp'],
        ],
      );
    });

    it('puts the jobs of a pipeline without stages in one stand-in stage', () => {
      const stages = runStages([
        rec('j2', 'Job', { order: 2, state: 'completed', result: 'failed' }),
        rec('j1', 'Job', { order: 1, state: 'completed', result: 'succeeded' }),
      ]);
      assert.strictEqual(stages.length, 1);
      assert.strictEqual(stages[0].record.id, '__jobs__');
      assert.strictEqual(stages[0].refName, undefined);
      assert.deepStrictEqual(stages[0].jobs.map((j) => j.id), ['j1', 'j2']);
      assert.strictEqual(stages[0].record.result, 'failed');
      assert.deepStrictEqual(runStages([]), []);
    });

    it('does not loop on a cycle of parents', () => {
      const stages = runStages([rec('s', 'Stage'), rec('a', 'Job', { parentId: 'b' }), rec('b', 'Phase', { parentId: 'a' })]);
      assert.deepStrictEqual(stages[0].jobs, []);
    });
  });

  describe('runStageKind', () => {
    const stage = runStages([
      rec('deploy', 'Stage', { identifier: 'Deploy', state: 'pending' }),
      rec('cp', 'Checkpoint', { parentId: 'deploy' }),
      rec('approval-1', 'Checkpoint.Approval', { parentId: 'cp' }),
    ])[0];

    it('is waiting while one of its approvals is pending', () => {
      assert.strictEqual(runStageKind(stage, [{ id: 'approval-1', status: 'pending' }]), 'waiting');
    });

    it('falls back to the stage record once the approval is done', () => {
      assert.notStrictEqual(runStageKind(stage, [{ id: 'approval-1', status: 'approved' }]), 'waiting');
      assert.notStrictEqual(runStageKind(stage, [{ id: 'someone-else', status: 'pending' }]), 'waiting');
    });
  });

  describe('stageRerunOptions', () => {
    const stageWith = (extra: Partial<TimelineRecord>) => runStages([rec('s', 'Stage', { identifier: 'S', ...extra })])[0];

    it('offers failed jobs and all jobs for a failed stage', () => {
      assert.deepStrictEqual(stageRerunOptions(stageWith({ state: 'completed', result: 'failed' })), { failedJobs: true, allJobs: true });
    });

    it('offers all jobs only for a succeeded stage', () => {
      assert.deepStrictEqual(stageRerunOptions(stageWith({ state: 'completed', result: 'succeeded' })), { failedJobs: false, allJobs: true });
    });

    it('offers nothing for running or skipped stages, or the stand-in stage', () => {
      const none = { failedJobs: false, allJobs: false };
      assert.deepStrictEqual(stageRerunOptions(stageWith({ state: 'inProgress' })), none);
      assert.deepStrictEqual(stageRerunOptions(stageWith({ state: 'completed', result: 'skipped' })), none);
      const standIn = runStages([rec('j', 'Job', { state: 'completed', result: 'failed' })])[0];
      assert.deepStrictEqual(stageRerunOptions(standIn), none);
    });
  });

  describe('approvals', () => {
    it('lists everyone pending when approvers may act in any order', () => {
      const a: PipelineApproval = {
        id: 'a',
        status: 'pending',
        steps: [
          { assignedApprover: person('Ana'), status: 'pending', order: 2 },
          { assignedApprover: person('Ben'), status: 'pending', order: 1 },
          { assignedApprover: person('Cy'), status: 'approved', order: 3 },
        ],
      };
      assert.deepStrictEqual(waitingOn(a), ['Ana', 'Ben']);
    });

    it('lists only the next approver in sequence', () => {
      const a: PipelineApproval = {
        id: 'a',
        status: 'pending',
        executionOrder: 'inSequence',
        steps: [
          { assignedApprover: person('Ana'), status: 'pending', order: 2 },
          { assignedApprover: person('Ben'), status: 'pending', order: 1 },
        ],
      };
      assert.deepStrictEqual(waitingOn(a), ['Ben']);
    });

    it('describes who approved or rejected, with comments', () => {
      const a: PipelineApproval = {
        id: 'a',
        status: 'rejected',
        steps: [
          { assignedApprover: person('Team'), actualApprover: person('Ana'), status: 'approved' },
          { assignedApprover: person('Ben'), status: 'rejected', comment: 'Not today' },
          { assignedApprover: person('Cy'), status: 'skipped' },
        ],
      };
      assert.strictEqual(approvalOutcome(a), 'Approved by Ana\nRejected by Ben: “Not today”');
    });
  });

  describe('artifacts', () => {
    it('reads the size property and formats bytes', () => {
      assert.strictEqual(artifactSize({ id: 1, name: 'drop', resource: { properties: { artifactsize: '2048' } } }), 2048);
      assert.strictEqual(artifactSize({ id: 1, name: 'drop', resource: { properties: { artifactsize: 'lots' } } }), undefined);
      assert.strictEqual(artifactSize({ id: 1, name: 'drop' }), undefined);
      assert.strictEqual(formatBytes(undefined), '');
      assert.strictEqual(formatBytes(512), '512 B');
      assert.strictEqual(formatBytes(1536), '1.5 KB');
      assert.strictEqual(formatBytes(50 * 1024 * 1024), '50 MB');
    });

    it('makes a safe zip file name', () => {
      assert.strictEqual(artifactFileName('drop'), 'drop.zip');
      assert.strictEqual(artifactFileName('../../etc/passwd'), '_.._etc_passwd.zip');
      assert.strictEqual(artifactFileName('a:b*c?'), 'a_b_c_.zip');
      assert.strictEqual(artifactFileName('...'), 'artifact.zip');
    });
  });

  describe('runtime parameters', () => {
    const yaml = [
      'parameters:',
      '- name: environment',
      '  displayName: Target environment',
      '  type: string',
      '  default: dev',
      '  values: [dev, test, prod]',
      '- name: runTests',
      '  type: boolean',
      '  default: true',
      '- name: retries',
      '  type: number',
      '  default: 3',
      '- name: regions',
      '  type: object',
      '  default: [eastus, westus]',
      '- name: untyped',
      '- notAParameter: 1',
      'trigger: none',
    ].join('\n');

    it('reads the list form in order', () => {
      const params = parseParameters(yaml);
      assert.deepStrictEqual(
        params.map((p) => [p.name, p.type, p.default]),
        [
          ['environment', 'string', 'dev'],
          ['runTests', 'boolean', true],
          ['retries', 'number', 3],
          ['regions', 'object', ['eastus', 'westus']],
          ['untyped', 'string', undefined],
        ],
      );
      assert.strictEqual(params[0].displayName, 'Target environment');
      assert.deepStrictEqual(params[0].values, ['dev', 'test', 'prod']);
    });

    it('reads the map form and tolerates YAML without parameters or with errors', () => {
      assert.deepStrictEqual(
        parseParameters('parameters:\n  image: ubuntu-latest\n  debug: false\n  count: 2\n').map((p) => [p.name, p.type, p.default]),
        [
          ['image', 'string', 'ubuntu-latest'],
          ['debug', 'boolean', false],
          ['count', 'number', 2],
        ],
      );
      assert.deepStrictEqual(parseParameters('steps:\n- script: echo hi\n'), []);
      assert.deepStrictEqual(parseParameters('parameters: [\n'), []);
      assert.deepStrictEqual(parseParameters(''), []);
    });

    it('formats values for display', () => {
      assert.strictEqual(formatParameter(undefined), '');
      assert.strictEqual(formatParameter(true), 'true');
      assert.strictEqual(formatParameter(['eastus', 'westus']), '[ eastus, westus ]');
    });

    it('coerces typed text by parameter type', () => {
      const [env, tests, retries, regions] = parseParameters(yaml);
      assert.deepStrictEqual(coerceParameter(env, 'prod'), { value: 'prod' });
      assert.ok('error' in coerceParameter(env, 'staging'));
      assert.deepStrictEqual(coerceParameter(tests, 'FALSE'), { value: false });
      assert.ok('error' in coerceParameter(tests, 'yes'));
      assert.deepStrictEqual(coerceParameter(retries, ' 5 '), { value: 5 });
      assert.ok('error' in coerceParameter(retries, ''));
      assert.ok('error' in coerceParameter(retries, 'five'));
      assert.deepStrictEqual(coerceParameter(regions, '[northeurope]'), { value: ['northeurope'] });
      assert.ok('error' in coerceParameter(regions, '[unclosed'));
    });

    it('sends only changed parameters, scalars as strings and structures as YAML', () => {
      const params = parseParameters(yaml);
      const chosen = new Map<string, unknown>([
        ['runTests', false],
        ['retries', 5],
        ['regions', ['northeurope']],
      ]);
      assert.deepStrictEqual(templateParameters(params, chosen), { runTests: 'false', retries: '5', regions: '- northeurope' });
      assert.deepStrictEqual(templateParameters(params, new Map()), {});
    });
  });

  describe('stages of a final YAML', () => {
    it('lists named stages in order', () => {
      const finalYaml = 'stages:\n- stage: Build\n  jobs: []\n- stage: Deploy\n  displayName: Deploy to prod\n  jobs: []\n';
      assert.deepStrictEqual(yamlStages(finalYaml), [{ name: 'Build', displayName: undefined }, { name: 'Deploy', displayName: 'Deploy to prod' }]);
    });

    it('is empty for single-stage pipelines and bad input', () => {
      assert.deepStrictEqual(yamlStages(undefined), []);
      assert.deepStrictEqual(yamlStages('jobs:\n- job: A\n'), []);
      assert.deepStrictEqual(yamlStages('stages: [\n'), []);
    });
  });

  describe('variables and pipeline kind', () => {
    it('lists only overridable variables, without secret values', () => {
      const vars = settableVariables({
        variables: {
          zeta: { value: 'z', allowOverride: true },
          token: { value: 'should-not-show', isSecret: true, allowOverride: true },
          fixed: { value: 'f' },
          alpha: { allowOverride: true },
        },
      });
      assert.deepStrictEqual(vars, [
        { name: 'alpha', value: '', isSecret: false },
        { name: 'token', value: '', isSecret: true },
        { name: 'zeta', value: 'z', isSecret: false },
      ]);
      assert.deepStrictEqual(settableVariables({}), []);
    });

    it('recognises YAML pipelines', () => {
      assert.strictEqual(isYamlPipeline({ process: { type: 2, yamlFilename: 'azure-pipelines.yml' } }), true);
      assert.strictEqual(isYamlPipeline({ process: { type: 1 } }), false);
      assert.strictEqual(isYamlPipeline({}), false);
    });
  });
});

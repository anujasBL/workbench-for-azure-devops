import * as assert from 'assert';
import { TimelineRecord } from '../../src/api/types';
import {
  buildStatusKind,
  buildTimelineTree,
  cleanLogText,
  findLogLocations,
  formatDuration,
  recordStatusKind,
  relativeTime,
  TimelineNode,
  workspaceCandidates,
} from '../../src/pipelines/pipelineModel';

function rec(id: string, type: string, parentId: string | null, order: number, name = id): TimelineRecord {
  return { id, type, parentId, order, name };
}

function shape(nodes: TimelineNode[]): unknown[] {
  return nodes.map((n) => (n.children.length ? { [n.record.name]: shape(n.children) } : n.record.name));
}

describe('pipelineModel', () => {
  describe('buildTimelineTree', () => {
    it('folds phases away in multi-stage pipelines and sorts by order', () => {
      const records = [
        rec('t2', 'Task', 'j1', 2, 'Test'),
        rec('s1', 'Stage', null, 1, 'Build'),
        rec('p1', 'Phase', 's1', 1, 'phase'),
        rec('j1', 'Job', 'p1', 1, 'Job A'),
        rec('t1', 'Task', 'j1', 1, 'Checkout'),
        rec('s2', 'Stage', null, 2, 'Deploy'),
        rec('p2', 'Phase', 's2', 1, 'phase2'),
        rec('j2', 'Job', 'p2', 1, 'Job B'),
      ];
      assert.deepStrictEqual(shape(buildTimelineTree(records)), [
        { Build: [{ 'Job A': ['Checkout', 'Test'] }] },
        { Deploy: ['Job B'] },
      ]);
    });

    it('puts jobs at the root for classic builds without stages', () => {
      const records = [rec('p', 'Phase', null, 1), rec('j', 'Job', 'p', 1, 'Agent job 1'), rec('t', 'Task', 'j', 1, 'Build')];
      assert.deepStrictEqual(shape(buildTimelineTree(records)), [{ 'Agent job 1': ['Build'] }]);
    });

    it('hides checkpoints and anything under them', () => {
      const records = [
        rec('s', 'Stage', null, 1, 'Deploy'),
        rec('c', 'Checkpoint', 's', 1, 'Checkpoint'),
        rec('a', 'Checkpoint.Approval', 'c', 1, 'Approval'),
        rec('p', 'Phase', 's', 2),
        rec('j', 'Job', 'p', 1, 'Deploy job'),
      ];
      assert.deepStrictEqual(shape(buildTimelineTree(records)), [{ Deploy: ['Deploy job'] }]);
    });

    it('survives orphans and cycles', () => {
      const records = [rec('j', 'Job', 'missing', 1, 'Orphan'), rec('x', 'Phase', 'y', 1), rec('y', 'Phase', 'x', 1), rec('t', 'Task', 'x', 1, 'T')];
      assert.deepStrictEqual(shape(buildTimelineTree(records)), ['Orphan', 'T']);
    });
  });

  describe('status', () => {
    it('maps build status and result', () => {
      assert.strictEqual(buildStatusKind({ status: 'inProgress' }), 'running');
      assert.strictEqual(buildStatusKind({ status: 'notStarted' }), 'queued');
      assert.strictEqual(buildStatusKind({ status: 'completed', result: 'failed' }), 'failed');
      assert.strictEqual(buildStatusKind({ status: 'completed', result: 'partiallySucceeded' }), 'partial');
      assert.strictEqual(buildStatusKind({ status: 'completed', result: 'succeeded' }), 'succeeded');
    });

    it('maps record state and result', () => {
      assert.strictEqual(recordStatusKind({ state: 'pending' }), 'queued');
      assert.strictEqual(recordStatusKind({ state: 'inProgress' }), 'running');
      assert.strictEqual(recordStatusKind({ state: 'completed', result: 'skipped' }), 'skipped');
      assert.strictEqual(recordStatusKind({ state: 'completed', result: 'succeededWithIssues' }), 'partial');
      assert.strictEqual(recordStatusKind({ state: 'completed', result: 'abandoned' }), 'canceled');
    });
  });

  describe('time formatting', () => {
    it('formats durations', () => {
      assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:00:42Z'), '42s');
      assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:03:05Z'), '3m 5s');
      assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T02:10:00Z'), '2h 10m');
      assert.strictEqual(formatDuration(undefined, undefined), '');
      assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', null, Date.parse('2026-01-01T00:00:10Z')), '10s');
    });

    it('formats relative times', () => {
      const now = Date.parse('2026-01-02T00:00:00Z');
      assert.strictEqual(relativeTime('2026-01-01T23:59:30Z', now), 'just now');
      assert.strictEqual(relativeTime('2026-01-01T23:15:00Z', now), '45m ago');
      assert.strictEqual(relativeTime('2026-01-01T18:00:00Z', now), '6h ago');
      assert.strictEqual(relativeTime('2025-12-30T00:00:00Z', now), '3d ago');
    });
  });

  describe('logs', () => {
    it('strips timestamps', () => {
      assert.strictEqual(
        cleanLogText('2026-01-01T10:00:00.1234567Z ##[section]Starting\r\n2026-01-01T10:00:01.0000000Z done\nplain'),
        '##[section]Starting\ndone\nplain',
      );
    });

    const loc = (line: string) => findLogLocations(line).map(({ path, line: l, column }) => ({ path, line: l, column }));

    it('finds MSBuild / tsc style locations', () => {
      assert.deepStrictEqual(loc("##[error]src/app.ts(12,5): error TS2304: Cannot find name 'x'."), [
        { path: 'src/app.ts', line: 12, column: 5 },
      ]);
      assert.deepStrictEqual(loc('D:\\a\\1\\s\\Web\\Program.cs(30,17,30,20): error CS1002: ; expected'), [
        { path: 'D:\\a\\1\\s\\Web\\Program.cs', line: 30, column: 17 },
      ]);
    });

    it('finds colon-separated locations', () => {
      assert.deepStrictEqual(loc('/home/vsts/work/1/s/src/index.js:3:10: error: no-unused-vars'), [
        { path: '/home/vsts/work/1/s/src/index.js', line: 3, column: 10 },
      ]);
      assert.deepStrictEqual(loc('error in lib/util.go:88 something'), [{ path: 'lib/util.go', line: 88, column: undefined }]);
      assert.deepStrictEqual(loc('    at Object.<anonymous> (/Users/runner/work/1/s/test/a.test.js:20:3)'), [
        { path: '/Users/runner/work/1/s/test/a.test.js', line: 20, column: 3 },
      ]);
    });

    it('finds Python traceback locations', () => {
      assert.deepStrictEqual(loc('  File "app/main.py", line 7, in <module>'), [{ path: 'app/main.py', line: 7, column: undefined }]);
    });

    it('ignores URLs, times and version numbers', () => {
      assert.deepStrictEqual(loc('Downloading https://dev.azure.com:443/contoso/x.zip'), []);
      assert.deepStrictEqual(loc('Started at 10:22:31'), []);
      assert.deepStrictEqual(loc('node 20.11.1:4'), []);
    });

    it('reports match ranges for document links', () => {
      const line = 'x src/a.ts(1,2): y';
      const [l] = findLogLocations(line);
      assert.strictEqual(line.slice(l.start, l.end), 'src/a.ts(1,2)');
    });
  });

  describe('workspaceCandidates', () => {
    it('strips the hosted Windows agent source root first', () => {
      const c = workspaceCandidates('D:\\a\\1\\s\\src\\app.ts');
      assert.strictEqual(c[0], 'src/app.ts');
      assert.ok(c.includes('app.ts'));
    });

    it('strips hosted Linux, macOS and self-hosted roots', () => {
      assert.strictEqual(workspaceCandidates('/home/vsts/work/1/s/src/a.ts')[0], 'src/a.ts');
      assert.strictEqual(workspaceCandidates('/Users/runner/work/3/s/a/b.ts')[0], 'a/b.ts');
      assert.strictEqual(workspaceCandidates('/opt/agent/_work/12/s/lib/c.py')[0], 'lib/c.py');
      assert.strictEqual(workspaceCandidates('C:\\agent\\_work\\5\\s\\x\\y.cs')[0], 'x/y.cs');
    });

    it('falls back to every suffix, longest first', () => {
      assert.deepStrictEqual(workspaceCandidates('/build/repo/src/a.ts'), ['build/repo/src/a.ts', 'repo/src/a.ts', 'src/a.ts', 'a.ts'].slice(1));
    });

    it('keeps relative paths and never escapes the workspace', () => {
      assert.deepStrictEqual(workspaceCandidates('./src/a.ts'), ['src/a.ts', 'a.ts']);
      assert.deepStrictEqual(workspaceCandidates('../outside/a.ts'), ['outside/a.ts', 'a.ts']);
    });
  });
});

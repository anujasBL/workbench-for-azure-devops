import * as assert from 'assert';
import { GitPullRequest } from '../../src/api/types';
import { actionButtons, commitsPage, fileDiff, filesPage } from '../../src/pr/prView';
import { commitFileChanges } from '../../src/pr/prModel';

const pr = (p: Partial<GitPullRequest> = {}) => ({ pullRequestId: 7, status: 'active', ...p }) as GitPullRequest;
const actions = (html: string) => [...new Set([...html.matchAll(/data-action="(\w+)"/g)].map((m) => m[1]))];
const text = (s: string) => ({ text: s, isBinary: false });

describe('prView', () => {
  describe('actionButtons', () => {
    it('offers voting, completing and the rest on an active pull request', () => {
      const html = actionButtons(pr(), 0);
      assert.deepStrictEqual(actions(html), ['vote', 'complete', 'draft', 'abandon', 'checkout', 'browser', 'refresh']);
      assert.match(html, /data-action="vote" data-vote="10">Approve</);
    });
    it('shows my vote instead of voting again', () => {
      const html = actionButtons(pr(), -5);
      assert.match(html, /title="Your vote">.*Waiting for author<\/button>/);
      assert.match(html, /aria-checked="true"[^>]*data-vote="-5"/);
    });
    it('publishes drafts, reactivates abandoned ones and leaves completed ones alone', () => {
      assert.deepStrictEqual(actions(actionButtons(pr({ isDraft: true }), 0)), ['vote', 'publish', 'abandon', 'checkout', 'browser', 'refresh']);
      assert.deepStrictEqual(actions(actionButtons(pr({ status: 'abandoned' }), 0)), ['reactivate', 'browser', 'refresh']);
      assert.deepStrictEqual(actions(actionButtons(pr({ status: 'completed' }), 10)), ['browser', 'refresh']);
    });
  });

  describe('fileDiff', () => {
    const before = text('a\nb\nc\n');
    const after = text('a\nB<script>\nc\n');
    for (const view of ['inline', 'split'] as const) {
      it(`escapes code and places comments under their line (${view})`, () => {
        const d = fileDiff(before, after, view, [
          { side: 'right', line: 2, html: '[new]' },
          { side: 'left', line: 2, html: '[old]' },
          { side: 'right', line: 1, html: '[same]' },
          { side: 'right', line: 99, html: '[gone]' },
        ]);
        assert.deepStrictEqual([d.added, d.deleted], [1, 1]);
        assert.ok(d.html.includes('B&lt;script&gt;') && !d.html.includes('<script>'));
        for (const t of ['[new]', '[old]', '[same]', '[gone]']) {
          assert.strictEqual(d.html.split(t).length, 2, `${t} is shown once`);
        }
        assert.ok(d.html.indexOf('[gone]') < d.html.indexOf('<table'));
      });
    }
    it('explains files without visible changes', () => {
      assert.match(fileDiff(text('a\r\nb'), text('a\nb'), 'inline').html, /Only line endings/);
      assert.match(fileDiff({ text: '', isBinary: true }, text(''), 'inline').html, /Binary file/);
    });
    it('cuts off very large diffs', () => {
      const d = fileDiff(text(''), text('x\n'.repeat(4999)), 'inline');
      assert.strictEqual(d.added, 5000);
      assert.strictEqual(d.html.split('<tr class="add">').length - 1, 1500);
      assert.match(d.html, /Large diff/);
    });
  });

  it('lists files and commits with their text escaped', () => {
    const commit = { commitId: 'abcdef1234567890', comment: 'Fix <b>\n\nbody', author: { name: 'A & B', date: '2026-12-15T10:00:00Z' } };
    const html = filesPage({
      repoName: 'web',
      changes: [{ changeTrackingId: 1, changeType: 'edit', item: { path: '/src/"x".ts' } }],
      comments: new Map([['/src/"x".ts', 2]]),
      commits: [commit],
    });
    assert.ok(html.includes('data-path="/src/&quot;x&quot;.ts"') && html.includes('1 changed file<'));
    assert.ok(html.includes('data-scope="abcdef1234567890"') && !html.includes('<b>'));
    const commits = commitsPage([commit]);
    assert.ok(commits.includes('Fix &lt;b&gt;</span>') && commits.includes('A &amp; B') && commits.includes('>abcdef12<'));
    assert.match(commitsPage(undefined), /Loading/);
    assert.match(commitsPage([]), /No commits/);
  });

  it('reads commit changes, dropping folders and keeping old names', () => {
    const changes = commitFileChanges([
      { changeType: 'edit', item: { path: '/src', isFolder: true } },
      { changeType: 'rename', item: { path: '/src/b.ts' }, sourceServerItem: '/src/a.ts' },
    ]);
    assert.deepStrictEqual(changes.map((c) => [c.item.path, c.originalPath]), [['/src/b.ts', '/src/a.ts']]);
  });
});

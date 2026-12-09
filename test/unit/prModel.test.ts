import * as assert from 'assert';
import { GitPullRequestChange, PullRequestThread } from '../../src/api/types';
import {
  changeKind,
  fileChanges,
  isDiscussionThread,
  isResolved,
  newThreadContext,
  resolveMentions,
  rootCommentId,
  shortRef,
  threadLocation,
  voteLabel,
} from '../../src/pr/prModel';

function thread(partial: Partial<PullRequestThread>): PullRequestThread {
  return {
    id: 1,
    comments: [
      { id: 1, parentCommentId: 0, author: { id: 'a', displayName: 'A' }, content: 'hi', publishedDate: '', commentType: 'text' },
    ],
    ...partial,
  };
}

describe('prModel', () => {
  describe('threadLocation', () => {
    it('places right-side threads with 0-based lines', () => {
      const loc = threadLocation(
        thread({ threadContext: { filePath: '/src/a.ts', rightFileStart: { line: 10, offset: 1 }, rightFileEnd: { line: 12, offset: 5 } } }),
      );
      assert.deepStrictEqual(loc, { path: '/src/a.ts', side: 'right', startLine: 9, endLine: 11 });
    });

    it('places left-side (deleted line) threads on the left', () => {
      const loc = threadLocation(
        thread({ threadContext: { filePath: '/src/a.ts', leftFileStart: { line: 3, offset: 1 }, leftFileEnd: { line: 3, offset: 9 } } }),
      );
      assert.deepStrictEqual(loc, { path: '/src/a.ts', side: 'left', startLine: 2, endLine: 2 });
    });

    it('puts file-level threads with no positions on line 0 of the right side', () => {
      assert.deepStrictEqual(threadLocation(thread({ threadContext: { filePath: '/README.md' } })), {
        path: '/README.md',
        side: 'right',
        startLine: 0,
        endLine: 0,
      });
    });

    it('returns undefined for PR-level threads', () => {
      assert.strictEqual(threadLocation(thread({ threadContext: null })), undefined);
      assert.strictEqual(threadLocation(thread({})), undefined);
    });

    it('never produces an end before the start', () => {
      const loc = threadLocation(
        thread({ threadContext: { filePath: '/a', rightFileStart: { line: 5, offset: 1 }, rightFileEnd: { line: 2, offset: 1 } } }),
      );
      assert.strictEqual(loc?.endLine, 4);
    });
  });

  describe('thread helpers', () => {
    it('classifies resolved statuses', () => {
      for (const s of ['fixed', 'wontFix', 'closed', 'byDesign'] as const) {
        assert.ok(isResolved(s), s);
      }
      for (const s of ['active', 'pending', 'unknown', undefined] as const) {
        assert.ok(!isResolved(s), String(s));
      }
    });

    it('hides system-only and deleted threads', () => {
      assert.ok(isDiscussionThread(thread({})));
      assert.ok(!isDiscussionThread(thread({ isDeleted: true })));
      assert.ok(
        !isDiscussionThread(
          thread({
            comments: [
              { id: 1, parentCommentId: 0, author: { id: 'a', displayName: 'A' }, content: 'voted 10', publishedDate: '', commentType: 'system' },
            ],
          }),
        ),
      );
    });

    it('replies to the first comment of the thread', () => {
      const t = thread({
        comments: [
          { id: 4, parentCommentId: 1, author: { id: 'a', displayName: 'A' }, content: 'x', publishedDate: '', commentType: 'text' },
          { id: 1, parentCommentId: 0, author: { id: 'a', displayName: 'A' }, content: 'y', publishedDate: '', commentType: 'text' },
        ],
      });
      assert.strictEqual(rootCommentId(t), 1);
    });

    it('builds 1-based thread contexts for each side', () => {
      assert.deepStrictEqual(newThreadContext('/a.ts', 'right', 4, 6, 20), {
        filePath: '/a.ts',
        rightFileStart: { line: 5, offset: 1 },
        rightFileEnd: { line: 7, offset: 21 },
      });
      assert.deepStrictEqual(newThreadContext('/a.ts', 'left', 0, 0, 0), {
        filePath: '/a.ts',
        leftFileStart: { line: 1, offset: 1 },
        leftFileEnd: { line: 1, offset: 1 },
      });
    });
  });

  describe('changes', () => {
    const change = (changeType: string, path = '/a', extra: Partial<GitPullRequestChange['item']> = {}): GitPullRequestChange => ({
      changeTrackingId: 1,
      changeType,
      item: { path, ...extra },
    });

    it('reads combined change type flags', () => {
      assert.strictEqual(changeKind(change('add')), 'add');
      assert.strictEqual(changeKind(change('delete')), 'delete');
      assert.strictEqual(changeKind(change('edit, rename')), 'rename');
      assert.strictEqual(changeKind(change('rename')), 'rename');
      assert.strictEqual(changeKind(change('edit')), 'edit');
      assert.strictEqual(changeKind(change('')), 'edit');
    });

    it('drops folders and sorts files by path', () => {
      const files = fileChanges([
        change('edit', '/src/z.ts'),
        change('add', '/src', { isFolder: true }),
        change('edit', '/lib', { gitObjectType: 'tree' }),
        change('edit', '/src/a.ts'),
      ]);
      assert.deepStrictEqual(
        files.map((f) => f.item.path),
        ['/src/a.ts', '/src/z.ts'],
      );
    });
  });

  it('labels votes', () => {
    assert.strictEqual(voteLabel(10), 'Approved');
    assert.strictEqual(voteLabel(-5), 'Waiting for author');
    assert.strictEqual(voteLabel(0), 'No vote');
  });

  it('shortens branch refs', () => {
    assert.strictEqual(shortRef('refs/heads/users/ada/fix'), 'users/ada/fix');
    assert.strictEqual(shortRef(undefined), '');
  });

  it('resolves mentions to known names', () => {
    const names = new Map([['6f9619ff-8b86-d011-b42d-00c04fc964ff', 'Ada']]);
    assert.strictEqual(
      resolveMentions('cc @<6F9619FF-8B86-D011-B42D-00C04FC964FF> and @<00000000-0000-0000-0000-000000000000>', names),
      'cc @Ada and @user',
    );
  });
});

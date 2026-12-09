import * as assert from 'assert';
import {
  buildNewPullRequest,
  detectWorkItemIds,
  MAX_DESCRIPTION,
  orderTargetBranches,
  remoteBranchNames,
  suggestDescription,
  suggestTitle,
  titleFromBranch,
  workItemIdsFromBranch,
  workItemIdsFromText,
} from '../../src/pr/createPrModel';

describe('createPrModel', () => {
  it('makes a title from a branch name', () => {
    assert.strictEqual(titleFromBranch('refs/heads/feature/1234-add-login_page'), 'Add login page');
    assert.strictEqual(titleFromBranch('users/ana/fix-null-check'), 'Fix null check');
    assert.strictEqual(titleFromBranch('bugfix'), 'Bugfix');
    assert.strictEqual(titleFromBranch('feature/1234'), '1234');
  });

  it('uses the only commit subject as the title, otherwise the branch', () => {
    assert.strictEqual(suggestTitle('feature/x', [{ message: 'Fix the parser\n\nLonger body' }]), 'Fix the parser');
    assert.strictEqual(suggestTitle('feature/12-x-y', [{ message: 'a' }, { message: 'b' }]), 'X y');
    assert.strictEqual(suggestTitle('feature/12-x-y', []), 'X y');
  });

  it('describes several commits oldest first, without merge commits', () => {
    const text = suggestDescription([
      { message: 'Third' },
      { message: "Merge branch 'main' into feature/x" },
      { message: 'Second\n\nbody' },
      { message: 'First' },
    ]);
    assert.strictEqual(text, '- First\n- Second\n- Third');
  });

  it('uses a single commit body as the description', () => {
    assert.strictEqual(suggestDescription([{ message: 'Subject\n\nWhy this change.\nMore.' }]), 'Why this change.\nMore.');
    assert.strictEqual(suggestDescription([{ message: 'Subject only' }]), '');
    assert.strictEqual(suggestDescription([]), '');
  });

  it('caps the description at the Azure DevOps limit', () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ message: `Commit number ${i}` }));
    const text = suggestDescription(many);
    assert.strictEqual(text.length, MAX_DESCRIPTION);
    assert.ok(text.endsWith('…'));
  });

  it('finds #123 and AB#123 mentions but not lookalikes', () => {
    assert.deepStrictEqual(workItemIdsFromText('Fixes #12 and AB#345, see #12 again'), [12, 345]);
    assert.deepStrictEqual(workItemIdsFromText('#7 at the start'), [7]);
    assert.deepStrictEqual(workItemIdsFromText('issue#9 http://x/#10 &#11; color #fff'), []);
  });

  it('finds work item ids in branch names', () => {
    assert.deepStrictEqual(workItemIdsFromBranch('feature/123-add-thing'), [123]);
    assert.deepStrictEqual(workItemIdsFromBranch('refs/heads/bug/456'), [456]);
    assert.deepStrictEqual(workItemIdsFromBranch('users/me/789_x'), [789]);
    assert.deepStrictEqual(workItemIdsFromBranch('release/2024.1'), [2024]);
    assert.deepStrictEqual(workItemIdsFromBranch('feature/v2-api'), []);
  });

  it('combines branch and commit mentions without duplicates', () => {
    assert.deepStrictEqual(detectWorkItemIds('feature/5-x', [{ message: 'AB#6 and #5' }, { message: 'nothing' }]), [5, 6]);
  });

  it('orders target branches with the default first and leaves out the source', () => {
    const order = orderTargetBranches(
      ['zeta', 'release/1.0', 'develop', 'main', 'feature/mine', 'HEAD', 'alpha'],
      'refs/heads/main',
      'feature/mine',
    );
    assert.deepStrictEqual(order, ['main', 'develop', 'release/1.0', 'alpha', 'zeta']);
  });

  it('adds the default branch even if git has not fetched it', () => {
    assert.deepStrictEqual(orderTargetBranches(['dev'], 'refs/heads/main', 'x'), ['main', 'dev']);
  });

  it('reads branch names of one remote', () => {
    const refs = [
      { name: 'origin/main', remote: 'origin' },
      { name: 'origin/HEAD', remote: 'origin' },
      { name: 'origin/feature/a' },
      { name: 'upstream/main', remote: 'upstream' },
      { name: 'local' },
    ];
    assert.deepStrictEqual(remoteBranchNames(refs, 'origin'), ['main', 'feature/a']);
  });

  it('builds the create body with full ref names, reviewers and work items', () => {
    const body = buildNewPullRequest({
      source: 'feature/x',
      target: 'main',
      title: '  Title  ',
      description: ' Body ',
      isDraft: true,
      reviewerIds: ['a', 'b', 'a'],
      workItemIds: [3, 3, 4],
    });
    assert.deepStrictEqual(body, {
      sourceRefName: 'refs/heads/feature/x',
      targetRefName: 'refs/heads/main',
      title: 'Title',
      description: 'Body',
      isDraft: true,
      reviewers: [{ id: 'a' }, { id: 'b' }],
      workItemRefs: [{ id: '3' }, { id: '4' }],
    });
  });

  it('leaves reviewers and work items out when there are none', () => {
    const body = buildNewPullRequest({
      source: 'refs/heads/x',
      target: 'main',
      title: 't',
      description: '',
      isDraft: false,
      reviewerIds: [],
      workItemIds: [],
    });
    assert.ok(!('reviewers' in body));
    assert.ok(!('workItemRefs' in body));
    assert.strictEqual(body.sourceRefName, 'refs/heads/x');
  });
});

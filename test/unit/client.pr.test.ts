import * as assert from 'assert';
import { FakeFetch, json } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

const ME = { authenticatedUser: { id: 'me-id', providerDisplayName: 'Me' } };
const REPO_PATH = '/contoso/My Project/_apis/git/repositories/repo-1/pullrequests';

describe('AdoClient: pull requests', () => {
  it('lists pull requests with search criteria and $top/$skip paging', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ pullRequestId: i }));
    const fake = new FakeFetch(() => json({ value: page }), () => json({ value: [{ pullRequestId: 100 }] }));
    const client = makeClient(fake);
    const prs = await client.listPullRequests('repo-1', { reviewerId: 'me-id' });
    assert.strictEqual(prs.length, 101);
    assert.strictEqual(pathOf(fake.requests[0].url), REPO_PATH);
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(q.get('searchCriteria.status'), 'active');
    assert.strictEqual(q.get('searchCriteria.reviewerId'), 'me-id');
    assert.ok(!q.has('searchCriteria.creatorId'));
    assert.strictEqual(q.get('$top'), '100');
    assert.strictEqual(queryOf(fake.requests[1].url).get('$skip'), '100');
  });

  it('follows nextSkip when listing iteration changes and compares with the merge base', async () => {
    const fake = new FakeFetch(
      () => json({ changeEntries: [{ changeTrackingId: 1, changeType: 'edit', item: { path: '/a' } }], nextSkip: 2000, nextTop: 2000 }),
      () => json({ changeEntries: [{ changeTrackingId: 2, changeType: 'add', item: { path: '/b' } }] }),
    );
    const client = makeClient(fake);
    const changes = await client.getIterationChanges('repo-1', 7, 3);
    assert.deepStrictEqual(
      changes.map((c) => c.item.path),
      ['/a', '/b'],
    );
    assert.strictEqual(pathOf(fake.requests[0].url), `${REPO_PATH}/7/iterations/3/changes`);
    assert.strictEqual(queryOf(fake.requests[0].url).get('$compareTo'), '0');
    assert.strictEqual(queryOf(fake.requests[0].url).get('$top'), '2000');
    assert.strictEqual(queryOf(fake.requests[1].url).get('$skip'), '2000');
  });

  it('requests threads tracked to an iteration against the merge base', async () => {
    const fake = new FakeFetch(() => json({ value: [] }));
    const client = makeClient(fake);
    await client.getThreads('repo-1', 7, 4, 0);
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(q.get('$iteration'), '4');
    assert.strictEqual(q.get('$baseIteration'), '0');

    await client.getThreads('repo-1', 7);
    assert.ok(!queryOf(fake.requests[1].url).has('$iteration'));
    assert.ok(!queryOf(fake.requests[1].url).has('$baseIteration'));
  });

  it('creates a file thread with thread and iteration context', async () => {
    const fake = new FakeFetch(() => json({ id: 11, comments: [] }));
    const client = makeClient(fake);
    await client.createThread('repo-1', 7, {
      content: 'Looks off by one',
      threadContext: { filePath: '/src/a.ts', rightFileStart: { line: 3, offset: 1 }, rightFileEnd: { line: 3, offset: 10 } },
      changeTrackingId: 5,
      iterationContext: { firstComparingIteration: 1, secondComparingIteration: 4 },
    });
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(pathOf(req.url), `${REPO_PATH}/7/threads`);
    assert.deepStrictEqual(JSON.parse(req.body!), {
      comments: [{ parentCommentId: 0, content: 'Looks off by one', commentType: 'text' }],
      status: 'active',
      threadContext: { filePath: '/src/a.ts', rightFileStart: { line: 3, offset: 1 }, rightFileEnd: { line: 3, offset: 10 } },
      pullRequestThreadContext: { changeTrackingId: 5, iterationContext: { firstComparingIteration: 1, secondComparingIteration: 4 } },
    });
  });

  it('creates a PR-level thread without file context', async () => {
    const fake = new FakeFetch(() => json({ id: 12, comments: [] }));
    await makeClient(fake).createThread('repo-1', 7, { content: 'General note' });
    const body = JSON.parse(fake.requests[0].body!);
    assert.ok(!('threadContext' in body));
    assert.ok(!('pullRequestThreadContext' in body));
  });

  it('replies to a thread and changes its status', async () => {
    const fake = new FakeFetch(() => json({ id: 2 }));
    const client = makeClient(fake);
    await client.replyToThread('repo-1', 7, 11, 'Fixed', 1);
    assert.strictEqual(pathOf(fake.requests[0].url), `${REPO_PATH}/7/threads/11/comments`);
    assert.deepStrictEqual(JSON.parse(fake.requests[0].body!), { content: 'Fixed', parentCommentId: 1, commentType: 'text' });

    await client.setThreadStatus('repo-1', 7, 11, 'fixed');
    assert.strictEqual(fake.requests[1].method, 'PATCH');
    assert.strictEqual(pathOf(fake.requests[1].url), `${REPO_PATH}/7/threads/11`);
    assert.deepStrictEqual(JSON.parse(fake.requests[1].body!), { status: 'fixed' });
  });

  it('votes as the signed-in user', async () => {
    const fake = new FakeFetch(() => json(ME), () => json({ id: 'me-id', vote: 10 }));
    await makeClient(fake).vote('repo-1', 7, 10);
    const req = fake.requests[1];
    assert.strictEqual(req.method, 'PUT');
    assert.strictEqual(pathOf(req.url), `${REPO_PATH}/7/reviewers/me-id`);
    assert.deepStrictEqual(JSON.parse(req.body!), { vote: 10 });
  });

  it('completes with the last merge source commit and completion options', async () => {
    const fake = new FakeFetch(() => json({ pullRequestId: 7, status: 'completed' }));
    await makeClient(fake).completePullRequest('repo-1', 7, 'abc123', {
      mergeStrategy: 'squash',
      deleteSourceBranch: true,
      transitionWorkItems: false,
      mergeCommitMessage: 'Merged PR 7: x',
    });
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(pathOf(req.url), `${REPO_PATH}/7`);
    assert.deepStrictEqual(JSON.parse(req.body!), {
      status: 'completed',
      lastMergeSourceCommit: { commitId: 'abc123' },
      completionOptions: { mergeStrategy: 'squash', deleteSourceBranch: true, transitionWorkItems: false, mergeCommitMessage: 'Merged PR 7: x' },
    });
  });

  it('sets auto-complete as the signed-in user', async () => {
    const fake = new FakeFetch(() => json(ME), () => json({ pullRequestId: 7, status: 'active' }));
    await makeClient(fake).setAutoComplete('repo-1', 7, { mergeStrategy: 'noFastForward' });
    assert.deepStrictEqual(JSON.parse(fake.requests[1].body!), {
      autoCompleteSetBy: { id: 'me-id' },
      completionOptions: { mergeStrategy: 'noFastForward' },
    });
  });

  it('changes the draft and abandoned state with one PATCH each', async () => {
    const fake = new FakeFetch(() => json({ pullRequestId: 7 }));
    const client = makeClient(fake);
    await client.updatePullRequest('repo-1', 7, { isDraft: true });
    await client.updatePullRequest('repo-1', 7, { status: 'abandoned' });
    assert.deepStrictEqual(fake.requests.map((r) => [r.method, pathOf(r.url), JSON.parse(r.body!)]), [
      ['PATCH', `${REPO_PATH}/7`, { isDraft: true }],
      ['PATCH', `${REPO_PATH}/7`, { status: 'abandoned' }],
    ]);
  });

  it('lists the commits of a pull request across continuation pages', async () => {
    const fake = new FakeFetch(
      () => json({ value: [{ commitId: 'b' }] }, 200, { 'x-ms-continuationtoken': 'next' }),
      () => json({ value: [{ commitId: 'a' }] }),
    );
    const commits = await makeClient(fake).getPullRequestCommits('repo-1', 7);
    assert.deepStrictEqual(commits.map((c) => c.commitId), ['b', 'a']);
    assert.strictEqual(pathOf(fake.requests[0].url), `${REPO_PATH}/7/commits`);
    assert.strictEqual(queryOf(fake.requests[1].url).get('continuationToken'), 'next');
  });

  it('pages through the changes of a commit even when the server returns fewer than asked', async () => {
    const page = (n: number) => json({ changes: Array.from({ length: n }, (_, i) => ({ changeType: 'edit', item: { path: `/${i}` } })) });
    const fake = new FakeFetch(() => page(100), () => page(3));
    const changes = await makeClient(fake).getCommitChanges('repo-1', 'abc');
    assert.strictEqual(changes.length, 103);
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/My Project/_apis/git/repositories/repo-1/commits/abc/changes');
    assert.strictEqual(queryOf(fake.requests[1].url).get('skip'), '100');
  });

  it('reads file content at a commit and flags binary files', async () => {
    const fake = new FakeFetch(
      () => json({ path: '/a.ts', content: 'export {}', contentMetadata: { isBinary: false } }),
      () => json({ path: '/logo.png', content: 'iVBOR', contentMetadata: { isBinary: true } }),
    );
    const client = makeClient(fake);
    assert.deepStrictEqual(await client.getFileContent('repo-1', '/a.ts', 'c1'), { content: 'export {}', isBinary: false });
    assert.deepStrictEqual(await client.getFileContent('repo-1', '/logo.png', 'c1'), { content: '', isBinary: true });
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/My Project/_apis/git/repositories/repo-1/items');
    assert.strictEqual(q.get('path'), '/a.ts');
    assert.strictEqual(q.get('versionDescriptor.version'), 'c1');
    assert.strictEqual(q.get('versionDescriptor.versionType'), 'commit');
    assert.strictEqual(q.get('includeContent'), 'true');
    assert.strictEqual(q.get('includeContentMetadata'), 'true', 'needed for isBinary to be reported');
  });

  it('fetches work items in batches of 200, in the requested order, skipping missing ones', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => 1000 - i);
    const fake = new FakeFetch((req) => {
      const body = JSON.parse(req.body!) as { ids: number[] };
      // return out of order and drop one id to mimic errorPolicy=omit
      const value = body.ids.filter((id) => id !== 999).reverse().map((id) => ({ id, fields: {} }));
      return json({ value: [...value, null] });
    });
    const items = await makeClient(fake).getWorkItems([...ids, ids[0]]);
    assert.strictEqual(fake.requests.length, 2);
    assert.strictEqual(JSON.parse(fake.requests[0].body!).ids.length, 200);
    assert.strictEqual(JSON.parse(fake.requests[1].body!).ids.length, 50);
    assert.strictEqual(JSON.parse(fake.requests[0].body!).errorPolicy, 'omit');
    assert.strictEqual(items.length, 249);
    assert.deepStrictEqual(
      items.slice(0, 3).map((w) => w.id),
      [1000, 998, 997],
    );
  });
});

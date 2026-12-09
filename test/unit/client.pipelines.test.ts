import * as assert from 'assert';
import { FakeFetch, json, text } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

const BUILD_PATH = '/contoso/My Project/_apis/build/builds';

describe('AdoClient: pipelines', () => {
  it('lists recent runs for a repository and branch, newest first', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 1 }] }));
    const builds = await makeClient(fake).listBuilds({ repositoryId: 'repo-1', branchName: 'refs/heads/main', top: 10 });
    assert.strictEqual(builds.length, 1);
    assert.strictEqual(pathOf(fake.requests[0].url), BUILD_PATH);
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(q.get('repositoryId'), 'repo-1');
    assert.strictEqual(q.get('repositoryType'), 'TfsGit');
    assert.strictEqual(q.get('branchName'), 'refs/heads/main');
    assert.strictEqual(q.get('queryOrder'), 'queueTimeDescending');
    assert.strictEqual(q.get('$top'), '10');
  });

  it('reads the timeline and tolerates a run that has none yet', async () => {
    const fake = new FakeFetch(() => json({ id: 't', records: [{ id: 'r', type: 'Job', name: 'J' }] }), () => new Response(null, { status: 204 }));
    const client = makeClient(fake);
    assert.strictEqual((await client.getTimeline(5)).length, 1);
    assert.deepStrictEqual(await client.getTimeline(6), []);
    assert.strictEqual(pathOf(fake.requests[0].url), `${BUILD_PATH}/5/timeline`);
  });

  it('downloads a step log as text', async () => {
    const fake = new FakeFetch(() => text('line 1\nline 2'));
    const log = await makeClient(fake).getBuildLog(5, 12);
    assert.strictEqual(log, 'line 1\nline 2');
    assert.strictEqual(pathOf(fake.requests[0].url), `${BUILD_PATH}/5/logs/12`);
    assert.strictEqual(fake.requests[0].headers.Accept, 'text/plain');
  });

  it('retries a run with PATCH ?retry=true', async () => {
    const fake = new FakeFetch(() => json({ id: 5 }));
    await makeClient(fake).retryBuild(5);
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(pathOf(req.url), `${BUILD_PATH}/5`);
    assert.strictEqual(queryOf(req.url).get('retry'), 'true');
  });

  it('cancels a run by setting its status to cancelling', async () => {
    const fake = new FakeFetch(() => json({ id: 5 }));
    await makeClient(fake).cancelBuild(5);
    assert.deepStrictEqual(JSON.parse(fake.requests[0].body!), { status: 'cancelling' });
  });

  it('queues a run of a definition on a branch', async () => {
    const fake = new FakeFetch(() => json({ id: 6 }));
    await makeClient(fake).queueBuild(42, 'refs/heads/feature/x');
    assert.strictEqual(fake.requests[0].method, 'POST');
    assert.deepStrictEqual(JSON.parse(fake.requests[0].body!), { definition: { id: 42 }, sourceBranch: 'refs/heads/feature/x' });
  });

  it('lists definitions for the repository across continuation pages', async () => {
    const fake = new FakeFetch(
      () => json({ value: [{ id: 1, name: 'CI' }] }, 200, { 'x-ms-continuationtoken': 'next' }),
      () => json({ value: [{ id: 2, name: 'Release' }] }),
    );
    const defs = await makeClient(fake).listDefinitions('repo-1');
    assert.deepStrictEqual(
      defs.map((d) => d.name),
      ['CI', 'Release'],
    );
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/My Project/_apis/build/definitions');
    assert.strictEqual(queryOf(fake.requests[0].url).get('repositoryId'), 'repo-1');
    assert.strictEqual(queryOf(fake.requests[1].url).get('continuationToken'), 'next');
  });
});

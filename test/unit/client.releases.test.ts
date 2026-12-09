import * as assert from 'assert';
import { releaseManagementUrl } from '../../src/api/client';
import { FakeFetch, json } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

const RM = '/contoso/My Project/_apis/release';

function hostOf(url: string): string {
  return new URL(url).host;
}

describe('AdoClient: releases', () => {
  describe('releaseManagementUrl', () => {
    it('maps dev.azure.com to vsrm.dev.azure.com', () => {
      assert.strictEqual(releaseManagementUrl('https://dev.azure.com/contoso'), 'https://vsrm.dev.azure.com/contoso');
      assert.strictEqual(releaseManagementUrl('https://dev.azure.com/contoso/'), 'https://vsrm.dev.azure.com/contoso');
    });

    it('maps {org}.visualstudio.com to {org}.vsrm.visualstudio.com', () => {
      assert.strictEqual(releaseManagementUrl('https://contoso.visualstudio.com'), 'https://contoso.vsrm.visualstudio.com');
      assert.strictEqual(releaseManagementUrl('https://contoso.vsrm.visualstudio.com'), 'https://contoso.vsrm.visualstudio.com');
    });
  });

  it('lists release pipelines on the vsrm host across continuation pages', async () => {
    const fake = new FakeFetch(
      () => json({ value: [{ id: 1, name: 'Web' }] }, 200, { 'x-ms-continuationtoken': '2' }),
      () => json({ value: [{ id: 2, name: 'Worker' }] }),
    );
    const defs = await makeClient(fake).listReleaseDefinitions();
    assert.deepStrictEqual(
      defs.map((d) => d.name),
      ['Web', 'Worker'],
    );
    assert.strictEqual(hostOf(fake.requests[0].url), 'vsrm.dev.azure.com');
    assert.strictEqual(pathOf(fake.requests[0].url), `${RM}/definitions`);
    assert.strictEqual(queryOf(fake.requests[0].url).get('queryOrder'), 'nameAscending');
    assert.strictEqual(queryOf(fake.requests[0].url).get('api-version'), '7.1');
    assert.strictEqual(queryOf(fake.requests[1].url).get('continuationToken'), '2');
  });

  it('gets one release pipeline', async () => {
    const fake = new FakeFetch(() => json({ id: 7, name: 'Web' }));
    await makeClient(fake).getReleaseDefinition(7);
    assert.strictEqual(pathOf(fake.requests[0].url), `${RM}/definitions/7`);
  });

  it('lists the newest releases of a pipeline with their stages', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 3 }] }));
    const releases = await makeClient(fake).listReleases(7, 5);
    assert.strictEqual(releases.length, 1);
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(pathOf(fake.requests[0].url), `${RM}/releases`);
    assert.strictEqual(q.get('definitionId'), '7');
    assert.strictEqual(q.get('$top'), '5');
    assert.strictEqual(q.get('$expand'), 'environments');
    assert.strictEqual(q.get('queryOrder'), 'descending');
  });

  it('gets a single release', async () => {
    const fake = new FakeFetch(() => json({ id: 3 }));
    await makeClient(fake).getRelease(3);
    assert.strictEqual(hostOf(fake.requests[0].url), 'vsrm.dev.azure.com');
    assert.strictEqual(pathOf(fake.requests[0].url), `${RM}/releases/3`);
  });

  it('creates a release with ReleaseStartMetadata', async () => {
    const fake = new FakeFetch(() => json({ id: 9, name: 'Release-9' }));
    const release = await makeClient(fake).createRelease({
      definitionId: 7,
      description: 'Hotfix',
      isDraft: false,
      reason: 'manual',
      artifacts: [{ alias: '_Web-CI', instanceReference: { id: '120', name: '20261208.2', sourceBranch: 'refs/heads/main' } }],
      manualEnvironments: ['Production'],
    });
    assert.strictEqual(release.name, 'Release-9');
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(pathOf(req.url), `${RM}/releases`);
    assert.deepStrictEqual(JSON.parse(req.body!), {
      definitionId: 7,
      description: 'Hotfix',
      isDraft: false,
      reason: 'manual',
      artifacts: [{ alias: '_Web-CI', instanceReference: { id: '120', name: '20261208.2', sourceBranch: 'refs/heads/main' } }],
      manualEnvironments: ['Production'],
    });
  });

  it('does not retry creating a release after a server error, so it cannot create two', async () => {
    const fake = new FakeFetch(() => json({ message: 'boom' }, 503));
    await assert.rejects(makeClient(fake).createRelease({ definitionId: 7, isDraft: false }));
    assert.strictEqual(fake.requests.length, 1);
  });

  it('deploys a stage by setting its status to inProgress', async () => {
    const fake = new FakeFetch(() => json({ id: 21, status: 'queued' }));
    await makeClient(fake).deployReleaseEnvironment(3, 21);
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(pathOf(req.url), `${RM}/releases/3/environments/21`);
    assert.deepStrictEqual(JSON.parse(req.body!), {
      status: 'inProgress',
      comment: null,
      scheduledDeploymentTime: null,
      variables: {},
    });
  });

  it('cancels a stage by setting its status to canceled', async () => {
    const fake = new FakeFetch(() => json({ id: 21, status: 'canceled' }));
    await makeClient(fake).cancelReleaseEnvironment(3, 21, 'wrong build');
    const body = JSON.parse(fake.requests[0].body!);
    assert.strictEqual(body.status, 'canceled');
    assert.strictEqual(body.comment, 'wrong build');
  });

  it('lists my pending approvals, including group approvals, using `top`', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 5, status: 'pending' }] }));
    const approvals = await makeClient(fake).listPendingApprovals('user-1', 50);
    assert.strictEqual(approvals.length, 1);
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(pathOf(fake.requests[0].url), `${RM}/approvals`);
    assert.strictEqual(q.get('assignedToFilter'), 'user-1');
    assert.strictEqual(q.get('statusFilter'), 'pending');
    assert.strictEqual(q.get('includeMyGroupApprovals'), 'true');
    assert.strictEqual(q.get('top'), '50');
    assert.ok(!q.has('$top'));
  });

  it('approves and rejects with PATCH', async () => {
    const fake = new FakeFetch(() => json({ id: 5 }));
    const client = makeClient(fake);
    await client.updateApproval(5, 'approved', 'Good to go!');
    await client.updateApproval(6, 'rejected');
    assert.strictEqual(fake.requests[0].method, 'PATCH');
    assert.strictEqual(pathOf(fake.requests[0].url), `${RM}/approvals/5`);
    assert.deepStrictEqual(JSON.parse(fake.requests[0].body!), { status: 'approved', comments: 'Good to go!' });
    assert.deepStrictEqual(JSON.parse(fake.requests[1].body!), { status: 'rejected', comments: '' });
  });

  it('lists successful runs of a build pipeline, optionally in another project', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 120 }] }));
    const client = makeClient(fake);
    await client.listSuccessfulBuilds(42, 10);
    await client.listSuccessfulBuilds(42, 10, 'proj-guid');
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(hostOf(fake.requests[0].url), 'dev.azure.com');
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/My Project/_apis/build/builds');
    assert.strictEqual(q.get('definitions'), '42');
    assert.strictEqual(q.get('statusFilter'), 'completed');
    assert.strictEqual(q.get('resultFilter'), 'succeeded,partiallySucceeded');
    assert.strictEqual(q.get('$top'), '10');
    assert.strictEqual(pathOf(fake.requests[1].url), '/contoso/proj-guid/_apis/build/builds');
  });
});

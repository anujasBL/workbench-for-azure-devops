import * as assert from 'assert';
import { isAzureDevOpsHost } from '../../src/api/client';
import { AdoError } from '../../src/api/errors';
import { HttpClient } from '../../src/api/http';
import { empty, FakeCredentials, FakeFetch, harness, json, text } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

const ORG = 'https://dev.azure.com/contoso';
const P = '/contoso/My Project/_apis';

describe('AdoClient: runs, approvals and artifacts', () => {
  it('starts a YAML run with parameters, skipped stages and variables', async () => {
    const fake = new FakeFetch(() => json({ id: 42, name: '20261210.1', state: 'inProgress' }));
    const run = await makeClient(fake).runPipeline(7, {
      resources: { repositories: { self: { refName: 'refs/heads/main' } } },
      templateParameters: { environment: 'prod' },
      stagesToSkip: ['Test'],
      variables: { verbose: { value: 'true', isSecret: false } },
    });
    assert.strictEqual(run.id, 42);
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(pathOf(req.url), `${P}/pipelines/7/runs`);
    const body = JSON.parse(req.body ?? '{}');
    assert.strictEqual(body.previewRun, false);
    assert.deepStrictEqual(body.stagesToSkip, ['Test']);
    assert.deepStrictEqual(body.templateParameters, { environment: 'prod' });
    assert.deepStrictEqual(body.resources.repositories.self, { refName: 'refs/heads/main' });
  });

  it('does not retry a failed run request, but retries a preview', async () => {
    const run = new FakeFetch(() => empty(503), () => json({ id: 1 }));
    await assert.rejects(makeClient(run).runPipeline(7, {}));
    assert.strictEqual(run.requests.length, 1);

    const preview = new FakeFetch(() => empty(503), () => json({ id: -1, finalYaml: 'stages: []' }));
    const res = await makeClient(preview).previewPipeline(7, {});
    assert.strictEqual(res.finalYaml, 'stages: []');
    assert.strictEqual(preview.requests.length, 2);
    assert.strictEqual(JSON.parse(preview.requests[1].body ?? '{}').previewRun, true);
  });

  it('reads a file at the tip of a branch and returns undefined when it is missing', async () => {
    const fake = new FakeFetch(() => json({ path: '/azure-pipelines.yml', content: 'trigger: none' }), () => json({ message: 'nope' }, 404));
    const client = makeClient(fake);
    assert.strictEqual(await client.getFileAtBranch('repo-1', '/azure-pipelines.yml', 'refs/heads/feature/x'), 'trigger: none');
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(pathOf(fake.requests[0].url), `${P}/git/repositories/repo-1/items`);
    assert.strictEqual(q.get('versionDescriptor.version'), 'feature/x');
    assert.strictEqual(q.get('versionDescriptor.versionType'), 'branch');
    assert.strictEqual(q.get('includeContent'), 'true');
    assert.strictEqual(await client.getFileAtBranch('repo-1', '/missing.yml', 'main'), undefined);
  });

  it('re-runs a stage with PATCH and the stage name in the path', async () => {
    const fake = new FakeFetch(() => empty(204));
    await makeClient(fake).retryStage(5, 'Deploy Prod', true);
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(pathOf(req.url), `${P}/build/builds/5/stages/Deploy Prod`);
    assert.deepStrictEqual(JSON.parse(req.body ?? '{}'), { state: 'retry', forceRetryAllJobs: true });
  });

  it('lists artifacts', async () => {
    const fake = new FakeFetch(() => json({ count: 1, value: [{ id: 3, name: 'drop' }] }));
    const artifacts = await makeClient(fake).listArtifacts(5);
    assert.deepStrictEqual(artifacts.map((a) => a.name), ['drop']);
    assert.strictEqual(pathOf(fake.requests[0].url), `${P}/build/builds/5/artifacts`);
  });

  it('gets approvals by id with their steps, and skips the call for no ids', async () => {
    const fake = new FakeFetch(() => json({ count: 1, value: [{ id: 'a1', status: 'pending' }] }));
    const client = makeClient(fake);
    assert.deepStrictEqual(await client.getPipelineApprovals([]), []);
    assert.strictEqual(fake.requests.length, 0);
    const approvals = await client.getPipelineApprovals(['a1', 'a2']);
    assert.strictEqual(approvals[0].id, 'a1');
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(pathOf(fake.requests[0].url), `${P}/pipelines/approvals`);
    assert.strictEqual(q.get('approvalIds'), 'a1,a2');
    assert.strictEqual(q.get('$expand'), 'steps');
  });

  it('lists my pending approvals', async () => {
    const fake = new FakeFetch(() => json([{ id: 'a1', status: 'pending' }]));
    const approvals = await makeClient(fake).listMyPipelineApprovals('user-1');
    assert.strictEqual(approvals.length, 1);
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(q.get('state'), 'pending');
    assert.strictEqual(q.get('userIds'), 'user-1');
  });

  it('approves, rejects and reassigns with one PATCH', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 'a1', status: 'approved' }] }));
    await makeClient(fake).updatePipelineApprovals([
      { approvalId: 'a1', status: 'approved', comment: 'ok' },
      { approvalId: 'a2', assignedApprover: { id: 'me' }, reassignTo: { id: 'you' } },
    ]);
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(pathOf(req.url), `${P}/pipelines/approvals`);
    assert.deepStrictEqual(JSON.parse(req.body ?? '[]'), [
      { approvalId: 'a1', status: 'approved', comment: 'ok' },
      { approvalId: 'a2', assignedApprover: { id: 'me' }, reassignTo: { id: 'you' } },
    ]);
  });
});

describe('AdoClient: release actions', () => {
  it('abandons a release on the vsrm host', async () => {
    const fake = new FakeFetch(() => json({ id: 12, status: 'abandoned' }));
    await makeClient(fake).abandonRelease(12, 'superseded');
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(new URL(req.url).host, 'vsrm.dev.azure.com');
    assert.strictEqual(pathOf(req.url), `${P}/release/releases/12`);
    assert.deepStrictEqual(JSON.parse(req.body ?? '{}'), { status: 'abandoned', manualEnvironments: null, comment: 'superseded' });
  });

  it('reads a task log from the documented path, or a logUrl on the release host only', async () => {
    const fake = new FakeFetch(() => text('log text'));
    const client = makeClient(fake);
    const ids = { releaseId: 12, environmentId: 3, phaseId: 4, taskId: 5 };
    assert.strictEqual(await client.getReleaseTaskLog(ids), 'log text');
    assert.strictEqual(pathOf(fake.requests[0].url), `${P}/release/releases/12/environments/3/deployPhases/4/tasks/5/logs`);

    await client.getReleaseTaskLog(ids, 'https://vsrm.dev.azure.com/contoso/x/_apis/release/releases/12/logs/abc');
    assert.strictEqual(pathOf(fake.requests[1].url), '/contoso/x/_apis/release/releases/12/logs/abc');

    await client.getReleaseTaskLog(ids, 'https://example.com/steal');
    assert.strictEqual(new URL(fake.requests[2].url).host, 'vsrm.dev.azure.com');
    await client.getReleaseTaskLog(ids, 'http://vsrm.dev.azure.com/contoso/x');
    assert.strictEqual(new URL(fake.requests[3].url).protocol, 'https:');
  });
});

describe('isAzureDevOpsHost', () => {
  const yes = (u: string, org = ORG) => assert.strictEqual(isAzureDevOpsHost(new URL(u), org), true, u);
  const no = (u: string, org = ORG) => assert.strictEqual(isAzureDevOpsHost(new URL(u), org), false, u);

  it('trusts Azure DevOps hosts over https', () => {
    yes('https://dev.azure.com/contoso/_apis/x');
    yes('https://artifacts.dev.azure.com/contoso/_apis/x');
    yes('https://contoso.visualstudio.com/_apis/x');
    yes('https://ado.contoso.example/_apis/x', 'https://ado.contoso.example');
  });

  it('does not trust other hosts, look-alikes or http', () => {
    no('https://blob.core.windows.net/container/file');
    no('https://dev.azure.com.evil.example/x');
    no('https://evildev.azure.com/x');
    no('https://visualstudio.com.evil.example/x');
    no('http://dev.azure.com/contoso');
  });
});

describe('HttpClient.fetchFile', () => {
  const trusted = (u: URL) => u.hostname === 'dev.azure.com';

  it('sends the token to trusted hosts and not to the storage it redirects to', async () => {
    const fake = new FakeFetch(
      () => empty(302, { location: 'https://blob.core.windows.net/c/drop.zip?sig=abc' }),
      () => text('zip bytes'),
    );
    const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
    const res = await http.fetchFile(`${ORG}/_apis/build/builds/5/artifacts?artifactName=drop`, trusted);
    assert.strictEqual(await res.text(), 'zip bytes');
    assert.strictEqual(fake.requests.length, 2);
    assert.ok(fake.requests[0].headers.Authorization?.startsWith('Bearer '));
    assert.strictEqual(fake.requests[1].url, 'https://blob.core.windows.net/c/drop.zip?sig=abc');
    assert.strictEqual(fake.requests[1].headers.Authorization, undefined);
  });

  it('refuses http, including after a redirect', async () => {
    const fake = new FakeFetch(() => empty(302, { location: 'http://dev.azure.com/contoso/file' }));
    const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
    await assert.rejects(http.fetchFile('http://dev.azure.com/contoso/file', trusted), AdoError);
    assert.strictEqual(fake.requests.length, 0);
    await assert.rejects(http.fetchFile(`${ORG}/file`, trusted), AdoError);
    assert.strictEqual(fake.requests.length, 1);
  });

  it('gives up after too many redirects', async () => {
    const fake = new FakeFetch(() => empty(302, { location: `${ORG}/again` }));
    const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
    await assert.rejects(http.fetchFile(`${ORG}/file`, trusted), /too many times/);
    assert.strictEqual(fake.requests.length, 6);
  });

  it('reports a failed download as an error', async () => {
    const fake = new FakeFetch(() => json({ message: 'Artifact not found' }, 404));
    const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
    await assert.rejects(http.fetchFile(`${ORG}/file`, trusted), (e: unknown) => e instanceof AdoError && e.kind === 'notFound');
  });
});

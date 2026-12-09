import * as assert from 'assert';
import { POLICY_EVALUATIONS_API_VERSION, pullRequestPolicyArtifactId } from '../../src/api/client';
import { empty, FakeFetch, json } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

describe('AdoClient: create pull request, policies, teams and sprints', () => {
  it('creates a pull request with iterations enabled and does not retry it on 503', async () => {
    const fake = new FakeFetch(() => empty(503));
    const client = makeClient(fake);
    await assert.rejects(
      client.createPullRequest('repo-1', {
        sourceRefName: 'refs/heads/x',
        targetRefName: 'refs/heads/main',
        title: 'T',
        isDraft: false,
        reviewers: [{ id: 'r1' }],
        workItemRefs: [{ id: '5' }],
      }),
    );
    assert.strictEqual(fake.requests.length, 1, 'a non-idempotent POST must not be repeated');
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(pathOf(req.url), '/contoso/My Project/_apis/git/repositories/repo-1/pullrequests');
    assert.strictEqual(queryOf(req.url).get('supportsIterations'), 'true');
    assert.strictEqual(queryOf(req.url).get('api-version'), '7.1');
    assert.deepStrictEqual(JSON.parse(req.body!), {
      sourceRefName: 'refs/heads/x',
      targetRefName: 'refs/heads/main',
      title: 'T',
      isDraft: false,
      reviewers: [{ id: 'r1' }],
      workItemRefs: [{ id: '5' }],
    });
  });

  it('searches pull requests by source branch', async () => {
    const fake = new FakeFetch(() => json({ value: [] }));
    await makeClient(fake).listPullRequests('repo-1', { sourceRefName: 'refs/heads/x' });
    assert.strictEqual(queryOf(fake.requests[0].url).get('searchCriteria.sourceRefName'), 'refs/heads/x');
  });

  it('lists policy evaluations with the CodeReview artifact id and the preview version', async () => {
    const fake = new FakeFetch(
      () => json([{ evaluationId: 'e1', status: 'approved', configuration: { id: 1, type: { id: 't' } } }]),
      () => json({ value: [{ evaluationId: 'e2' }], count: 1 }),
    );
    const client = makeClient(fake);
    const bare = await client.listPolicyEvaluations('proj-guid', 42);
    assert.deepStrictEqual(bare.map((r) => r.evaluationId), ['e1']);
    const wrapped = await client.listPolicyEvaluations('proj-guid', 42);
    assert.deepStrictEqual(wrapped.map((r) => r.evaluationId), ['e2']);
    const req = fake.requests[0];
    assert.strictEqual(pathOf(req.url), '/contoso/My Project/_apis/policy/evaluations');
    assert.strictEqual(queryOf(req.url).get('artifactId'), 'vstfs:///CodeReview/CodeReviewId/proj-guid/42');
    assert.strictEqual(queryOf(req.url).get('api-version'), POLICY_EVALUATIONS_API_VERSION);
    assert.strictEqual(pullRequestPolicyArtifactId('p', 1), 'vstfs:///CodeReview/CodeReviewId/p/1');
  });

  it('lists my teams and team members', async () => {
    const fake = new FakeFetch(
      () => json({ value: [{ id: 't1', name: 'Team' }], count: 1 }),
      () => json({ value: [{ identity: { id: 'u1', displayName: 'Ana' } }], count: 1 }),
    );
    const client = makeClient(fake);
    const teams = await client.listTeams(true);
    assert.strictEqual(teams[0].name, 'Team');
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/_apis/projects/My Project/teams');
    assert.strictEqual(queryOf(fake.requests[0].url).get('$mine'), 'true');
    const members = await client.getTeamMembers('t1');
    assert.strictEqual(members[0].identity.displayName, 'Ana');
    assert.strictEqual(pathOf(fake.requests[1].url), '/contoso/_apis/projects/My Project/teams/t1/members');
  });

  it('reads the current iteration from "value" or "values"', async () => {
    const fake = new FakeFetch(
      () => json({ count: 1, value: [{ id: 'i1', name: 'Sprint 1' }] }),
      () => json({ count: 1, values: [{ id: 'i2', name: 'Sprint 2' }] }),
      () => json({ count: 0, value: [] }),
    );
    const client = makeClient(fake);
    assert.strictEqual((await client.getCurrentIteration('My Team'))?.id, 'i1');
    assert.strictEqual((await client.getCurrentIteration('My Team'))?.id, 'i2');
    assert.strictEqual(await client.getCurrentIteration('My Team'), undefined);
    const req = fake.requests[0];
    assert.strictEqual(pathOf(req.url), '/contoso/My Project/My Team/_apis/work/teamsettings/iterations');
    assert.strictEqual(queryOf(req.url).get('$timeframe'), 'current');
  });

  it('reads the work items of an iteration', async () => {
    const fake = new FakeFetch(() =>
      json({ workItemRelations: [{ rel: null, source: null, target: { id: 1 } }, { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 1 }, target: { id: 2 } }] }),
    );
    const relations = await makeClient(fake).getIterationWorkItems('team-id', 'iter-id');
    assert.strictEqual(relations.length, 2);
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/My Project/team-id/_apis/work/teamsettings/iterations/iter-id/workitems');
  });
});

import * as assert from 'assert';
import { WORK_ITEM_COMMENTS_API_VERSION } from '../../src/api/client';
import { FakeFetch, json } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

const WIT = '/contoso/My Project/_apis/wit';

describe('AdoClient: work items', () => {
  it('runs WIQL in the project with $top', async () => {
    const fake = new FakeFetch(() => json({ queryType: 'flat', workItems: [{ id: 1 }] }));
    const res = await makeClient(fake).queryByWiql('SELECT [System.Id] FROM WorkItems', 50);
    assert.deepStrictEqual(res.workItems, [{ id: 1 }]);
    assert.strictEqual(fake.requests[0].method, 'POST');
    assert.strictEqual(pathOf(fake.requests[0].url), `${WIT}/wiql`);
    assert.strictEqual(queryOf(fake.requests[0].url).get('$top'), '50');
    assert.deepStrictEqual(JSON.parse(fake.requests[0].body!), { query: 'SELECT [System.Id] FROM WorkItems' });
  });

  it('runs a saved query by id', async () => {
    const fake = new FakeFetch(() => json({ workItems: [] }));
    await makeClient(fake).runSavedQuery('q-1');
    assert.strictEqual(fake.requests[0].method, 'GET');
    assert.strictEqual(pathOf(fake.requests[0].url), `${WIT}/wiql/q-1`);
  });

  it('lists query folders one level deep', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 'f', name: 'My Queries', isFolder: true }] }), () => json({ id: 'f', children: [] }));
    const client = makeClient(fake);
    assert.strictEqual((await client.listQueryRoots())[0].name, 'My Queries');
    await client.getQueryFolder('f');
    assert.strictEqual(pathOf(fake.requests[0].url), `${WIT}/queries`);
    assert.strictEqual(queryOf(fake.requests[0].url).get('$depth'), '1');
    assert.strictEqual(pathOf(fake.requests[1].url), `${WIT}/queries/f`);
  });

  it('gets a work item with relations', async () => {
    const fake = new FakeFetch(() => json({ id: 5, fields: {}, relations: [] }));
    await makeClient(fake).getWorkItem(5);
    assert.strictEqual(pathOf(fake.requests[0].url), `${WIT}/workitems/5`);
    assert.strictEqual(queryOf(fake.requests[0].url).get('$expand'), 'relations');
  });

  it('lists the states of a work item type', async () => {
    const fake = new FakeFetch(() => json({ value: [{ name: 'New', category: 'Proposed' }] }));
    const states = await makeClient(fake).getWorkItemTypeStates('User Story');
    assert.strictEqual(states[0].name, 'New');
    assert.strictEqual(pathOf(fake.requests[0].url), `${WIT}/workitemtypes/User Story/states`);
  });

  it('updates with a JSON patch document', async () => {
    const fake = new FakeFetch(() => json({ id: 5, fields: {} }));
    await makeClient(fake).updateWorkItem(5, [
      { op: 'test', path: '/rev', value: 3 },
      { op: 'add', path: '/fields/System.State', value: 'Active' },
    ]);
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(req.headers['Content-Type'], 'application/json-patch+json');
    assert.deepStrictEqual(JSON.parse(req.body!), [
      { op: 'test', path: '/rev', value: 3 },
      { op: 'add', path: '/fields/System.State', value: 'Active' },
    ]);
  });

  it('adds artifact links as relations', async () => {
    const fake = new FakeFetch(() => json({ id: 5, fields: {} }));
    await makeClient(fake).addArtifactLink(5, 'vstfs:///Git/Commit/p%2Fr%2Fabc', 'Fixed in Commit');
    assert.deepStrictEqual(JSON.parse(fake.requests[0].body!), [
      {
        op: 'add',
        path: '/relations/-',
        value: { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/p%2Fr%2Fabc', attributes: { name: 'Fixed in Commit' } },
      },
    ]);
  });

  it('reads and adds comments with the preview api-version', async () => {
    const fake = new FakeFetch(
      () => json({ comments: [{ id: 1, text: 'a' }, { id: 2, text: 'b', isDeleted: true }] }),
      () => json({ id: 3, text: '<div>hi</div>' }),
    );
    const client = makeClient(fake);
    const comments = await client.getWorkItemComments(5);
    assert.deepStrictEqual(
      comments.map((c) => c.id),
      [1],
    );
    await client.addWorkItemComment(5, '<div>hi</div>');
    for (const req of fake.requests) {
      assert.strictEqual(pathOf(req.url), `${WIT}/workItems/5/comments`);
      assert.strictEqual(queryOf(req.url).get('api-version'), WORK_ITEM_COMMENTS_API_VERSION);
    }
    assert.deepStrictEqual(JSON.parse(fake.requests[1].body!), { text: '<div>hi</div>' });
  });
});

import * as assert from 'assert';
import { isAdoError } from '../../src/api/errors';
import { FakeFetch, json } from './helpers/fakeFetch';
import { makeClient, pathOf, queryOf } from './client.test';

const PAGES = '/contoso/My Project/_apis/wiki/wikis/w1/pages';

describe('AdoClient: wiki', () => {
  it('lists the wikis of the project', async () => {
    const fake = new FakeFetch(() => json({ value: [{ id: 'w1', name: 'Fabrikam.wiki', type: 'projectWiki' }] }));
    const wikis = await makeClient(fake).listWikis();
    assert.strictEqual(wikis[0].name, 'Fabrikam.wiki');
    assert.strictEqual(pathOf(fake.requests[0].url), '/contoso/My Project/_apis/wiki/wikis');
  });

  it('gets the whole page tree without content', async () => {
    const fake = new FakeFetch(() => json({ path: '/', subPages: [] }));
    await makeClient(fake).getWikiPageTree({ id: 'w1' });
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(pathOf(fake.requests[0].url), PAGES);
    assert.strictEqual(q.get('path'), '/');
    assert.strictEqual(q.get('recursionLevel'), 'full');
    assert.strictEqual(q.get('includeContent'), 'false');
    assert.strictEqual(q.get('versionDescriptor.version'), null);
  });

  it('reads a code wiki page from its branch, with the ETag', async () => {
    const fake = new FakeFetch(() => json({ path: '/Setup', content: '# Setup' }, 200, { etag: '"abc"' }));
    const { page, eTag } = await makeClient(fake).getWikiPage({ id: 'w1', branch: 'main' }, '/Setup');
    assert.strictEqual(page.content, '# Setup');
    assert.strictEqual(eTag, '"abc"');
    const q = queryOf(fake.requests[0].url);
    assert.strictEqual(q.get('path'), '/Setup');
    assert.strictEqual(q.get('includeContent'), 'true');
    assert.strictEqual(q.get('versionDescriptor.version'), 'main');
    assert.strictEqual(q.get('versionDescriptor.versionType'), 'branch');
  });

  it('updates a page with If-Match and a comment, once', async () => {
    const fake = new FakeFetch(() => json({ path: '/Setup' }, 200, { etag: '"def"' }));
    const saved = await makeClient(fake).putWikiPage({ id: 'w1' }, '/Setup', 'new text', { eTag: '"abc"', comment: 'Updated Setup' });
    const req = fake.requests[0];
    assert.strictEqual(req.method, 'PUT');
    assert.strictEqual(req.headers['If-Match'], '"abc"');
    assert.deepStrictEqual(JSON.parse(req.body!), { content: 'new text' });
    assert.strictEqual(queryOf(req.url).get('comment'), 'Updated Setup');
    assert.strictEqual(saved.eTag, '"def"');
  });

  it('creates a page without If-Match', async () => {
    const fake = new FakeFetch(() => json({ path: '/New' }, 201, { etag: '"1"' }));
    await makeClient(fake).putWikiPage({ id: 'w1' }, '/New', '');
    assert.strictEqual(fake.requests[0].headers['If-Match'], undefined);
  });

  it('reports a stale ETag as a 412 conflict without retrying', async () => {
    const fake = new FakeFetch(() => json({ message: 'The page was changed.' }, 412));
    await assert.rejects(makeClient(fake).putWikiPage({ id: 'w1' }, '/Setup', 'x', { eTag: '"old"' }), (e: unknown) => {
      assert.ok(isAdoError(e));
      assert.strictEqual(e.kind, 'conflict');
      assert.strictEqual(e.status, 412);
      return true;
    });
    assert.strictEqual(fake.requests.length, 1);
  });

  it('does not let extra headers replace Authorization', async () => {
    const fake = new FakeFetch(() => json({ path: '/Setup' }));
    await makeClient(fake).http.request('_apis/x', { headers: { Authorization: 'Basic evil', 'If-Match': '"1"' } });
    assert.ok(fake.requests[0].headers.Authorization.startsWith('Bearer '));
    assert.strictEqual(fake.requests[0].headers['If-Match'], '"1"');
  });
});

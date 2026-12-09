import * as assert from 'assert';
import { AdoClient } from '../../src/api/client';
import { FakeCredentials, FakeFetch, harness, json } from './helpers/fakeFetch';

const ORG = 'https://dev.azure.com/contoso';

export function makeClient(fake: FakeFetch, project = 'My Project'): AdoClient {
  return new AdoClient(ORG, project, new FakeCredentials(), harness(fake).options);
}

export function pathOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname);
}

export function queryOf(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

describe('AdoClient: connection', () => {
  it('reads the current user from connectionData without an api-version and caches it', async () => {
    const fake = new FakeFetch(() =>
      json({
        authenticatedUser: {
          id: 'user-1',
          providerDisplayName: 'Ada Lovelace',
          properties: { Account: { $type: 'System.String', $value: 'ada@contoso.com' } },
        },
      }),
    );
    const client = makeClient(fake);
    const u1 = await client.getCurrentUser();
    const u2 = await client.getCurrentUser();
    assert.deepStrictEqual(u1, { id: 'user-1', displayName: 'Ada Lovelace', uniqueName: 'ada@contoso.com' });
    assert.strictEqual(u1, u2);
    assert.strictEqual(fake.requests.length, 1);
    assert.strictEqual(fake.requests[0].url, `${ORG}/_apis/connectionData`);
  });

  it('does not cache a failed current-user lookup', async () => {
    const fake = new FakeFetch(
      () => json({ message: 'boom' }, 400),
      () => json({ authenticatedUser: { id: 'u', providerDisplayName: 'U' } }),
    );
    const client = makeClient(fake);
    await assert.rejects(client.getCurrentUser());
    assert.strictEqual((await client.getCurrentUser()).id, 'u');
  });

  it('encodes the project and repository names in repository lookups', async () => {
    const fake = new FakeFetch(() => json({ id: 'r1', name: 'My Repo', project: { id: 'p1', name: 'My Project' } }));
    const client = makeClient(fake);
    const repo = await client.getRepository('My Repo');
    assert.strictEqual(repo.id, 'r1');
    assert.ok(fake.requests[0].url.startsWith(`${ORG}/My%20Project/_apis/git/repositories/My%20Repo?`));
  });
});

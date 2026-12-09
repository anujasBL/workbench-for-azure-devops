import * as assert from 'assert';
import { AdoError } from '../../src/api/errors';
import { describeUrl, HttpClient, parseRetryAfter } from '../../src/api/http';
import { empty, FakeCredentials, FakeFetch, harness, json, text } from './helpers/fakeFetch';

const ORG = 'https://dev.azure.com/contoso';

async function rejectsWith(p: Promise<unknown>, kind: string, status?: number): Promise<AdoError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof AdoError, `expected AdoError, got ${e}`);
    assert.strictEqual(e.kind, kind);
    if (status !== undefined) {
      assert.strictEqual(e.status, status);
    }
    return e;
  }
  assert.fail('expected the promise to reject');
}

describe('HttpClient', () => {
  describe('URL building', () => {
    const http = new HttpClient(ORG, new FakeCredentials());

    it('joins the base URL and path and adds api-version', () => {
      assert.strictEqual(
        http.buildUrl('/Fabrikam/_apis/git/repositories', undefined, '7.1'),
        'https://dev.azure.com/contoso/Fabrikam/_apis/git/repositories?api-version=7.1',
      );
    });

    it('encodes query values, joins arrays and skips undefined/null', () => {
      const url = new URL(
        http.buildUrl('_apis/x', { a: 'b c', ids: [1, 2, 3], skip: undefined, nothing: null, flag: true }, '7.1'),
      );
      assert.strictEqual(url.searchParams.get('a'), 'b c');
      assert.strictEqual(url.searchParams.get('ids'), '1,2,3');
      assert.strictEqual(url.searchParams.get('flag'), 'true');
      assert.ok(!url.searchParams.has('skip'));
      assert.ok(!url.searchParams.has('nothing'));
    });

    it('omits api-version when null and keeps one already in an absolute URL', () => {
      assert.strictEqual(http.buildUrl('_apis/connectionData', undefined, null), `${ORG}/_apis/connectionData`);
      assert.strictEqual(
        http.buildUrl('https://dev.azure.com/contoso/_apis/x?api-version=6.0', undefined, '7.1'),
        'https://dev.azure.com/contoso/_apis/x?api-version=6.0',
      );
    });
  });

  describe('requests', () => {
    it('sends the authorization header, JSON body and api-version', async () => {
      const fake = new FakeFetch(() => json({ ok: true }));
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), h.options);
      const res = await http.request<{ ok: boolean }>('_apis/x', { method: 'POST', body: { a: 1 } });
      assert.deepStrictEqual(res, { ok: true });
      const req = fake.requests[0];
      assert.strictEqual(req.method, 'POST');
      assert.strictEqual(req.headers.Authorization, 'Bearer secret-token-value-1');
      assert.strictEqual(req.headers['Content-Type'], 'application/json');
      assert.strictEqual(req.headers['X-TFS-FedAuthRedirect'], 'Suppress');
      assert.strictEqual(req.body, '{"a":1}');
      assert.ok(req.url.endsWith('api-version=7.1'));
    });

    it('supports custom content types and text responses', async () => {
      const fake = new FakeFetch(() => text('line 1\nline 2'), () => json({ id: 1 }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const log = await http.request<string>('_apis/log', { responseType: 'text' });
      assert.strictEqual(log, 'line 1\nline 2');
      assert.strictEqual(fake.requests[0].headers.Accept, 'text/plain');

      await http.request('_apis/wi', { method: 'PATCH', body: [], contentType: 'application/json-patch+json' });
      assert.strictEqual(fake.requests[1].headers['Content-Type'], 'application/json-patch+json');
    });

    it('maps a non-JSON body on a JSON request to an AdoError', async () => {
      const fake = new FakeFetch(() => text('<html>proxy error</html>'));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      await rejectsWith(http.request('_apis/x'), 'unknown', 200);
    });

    it('returns undefined for 204 No Content', async () => {
      const fake = new FakeFetch(() => empty(204));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      assert.strictEqual(await http.request('_apis/x', { method: 'DELETE' }), undefined);
    });
  });

  describe('retries and rate limits', () => {
    it('retries a 429 after the Retry-After delay', async () => {
      const fake = new FakeFetch(
        () => json({ message: 'TF400733' }, 429, { 'Retry-After': '7' }),
        () => json({ value: 1 }),
      );
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), h.options);
      assert.deepStrictEqual(await http.request('_apis/x'), { value: 1 });
      assert.strictEqual(fake.requests.length, 2);
      assert.deepStrictEqual(h.sleeps, [7000]);
    });

    it('backs off exponentially on 5xx without Retry-After', async () => {
      const fake = new FakeFetch(
        () => empty(503),
        () => empty(502),
        () => json({ ok: true }),
      );
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), { ...h.options, baseDelayMs: 100 });
      await http.request('_apis/x');
      assert.deepStrictEqual(h.sleeps, [100, 200]);
    });

    it('gives up after maxRetries and reports a rate limit error', async () => {
      const fake = new FakeFetch(() => json({ message: 'slow down' }, 429, { 'Retry-After': '1' }));
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), { ...h.options, maxRetries: 2 });
      const err = await rejectsWith(http.request('_apis/x'), 'rateLimited', 429);
      assert.strictEqual(err.message, 'slow down');
      assert.strictEqual(fake.requests.length, 3);
    });

    it('caps the Retry-After wait at maxDelayMs', async () => {
      const fake = new FakeFetch(() => empty(429, { 'Retry-After': '3600' }), () => json({}));
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), { ...h.options, maxDelayMs: 30_000 });
      await http.request('_apis/x');
      assert.deepStrictEqual(h.sleeps, [30_000]);
    });

    it('delays the next request when a successful response carries Retry-After', async () => {
      const fake = new FakeFetch(() => json({}, 200, { 'Retry-After': '5' }), () => json({}));
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), h.options);
      await http.request('_apis/a');
      assert.deepStrictEqual(h.sleeps, []);
      await http.request('_apis/b');
      assert.deepStrictEqual(h.sleeps, [5000]);
    });

    it('retries network failures and then reports a network error', async () => {
      const fake = new FakeFetch(() => new TypeError('fetch failed'));
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), { ...h.options, maxRetries: 1, baseDelayMs: 10 });
      await rejectsWith(http.request('_apis/x'), 'network');
      assert.strictEqual(fake.requests.length, 2);
    });

    it('does not retry POST or PATCH after a 5xx or network error, so nothing is created twice', async () => {
      for (const method of ['POST', 'PATCH'] as const) {
        const fake = new FakeFetch(() => empty(502));
        const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
        await rejectsWith(http.request('_apis/x', { method, body: {} }), 'server', 502);
        assert.strictEqual(fake.requests.length, 1, method);

        const netFake = new FakeFetch(() => new TypeError('socket hang up'));
        const netHttp = new HttpClient(ORG, new FakeCredentials(), harness(netFake).options);
        await rejectsWith(netHttp.request('_apis/x', { method, body: {} }), 'network');
        assert.strictEqual(netFake.requests.length, 1, method);
      }
    });

    it('still retries POST after a 429, and honours an explicit idempotent flag', async () => {
      const fake = new FakeFetch(() => empty(429, { 'Retry-After': '1' }), () => json({ id: 1 }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      await http.request('_apis/x', { method: 'POST', body: {} });
      assert.strictEqual(fake.requests.length, 2);

      const fake2 = new FakeFetch(() => empty(503), () => json({ id: 1 }));
      const http2 = new HttpClient(ORG, new FakeCredentials(), harness(fake2).options);
      await http2.request('_apis/wit/workitemsbatch', { method: 'POST', body: {}, idempotent: true });
      assert.strictEqual(fake2.requests.length, 2);
    });

    it('retries PUT (idempotent) after a 5xx', async () => {
      const fake = new FakeFetch(() => empty(500), () => json({ vote: 10 }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      await http.request('_apis/x', { method: 'PUT', body: { vote: 10 } });
      assert.strictEqual(fake.requests.length, 2);
    });

    it('does not retry client errors', async () => {
      const fake = new FakeFetch(() => json({ message: 'bad', typeKey: 'InvalidArgumentValueException' }, 400));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const err = await rejectsWith(http.request('_apis/x'), 'validation', 400);
      assert.strictEqual(err.typeKey, 'InvalidArgumentValueException');
      assert.strictEqual(fake.requests.length, 1);
    });
  });

  describe('errors', () => {
    it('refreshes credentials once on 401 and retries', async () => {
      const fake = new FakeFetch(() => empty(401), () => json({ ok: true }));
      const creds = new FakeCredentials();
      const http = new HttpClient(ORG, creds, harness(fake).options);
      await http.request('_apis/x');
      assert.strictEqual(creds.unauthorizedCalls, 1);
      assert.strictEqual(fake.requests[1].headers.Authorization, 'Bearer secret-token-value-2');
    });

    it('reports an auth error when the retry is also rejected', async () => {
      const fake = new FakeFetch(() => empty(401));
      const creds = new FakeCredentials();
      const http = new HttpClient(ORG, creds, harness(fake).options);
      await rejectsWith(http.request('_apis/x'), 'auth', 401);
      assert.strictEqual(fake.requests.length, 2);
    });

    it('treats the 203 sign-in page as an auth failure', async () => {
      const fake = new FakeFetch(() => new Response('<html>Sign in</html>', { status: 203, headers: { 'content-type': 'text/html' } }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      await rejectsWith(http.request('_apis/x'), 'auth', 203);
    });

    it('maps 403 and 404 and uses the server message', async () => {
      const http403 = new HttpClient(ORG, new FakeCredentials(), harness(new FakeFetch(() => json({ message: 'no access' }, 403))).options);
      const e403 = await rejectsWith(http403.request('_apis/x'), 'forbidden', 403);
      assert.strictEqual(e403.message, 'no access');

      const http404 = new HttpClient(
        ORG,
        new FakeCredentials(),
        harness(new FakeFetch(() => json({ message: 'TF401019: repo not found', typeKey: 'GitRepositoryNotFoundException' }, 404))).options,
      );
      const e404 = await rejectsWith(http404.request('_apis/x'), 'notFound', 404);
      assert.strictEqual(e404.typeKey, 'GitRepositoryNotFoundException');
    });

    it('falls back to the status line when the body is not JSON', async () => {
      const fake = new FakeFetch(() => new Response('<html/>', { status: 409, statusText: 'Conflict', headers: { 'content-type': 'text/html' } }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const err = await rejectsWith(http.request('_apis/x'), 'conflict', 409);
      assert.strictEqual(err.message, '409 Conflict');
    });

    it('reports cancellation', async () => {
      const controller = new AbortController();
      controller.abort();
      const fake = new FakeFetch(() => Object.assign(new Error('aborted'), { name: 'AbortError' }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      await rejectsWith(http.request('_apis/x', { signal: controller.signal }), 'cancelled');
    });
  });

  describe('paging', () => {
    it('follows x-ms-continuationtoken until it disappears', async () => {
      const fake = new FakeFetch(
        () => json({ value: [1, 2] }, 200, { 'x-ms-continuationtoken': 'abc' }),
        () => json({ value: [3] }),
      );
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const items = await http.getAllByContinuationToken<number>('_apis/build/builds', { query: { $top: 2 } });
      assert.deepStrictEqual(items, [1, 2, 3]);
      assert.ok(!new URL(fake.requests[0].url).searchParams.has('continuationToken'));
      assert.strictEqual(new URL(fake.requests[1].url).searchParams.get('continuationToken'), 'abc');
      assert.strictEqual(new URL(fake.requests[1].url).searchParams.get('$top'), '2');
    });

    it('stops continuation paging at maxItems', async () => {
      const fake = new FakeFetch(() => json({ value: [1, 2, 3] }, 200, { 'x-ms-continuationtoken': 'more' }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const items = await http.getAllByContinuationToken<number>('_apis/x', { maxItems: 5 });
      assert.deepStrictEqual(items, [1, 2, 3, 1, 2]);
      assert.strictEqual(fake.requests.length, 2);
    });

    it('pages with $top/$skip until a short page', async () => {
      const fake = new FakeFetch(
        () => json({ value: [1, 2] }),
        () => json({ value: [3, 4] }),
        () => json({ value: [5] }),
      );
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const items = await http.getAllBySkip<number>('_apis/x', { pageSize: 2 });
      assert.deepStrictEqual(items, [1, 2, 3, 4, 5]);
      const skips = fake.requests.map((r) => new URL(r.url).searchParams.get('$skip'));
      assert.deepStrictEqual(skips, ['0', '2', '4']);
    });

    it('pages with $top/$skip and stops at maxItems', async () => {
      const fake = new FakeFetch(() => json({ value: [1, 2] }));
      const http = new HttpClient(ORG, new FakeCredentials(), harness(fake).options);
      const items = await http.getAllBySkip<number>('_apis/x', { pageSize: 2, maxItems: 3 });
      assert.deepStrictEqual(items, [1, 2, 1]);
      assert.strictEqual(fake.requests.length, 2);
    });
  });

  describe('logging', () => {
    it('never logs credentials or query values', async () => {
      const fake = new FakeFetch(
        () => empty(401),
        () => empty(503),
        () => json({ ok: true }),
      );
      const h = harness(fake);
      const http = new HttpClient(ORG, new FakeCredentials(), h.options);
      await http.request('_apis/x', { query: { searchCriteria: 'private-value' } });
      assert.ok(h.logs.length > 0);
      const all = h.logs.join('\n');
      assert.ok(!all.includes('secret-token-value'), all);
      assert.ok(!all.includes('Bearer'), all);
      assert.ok(!all.includes('private-value'), all);
    });
  });
});

describe('parseRetryAfter', () => {
  it('parses seconds, fractional seconds and HTTP dates', () => {
    assert.strictEqual(parseRetryAfter('10', 0), 10_000);
    assert.strictEqual(parseRetryAfter('0.5', 0), 500);
    const now = Date.parse('2026-01-01T00:00:00Z');
    assert.strictEqual(parseRetryAfter('Thu, 01 Jan 2026 00:00:30 GMT', now), 30_000);
  });

  it('returns undefined for missing or invalid values', () => {
    assert.strictEqual(parseRetryAfter(null, 0), undefined);
    assert.strictEqual(parseRetryAfter('soon', 0), undefined);
  });
});

describe('describeUrl', () => {
  it('keeps the path and query keys but drops values and api-version', () => {
    assert.strictEqual(
      describeUrl('https://dev.azure.com/contoso/_apis/x?searchCriteria.creatorId=abc&api-version=7.1'),
      '/contoso/_apis/x?searchCriteria.creatorId',
    );
  });
});

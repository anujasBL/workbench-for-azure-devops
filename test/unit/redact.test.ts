import * as assert from 'assert';
import { redact, redactKnown } from '../../src/util/redact';

describe('redact', () => {
  it('redacts Authorization header values', () => {
    assert.strictEqual(redact('Authorization: Bearer abc.def-ghi'), 'Authorization: Bearer [REDACTED]');
    assert.strictEqual(redact('Basic OmFiY2RlZg=='), 'Basic [REDACTED]');
  });

  it('redacts JWTs', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlLXZhbHVl';
    assert.strictEqual(redact(`token ${jwt} end`), 'token [REDACTED-JWT] end');
  });

  it('redacts credentials in URLs', () => {
    assert.strictEqual(
      redact('cloning https://me:hunter2@dev.azure.com/contoso/p/_git/r'),
      'cloning https://[REDACTED]@dev.azure.com/contoso/p/_git/r',
    );
  });

  it('redacts query-string secrets', () => {
    assert.strictEqual(redact('?access_token=abc123&x=1'), '?access_token=[REDACTED]&x=1');
  });

  it('redacts new-format and legacy Azure DevOps PATs', () => {
    const pat84 = 'A'.repeat(76) + 'AZDO' + 'B1c2';
    assert.strictEqual(redact(`pat ${pat84} used`), 'pat [REDACTED-PAT] used');
    const legacy = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst';
    assert.strictEqual(legacy.length, 52);
    assert.strictEqual(redact(legacy), '[REDACTED-PAT]');
  });

  it('leaves ordinary log lines alone', () => {
    const line = 'GET /contoso/Fabrikam/_apis/git/repositories/web -> 200 (120 ms)';
    assert.strictEqual(redact(line), line);
  });

  it('redactKnown removes exact secrets even when they match no pattern', () => {
    assert.strictEqual(redactKnown('value=my-weird-secret!', ['my-weird-secret!']), 'value=[REDACTED]');
    // short strings are not treated as secrets, to avoid mangling output
    assert.strictEqual(redactKnown('a b c', ['a']), 'a b c');
  });
});

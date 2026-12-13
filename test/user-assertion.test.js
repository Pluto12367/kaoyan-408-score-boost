import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createUserAssertion } from '../apps/api/dist/ai-bridge/user-assertion.js';

test('user assertion carries subject, request id and expiry with valid signature', () => {
  const now = 1_800_000_000_000;
  const assertion = createUserAssertion({
    userId: 'u-1',
    requestId: 'r-1',
    serviceToken: 'svc',
    ttlSeconds: 60,
    now,
  });
  const [payload, signature] = assertion.split('.');
  const expected = createHmac('sha256', 'svc').update(payload).digest('base64url');
  assert.equal(signature, expected);
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(decoded.sub, 'u-1');
  assert.equal(decoded.requestId, 'r-1');
  assert.equal(decoded.exp, Math.floor(now / 1000) + 60);
});

test('user assertion rejects empty identity', () => {
  assert.throws(() => createUserAssertion({ userId: '', requestId: 'r', serviceToken: 's' }));
});

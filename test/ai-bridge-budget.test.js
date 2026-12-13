import test from 'node:test';
import assert from 'node:assert/strict';
import { AiBridgeClient, AiBridgeError } from '../apps/api/dist/ai-bridge/ai-bridge-client.js';

function envelope(data) {
  return { ok: true, status: 200, json: async () => ({ code: 0, message: 'ok', data, requestId: 'r1' }) };
}

test('chat sends X-Timeout-Ms budget header', async () => {
  const calls = [];
  const client = new AiBridgeClient({
    baseUrl: 'http://python.test',
    serviceToken: 'svc',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return envelope({ content: 'ok', provider: 'p', model: 'm', finishReason: 'stop', usage: null, costUsd: null, latencyMs: 1 });
    },
  });
  await client.chatCompletions({ messages: [{ role: 'user', content: 'hi' }], budgetMs: 1234 });
  assert.equal(calls[0].init.headers['x-timeout-ms'], '1234');
});

test('rag retries share one total budget', async () => {
  const calls = [];
  const client = new AiBridgeClient({
    baseUrl: 'http://python.test',
    serviceToken: 'svc',
    retry: { baseDelayMs: 1 },
    fetchImpl: async (url, init) => {
      calls.push(init);
      if (calls.length === 1) {
        return { ok: false, status: 503, json: async () => ({ code: 503, message: 'not_configured', data: null, requestId: 'r1' }) };
      }
      return envelope({ results: [], embedding: { provider: 'p', dimensions: 1 }, latencyMs: 1 });
    },
  });
  await client.ragSearch({ query: 'x', budgetMs: 1000 });
  assert.equal(calls.length, 2);
  const first = Number(calls[0].headers['x-timeout-ms']);
  const second = Number(calls[1].headers['x-timeout-ms']);
  assert.ok(first > 0 && second > 0 && second <= first);
});

test('bridge error carries retryAfterMs from Python details', async () => {
  const client = new AiBridgeClient({
    baseUrl: 'http://python.test',
    serviceToken: 'svc',
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      json: async () => ({ code: 503, message: 'busy', data: null, requestId: 'r1', details: { retryAfterMs: 50 } }),
    }),
  });
  await assert.rejects(
    () => client.ragSearch({ query: 'x' }),
    (error) => error instanceof AiBridgeError && error.retryAfterMs === 50,
  );
});

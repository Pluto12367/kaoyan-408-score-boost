/**
 * AI Bridge Tests (M6-a).
 *
 * NestJS → Python AI service bridge: env switch (AI_BACKEND=local|python,
 * default local = zero behavior change), service-token auth, request-id
 * passthrough, idempotency-key echo, retry only for idempotent endpoints,
 * and the explicit fallback matrix:
 *   timeout/network/503 -> local DeepSeek fallback with degraded:true
 *   401 / 422           -> throw, never silently fall back
 *   502 model_error     -> null (caller uses the template path)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { AiBridgeClient, AiBridgeError } from '../apps/api/dist/ai-bridge/ai-bridge-client.js';
import { AiBridgeService, createAiBridgeFromEnv } from '../apps/api/dist/ai-bridge/ai-bridge.service.js';
import { DeepSeekClient } from '../apps/api/dist/study/deepseek-client.js';
import { validateStartupConfiguration } from '../apps/api/dist/operations/startup-validation.js';

const PYTHON_ENVELOPE_OK = {
  code: 0,
  message: 'ok',
  data: {
    content: 'python answer',
    provider: 'deepseek',
    model: 'deepseek-chat',
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    costUsd: null,
    latencyMs: 123,
  },
  requestId: 'py-req-1',
};

const DEEPSEEK_OK = {
  choices: [{ message: { content: 'local answer' } }],
  model: 'deepseek-v4-flash',
  usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
};

const chatRequest = (overrides = {}) => ({
  messages: [{ role: 'user', content: 'hi' }],
  idempotencyKey: 'idem-1',
  requestId: 'nest-req-1',
  ...overrides,
});

/** Fetch stub returning a fixed JSON status/body and recording calls. */
function recorderFetch(status, body) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => (typeof body === 'function' ? body(calls.length) : body),
    };
  };
  return { calls, impl };
}

/** Fetch stub that rejects (network error) and records calls. */
function rejectingFetch(error) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    throw error;
  };
  return { calls, impl };
}

function makePythonService({ pythonFetch, localFetch, localKey = 'sk-local-test' }) {
  return new AiBridgeService({
    backend: 'python',
    bridge: new AiBridgeClient({
      baseUrl: 'http://127.0.0.1:8100',
      serviceToken: 'svc-token',
      fetchImpl: pythonFetch,
      retry: { baseDelayMs: 1 },
    }),
    localClient: localFetch ? new DeepSeekClient({ apiKey: localKey, fetchImpl: localFetch }) : null,
  });
}

// ---------------------------------------------------------------------------
// env factory & startup validation
// ---------------------------------------------------------------------------

test('factory defaults to local bridge when AI_BACKEND is unset and key exists', () => {
  const service = createAiBridgeFromEnv({ AI_API_KEY: 'sk-test' });
  assert.ok(service);
  assert.equal(service.backend, 'local');
});

test('factory returns null in local mode without AI_API_KEY (template path, no silent mock)', () => {
  const service = createAiBridgeFromEnv({});
  assert.equal(service, null);
});

test('factory python mode requires PYTHON_AI_BASE_URL and SERVICE_TOKEN', () => {
  assert.throws(
    () => createAiBridgeFromEnv({ AI_BACKEND: 'python', SERVICE_TOKEN: 't' }),
    /PYTHON_AI_BASE_URL/,
  );
  assert.throws(
    () => createAiBridgeFromEnv({ AI_BACKEND: 'python', PYTHON_AI_BASE_URL: 'http://127.0.0.1:8100' }),
    /SERVICE_TOKEN/,
  );
  const service = createAiBridgeFromEnv({
    AI_BACKEND: 'python',
    PYTHON_AI_BASE_URL: 'http://127.0.0.1:8100',
    SERVICE_TOKEN: 't',
    AI_API_KEY: 'sk-test',
  });
  assert.ok(service);
  assert.equal(service.backend, 'python');
});

test('factory rejects unknown AI_BACKEND values', () => {
  assert.throws(() => createAiBridgeFromEnv({ AI_BACKEND: 'chaos', AI_API_KEY: 'sk-test' }), /AI_BACKEND/);
});

test('startup validation: python mode without base url / token is an explicit error', () => {
  const result = validateStartupConfiguration({
    NODE_ENV: 'development',
    AI_BACKEND: 'python',
    SERVICE_TOKEN: 't',
  });
  assert.equal(result.aiBackend, 'python');
  assert.ok(result.errors.some((line) => line.includes('PYTHON_AI_BASE_URL')));
});

test('startup validation: invalid AI_BACKEND value errors, default stays local', () => {
  const bad = validateStartupConfiguration({ NODE_ENV: 'development', AI_BACKEND: 'chaos' });
  assert.ok(bad.errors.some((line) => line.includes('AI_BACKEND')));
  const def = validateStartupConfiguration({ NODE_ENV: 'development' });
  assert.equal(def.aiBackend, 'local');
  assert.equal(def.errors.length, 0);
});

test('startup validation: SERVICE_TOKEN placeholder is rejected', () => {
  const result = validateStartupConfiguration({
    NODE_ENV: 'development',
    AI_BACKEND: 'python',
    PYTHON_AI_BASE_URL: 'http://127.0.0.1:8100',
    SERVICE_TOKEN: 'replace-me',
  });
  assert.ok(result.errors.some((line) => line.includes('SERVICE_TOKEN')));
});

// ---------------------------------------------------------------------------
// python mode: happy path & auth headers
// ---------------------------------------------------------------------------

test('python chat success: bearer token, request id and idempotency key are sent', async () => {
  const { calls, impl } = recorderFetch(200, PYTHON_ENVELOPE_OK);
  const service = makePythonService({ pythonFetch: impl, localFetch: recorderFetch(200, DEEPSEEK_OK).impl });

  const result = await service.chatCompletions(chatRequest());

  assert.equal(result.source, 'python');
  assert.equal(result.degraded, false);
  assert.equal(result.content, 'python answer');
  assert.equal(result.model, 'deepseek-chat');
  assert.deepEqual(result.usage, { promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  assert.equal(result.requestId, 'py-req-1');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8100/api/v1/ai/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer svc-token');
  assert.equal(calls[0].init.headers['x-request-id'], 'nest-req-1');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.idempotencyKey, 'idem-1');
  assert.deepEqual(body.messages, [{ role: 'user', content: 'hi' }]);
});

test('python chat generates a request id when the caller does not pass one', async () => {
  const { calls, impl } = recorderFetch(200, PYTHON_ENVELOPE_OK);
  const service = makePythonService({ pythonFetch: impl, localFetch: recorderFetch(200, DEEPSEEK_OK).impl });

  await service.chatCompletions({ messages: [{ role: 'user', content: 'hi' }] });

  const requestId = calls[0].init.headers['x-request-id'];
  assert.ok(typeof requestId === 'string' && requestId.length >= 16);
});

test('python rag search retries transient failures then succeeds (idempotent endpoint)', async () => {
  const responses = [
    { ok: false, status: 503, json: async () => ({ code: 503, message: 'not_configured', data: null, requestId: 'r1' }) },
    { ok: true, status: 200, json: async () => ({ code: 0, message: 'ok', data: { results: [], embedding: { provider: 'p', dimensions: 7 }, latencyMs: 5 }, requestId: 'r2' }) },
  ];
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return responses[Math.min(calls.length - 1, responses.length - 1)];
  };
  const client = new AiBridgeClient({
    baseUrl: 'http://127.0.0.1:8100',
    serviceToken: 'svc-token',
    fetchImpl: impl,
    retry: { baseDelayMs: 1 },
  });

  const result = await client.ragSearch({ query: '缺页中断', topK: 3, requestId: 'nest-req-2' });

  assert.equal(calls.length, 2);
  assert.equal(result.requestId, 'r2');
  assert.equal(calls[0].init.headers['x-request-id'], 'nest-req-2');
});

test('python chat does NOT retry non-idempotent model calls', async () => {
  const { calls, impl } = recorderFetch(502, { code: 502, message: 'model_error', data: null, requestId: 'r' });
  const client = new AiBridgeClient({
    baseUrl: 'http://127.0.0.1:8100',
    serviceToken: 'svc-token',
    fetchImpl: impl,
    retry: { baseDelayMs: 1 },
  });

  await assert.rejects(() => client.chatCompletions({ messages: [{ role: 'user', content: 'hi' }] }), AiBridgeError);
  assert.equal(calls.length, 1);
});

// ---------------------------------------------------------------------------
// fallback matrix (RULE: no silent fallback on auth/validation errors)
// ---------------------------------------------------------------------------

test('401 invalid service token: throws, never falls back to local', async () => {
  const py = recorderFetch(401, { code: 401, message: 'invalid_service_token', data: null, requestId: 'r' });
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = makePythonService({ pythonFetch: py.impl, localFetch: local.impl });

  await assert.rejects(
    () => service.chatCompletions(chatRequest()),
    (error) => error instanceof AiBridgeError && error.status === 401,
  );
  assert.equal(py.calls.length, 1);
  assert.equal(local.calls.length, 0);
});

test('422 validation failure: throws, never falls back (caller bug must be visible)', async () => {
  const py = recorderFetch(422, { code: 422, message: 'validation_error', data: null, requestId: 'r', details: { errors: [] } });
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = makePythonService({ pythonFetch: py.impl, localFetch: local.impl });

  await assert.rejects(() => service.chatCompletions(chatRequest()), (error) => error.status === 422);
  assert.equal(local.calls.length, 0);
});

test('502 model_error: returns null so the caller uses the template path (no local model call)', async () => {
  const py = recorderFetch(502, { code: 502, message: 'model_error', data: null, requestId: 'r' });
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = makePythonService({ pythonFetch: py.impl, localFetch: local.impl });

  const result = await service.chatCompletions(chatRequest());

  assert.equal(result, null);
  assert.equal(local.calls.length, 0);
});

test('timeout: falls back to local DeepSeek with degraded:true and source label', async () => {
  const py = rejectingFetch(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = makePythonService({ pythonFetch: py.impl, localFetch: local.impl });

  const result = await service.chatCompletions(chatRequest());

  assert.equal(result.source, 'local-fallback');
  assert.equal(result.degraded, true);
  assert.equal(result.content, 'local answer');
  assert.equal(py.calls.length, 1);
  assert.equal(local.calls.length, 1);
});

test('network error: falls back to local with degraded:true', async () => {
  const py = rejectingFetch(new Error('ECONNREFUSED'));
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = makePythonService({ pythonFetch: py.impl, localFetch: local.impl });

  const result = await service.chatCompletions(chatRequest());

  assert.equal(result.source, 'local-fallback');
  assert.equal(result.degraded, true);
});

test('503 not_configured: falls back to local with degraded:true', async () => {
  const py = recorderFetch(503, { code: 503, message: 'not_configured', data: null, requestId: 'r' });
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = makePythonService({ pythonFetch: py.impl, localFetch: local.impl });

  const result = await service.chatCompletions(chatRequest());

  assert.equal(result.source, 'local-fallback');
  assert.equal(result.degraded, true);
  assert.equal(local.calls.length, 1);
});

test('fallback events are reported through onFallback for observability', async () => {
  const py = rejectingFetch(new Error('ECONNREFUSED'));
  const local = recorderFetch(200, DEEPSEEK_OK);
  const events = [];
  const service = new AiBridgeService({
    backend: 'python',
    bridge: new AiBridgeClient({ baseUrl: 'http://127.0.0.1:8100', serviceToken: 't', fetchImpl: py.impl }),
    localClient: new DeepSeekClient({ apiKey: 'sk-test', fetchImpl: local.impl }),
    onFallback: (event) => events.push(event),
  });

  await service.chatCompletions(chatRequest());

  assert.equal(events.length, 1);
  assert.equal(events[0].endpoint, 'chat/completions');
  assert.equal(events[0].reason, 'network');
  assert.equal(events[0].degraded, true);
});

test('timeout with no local client: rethrows the bridge error (explicit failure, no silent drop)', async () => {
  const py = rejectingFetch(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
  const service = makePythonService({ pythonFetch: py.impl, localFetch: null });

  await assert.rejects(() => service.chatCompletions(chatRequest()), (error) => error instanceof AiBridgeError);
});

// ---------------------------------------------------------------------------
// local mode: zero behavior change passthrough
// ---------------------------------------------------------------------------

test('local mode delegates to DeepSeekClient and labels source=local, degraded=false', async () => {
  const local = recorderFetch(200, DEEPSEEK_OK);
  const service = new AiBridgeService({
    backend: 'local',
    localClient: new DeepSeekClient({ apiKey: 'sk-test', fetchImpl: local.impl }),
  });

  const result = await service.chatCompletions({ messages: [{ role: 'user', content: 'hi' }] });

  assert.equal(result.source, 'local');
  assert.equal(result.degraded, false);
  assert.equal(result.content, 'local answer');
  assert.deepEqual(result.usage, { promptTokens: 7, completionTokens: 3, totalTokens: 10 });
  assert.equal(local.calls.length, 1);
  assert.match(local.calls[0].url, /chat\/completions/);
});

test('local mode ragSearch is not available (RAG stays in RagModule until M6-b)', async () => {
  const service = new AiBridgeService({
    backend: 'local',
    localClient: new DeepSeekClient({ apiKey: 'sk-test', fetchImpl: recorderFetch(200, DEEPSEEK_OK).impl }),
  });
  await assert.rejects(() => service.ragSearch({ query: 'x' }), /python/);
});

test('idempotency key: identical logical requests carry the same key in the body', async () => {
  const { calls, impl } = recorderFetch(200, PYTHON_ENVELOPE_OK);
  const service = makePythonService({ pythonFetch: impl, localFetch: recorderFetch(200, DEEPSEEK_OK).impl });

  await service.chatCompletions(chatRequest());
  await service.chatCompletions(chatRequest());

  const first = JSON.parse(calls[0].init.body);
  const second = JSON.parse(calls[1].init.body);
  assert.equal(first.idempotencyKey, second.idempotencyKey);
});

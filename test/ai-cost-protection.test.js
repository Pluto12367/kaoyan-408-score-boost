/**
 * P0-03 AI cost protection boundary.
 *
 * Public deployment baseline:
 *   - AI_BRIDGE must be null in every public environment, even with forged
 *     AI_API_KEY / AI_BACKEND=python configuration.
 *   - Every AI consumer then uses its explicit non-model path (template /
 *     503 rejection / deterministic workflow).
 *   - Remote Embedding must never be selected in a public environment; the
 *     local deterministic embedder remains active.
 *
 * Dev/test compatibility is verified only with an injected mock transport.
 * No real provider is ever contacted here.
 *
 * Isolated real PostgreSQL + HTTP acceptance is registered only when
 * P0_03_INTEGRATION=1 (run explicitly with the isolated test database up).
 */
import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';

import { AiBridgeModule } from '../apps/api/dist/ai-bridge/ai-bridge.module.js';
import { isPublicDeployEnv } from '../apps/api/dist/auth/auth-environment.js';
import { createEmbeddingProvider, LocalDeterministicEmbeddingProvider } from '../apps/api/dist/rag/embedding-provider.js';
import { AiTutorService } from '../apps/api/dist/study/ai-tutor.service.js';
import { AiVariantService } from '../apps/api/dist/questions/ai-variant.service.js';
import { LargeQuestionService } from '../apps/api/dist/study/large-question.service.js';
import { createAgentLlmFromEnv } from '../apps/api/dist/agent/agent-llm.js';
import { StudyAgentService } from '../apps/api/dist/agent/study-agent.service.js';

const require = createRequire(import.meta.url);

async function withEnv(values, fn) {
  const previous = new Map();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function aiBridgeProviderFactory() {
  const providers = Reflect.getMetadata('providers', AiBridgeModule) ?? [];
  const provider = providers.find((candidate) => candidate && candidate.provide === 'AI_BRIDGE');
  assert.ok(provider && typeof provider.useFactory === 'function', 'AiBridgeModule must register the AI_BRIDGE factory');
  return provider.useFactory;
}

function publicAiEnv(nodeEnv, extra = {}) {
  return {
    NODE_ENV: nodeEnv,
    AI_API_KEY: 'sk-forged-public-key-never-use',
    AI_BASE_URL: 'http://127.0.0.1:9',
    AI_MODEL: 'forged-paid-model',
    ...extra,
  };
}

const TUTOR_CONTEXT = {
  userId: 'p0-03-user',
  questionId: 'p0-03-question',
  stem: '进程同步题干',
  options: ['A', 'B'],
  answer: 'A',
  analysis: '标准解析',
  knowledgePointTitle: '进程同步',
  subject: '操作系统',
  chapter: '进程管理',
};

const COACH_CONTEXT = {
  version: 'contextual-coach-v1',
  context: { type: 'question', id: 'p0-03-question' },
  student: { goal: {}, masterySummary: {}, weakPoints: [] },
  focus: {},
  currentTasks: [],
  assembledAt: '2026-12-16T00:00:00.000Z',
};

const VALID_RUBRIC = {
  version: 1,
  totalPoints: 6,
  criteria: [
    { id: 'c1', description: '写出信号量定义', points: 3, evidenceHint: '信号量', matchAny: ['信号量'] },
    { id: 'c2', description: '给出 P/V 次序', points: 3, evidenceHint: 'P/V', matchAny: ['P('] },
  ],
};

const ISOLATED_TEST_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test?schema=public';
const ISOLATED_DATABASE_ERROR_PATTERN = /isolated local PostgreSQL test database/i;
const ISOLATED_DATABASE_ERROR_MESSAGE = 'Refusing P0-03 integration: database target must be the isolated local PostgreSQL test database (127.0.0.1:55432/kaoyan408_test, schema=public) with no extra connection parameters';

export function resolveIsolatedTestDatabaseUrl(rawUrl) {
  const reject = () => {
    throw new Error(ISOLATED_DATABASE_ERROR_MESSAGE);
  };
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.trim() !== rawUrl) {
    reject();
  }
  const hasControlCharacter = Array.from(rawUrl).some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  if (hasControlCharacter) reject();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    reject();
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') reject();
  if (parsed.hostname !== '127.0.0.1') reject();
  if (parsed.port !== '55432') reject();
  if (parsed.pathname !== '/kaoyan408_test') reject();
  if (parsed.hash || rawUrl.includes('#')) reject();
  const queryEntries = [...parsed.searchParams.entries()];
  if (
    parsed.search !== '?schema=public'
    || queryEntries.length !== 1
    || queryEntries[0][0] !== 'schema'
    || queryEntries[0][1] !== 'public'
  ) {
    reject();
  }
  return rawUrl;
}

function runWithAuthorizedIsolatedDatabase(rawUrl, action) {
  const databaseUrl = resolveIsolatedTestDatabaseUrl(rawUrl);
  if (typeof action !== 'function') {
    throw new TypeError('runWithAuthorizedIsolatedDatabase requires an action callback');
  }
  return action(databaseUrl);
}

// ---------------------------------------------------------------------------
// Public environment AI_BRIDGE boundary
// ---------------------------------------------------------------------------

test('AI_BRIDGE is null in every public environment even with forged AI key and python config', async () => {
  const factory = aiBridgeProviderFactory();
  for (const nodeEnv of ['production', 'staging', 'PRODUCTION', 'prod', 'qa']) {
    await withEnv(publicAiEnv(nodeEnv, {
      AI_BACKEND: 'python',
      PYTHON_AI_BASE_URL: 'http://127.0.0.1:9',
      SERVICE_TOKEN: 'forged-service-token',
    }), async () => {
      assert.equal(isPublicDeployEnv(), true, `${nodeEnv} must be treated as public`);
      assert.equal(factory(), null, `${nodeEnv} must not construct a paid AI bridge`);
    });
  }
  // Empty/dev/test environments are explicitly NOT public evidence.
  for (const nodeEnv of ['', 'development', 'test']) {
    await withEnv({ NODE_ENV: nodeEnv, AI_API_KEY: 'sk-dev-only' }, async () => {
      assert.equal(isPublicDeployEnv(), false, `${nodeEnv || '(empty)'} is a dev/test boundary, not public`);
      assert.ok(factory(), 'dev/test retains the existing explicit bridge capability');
    });
  }
});

test('public AI tutor/follow-up/contextual coach stay on template paths with zero model calls', async () => {
  const factory = aiBridgeProviderFactory();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('unexpected external model call');
  };
  try {
    await withEnv(publicAiEnv('production', {
      AI_BACKEND: 'python',
      PYTHON_AI_BASE_URL: 'http://127.0.0.1:9',
      SERVICE_TOKEN: 'forged-service-token',
    }), async () => {
      const bridge = factory();
      assert.equal(bridge, null);
      const service = new AiTutorService({ create: async () => undefined }, undefined, bridge);
      assert.equal(service.configured, false);

      const tutor = await service.explain(TUTOR_CONTEXT, []);
      assert.equal(tutor.source, 'standard-analysis-assisted');
      const followUp = await service.followUp(TUTOR_CONTEXT, '为什么这样判？');
      assert.equal(followUp.source, 'standard-analysis-follow-up');
      const coach = await service.contextualCoach('p0-03-user', COACH_CONTEXT);
      assert.equal(coach.source, 'contextual-coach-template');
      assert.equal(coach.fallbackReason, 'AI unavailable');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, 'public template paths must not call an external model');
});

test('public AI variant generation rejects before prompt/model and performs zero model calls', async () => {
  const factory = aiBridgeProviderFactory();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('unexpected external model call');
  };
  try {
    await withEnv(publicAiEnv('production'), async () => {
      const bridge = factory();
      assert.equal(bridge, null);
      const questions = {
        findQuestionById: async () => ({
          id: 'q-variant', stem: '原题', options: ['A', 'B', 'C', 'D'], answer: 'A', analysis: '解析',
          knowledgePointIds: ['point'], expectedTimeSec: 60, difficulty: '中等', type: '选择题', source: 'fixture',
        }),
        createQuestion: async () => assert.fail('confirm must not be reached'),
      };
      const service = new AiVariantService(questions, { create: async () => undefined }, bridge);
      assert.equal(service.configured, false);
      await assert.rejects(
        () => service.generate('teacher-1', 'q-variant', 1),
        (error) => error.getStatus?.() === 503 && /AI_API_KEY 未配置/.test(error.message),
      );
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0);
});

test('public AI estimate rejects before model call and performs zero model calls', async () => {
  const factory = aiBridgeProviderFactory();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('unexpected external model call');
  };
  try {
    await withEnv(publicAiEnv('production', { DATABASE_URL: 'postgresql://stub:stub@127.0.0.1:5432/stub' }), async () => {
      const bridge = factory();
      assert.equal(bridge, null);
      const prisma = {
        question: {
          findMany: async () => [{ id: 'q-estimate', stem: '大题题干', rubric: VALID_RUBRIC }],
        },
      };
      const service = new LargeQuestionService(prisma, undefined, bridge);
      assert.equal(service.enabled, true);
      await assert.rejects(
        () => service.aiEstimate('student-1', 'q-estimate', '我的作答'),
        (error) => error.getStatus?.() === 503 && /AI 估分暂不可用/.test(error.message),
      );
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0);
});

test('public Agent runs the deterministic workflow and never wires an LLM', async () => {
  const factory = aiBridgeProviderFactory();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('unexpected external model call');
  };
  try {
    await withEnv(publicAiEnv('production'), async () => {
      const bridge = factory();
      assert.equal(bridge, null);
      assert.equal(createAgentLlmFromEnv(bridge), null);
      const toolOrder = [];
      const tools = {
        execute: async (_userId, tool) => {
          toolOrder.push(tool);
          return { ok: true, data: tool === 'getWrongQuestions' ? [] : {} };
        },
      };
      const agent = new StudyAgentService(tools, undefined);
      const result = await agent.run('student-1', { message: '帮我安排今天408学习' }, new Date('2026-12-16T00:00:00.000Z'));
      assert.equal(result.mode, 'workflow');
      assert.equal(result.source, 'workflow-deterministic');
      assert.deepEqual(toolOrder, ['getStudentContext', 'searchKnowledge', 'getWrongQuestions', 'generateStudyPlan']);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0);
});

// ---------------------------------------------------------------------------
// Remote Embedding protection
// ---------------------------------------------------------------------------

test('public environments never select remote Embedding even with a forged key; embed() makes zero external calls', async () => {
  for (const nodeEnv of ['production', 'staging', 'PRODUCTION', 'prod']) {
    let fetchCalls = 0;
    const mockRemoteFetch = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ embedding: [0.5, 0.5], index: 0 }], model: 'forged-remote-embedding' }),
      };
    };
    const provider = createEmbeddingProvider({
      NODE_ENV: nodeEnv,
      EMBEDDING_API_KEY: 'sk-forged-embedding-key',
      EMBEDDING_BASE_URL: 'http://127.0.0.1:9/v1',
      EMBEDDING_MODEL: 'forged-remote-embedding',
    }, mockRemoteFetch);
    const vectors = await provider.embed(['TCP handshake']);
    assert.equal(fetchCalls, 0, `${nodeEnv}: forged public embedding key must not execute remote requests`);
    assert.equal(provider.name, 'local-deterministic-v1', `${nodeEnv}: must select local deterministic embedder`);
    assert.equal(vectors.length, 1);
    assert.ok(vectors[0].some((value) => value !== 0), 'local deterministic embedding still works');
  }
});

test('public environment without Embedding key keeps local deterministic embedding working', async () => {
  let fetchCalls = 0;
  const provider = createEmbeddingProvider(
    { NODE_ENV: 'production', EMBEDDING_API_KEY: '' },
    async () => { fetchCalls += 1; throw new Error('unexpected embedding call'); },
  );
  assert.ok(provider instanceof LocalDeterministicEmbeddingProvider);
  const [a, b] = await provider.embed(['TCP handshake', 'TCP handshake']);
  assert.deepEqual(a, b);
  assert.equal(a.length, provider.dimensions);
  assert.equal(fetchCalls, 0);
});

test('dev/test retain remote Embedding only through explicit injected mock transport (no real provider)', async () => {
  for (const nodeEnv of ['development', 'test', '']) {
    let fetchCalls = 0;
    const mockFetch = async (_url, init) => {
      fetchCalls += 1;
      const body = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: body.input.map((text, index) => ({ embedding: [text.length, index + 1], index })),
          model: 'mock-embedding',
        }),
      };
    };
    const provider = createEmbeddingProvider({
      NODE_ENV: nodeEnv,
      EMBEDDING_API_KEY: 'sk-test-mock',
      EMBEDDING_BASE_URL: 'http://127.0.0.1:9/v1',
      EMBEDDING_MODEL: 'mock-embedding',
    }, mockFetch);
    assert.notEqual(provider.name, 'local-deterministic-v1', `${nodeEnv || '(empty)'} dev/test compatibility must remain`);
    const [vector] = await provider.embed(['abc']);
    assert.equal(fetchCalls, 1, 'dev/test reaches only the injected mock transport');
    assert.deepEqual(vector, [3, 1]);
  }
});

// ---------------------------------------------------------------------------
// Integration test database misconnection protection
// ---------------------------------------------------------------------------

test('isolated test database guard allows only the authorized local PostgreSQL test target', () => {
  for (const url of [
    ISOLATED_TEST_DATABASE_URL,
    'postgres://postgres:postgres@127.0.0.1:55432/kaoyan408_test?schema=public',
  ]) {
    assert.equal(resolveIsolatedTestDatabaseUrl(url), url);
    let received = null;
    const result = runWithAuthorizedIsolatedDatabase(url, (validatedUrl) => {
      received = validatedUrl;
      return 'ALLOWED';
    });
    assert.equal(received, url);
    assert.equal(result, 'ALLOWED');
  }
});

test('isolated test database guard rejects unauthorized targets before migrate/connect/write without leaking credentials', () => {
  const secret = 'P0-03-very-secret-db-password';
  const cases = [
    { name: 'remote host', url: `postgresql://postgres:${secret}@db.example.com:55432/kaoyan408_test?schema=public` },
    { name: 'remote IPv4 host', url: `postgresql://postgres:${secret}@10.0.0.5:55432/kaoyan408_test?schema=public` },
    { name: 'local non-test database name', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_dev?schema=public` },
    { name: 'unauthorized port', url: `postgresql://postgres:${secret}@127.0.0.1:5432/kaoyan408_test?schema=public` },
    { name: 'unauthorized schema', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=private` },
    { name: 'missing schema', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test` },
    { name: 'missing host', url: 'postgresql:///kaoyan408_test?schema=public' },
    { name: 'missing port', url: `postgresql://postgres:${secret}@127.0.0.1/kaoyan408_test?schema=public` },
    { name: 'missing database', url: `postgresql://postgres:${secret}@127.0.0.1:55432/?schema=public` },
    { name: 'malformed port', url: `postgresql://postgres:${secret}@127.0.0.1:not-a-port/kaoyan408_test?schema=public` },
    { name: 'malformed connection string', url: `not a postgres url ${secret}` },
    { name: 'empty connection string', url: '' },
    { name: 'non-PostgreSQL protocol', url: `mysql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public` },
    { name: 'extra host override parameter', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public&host=evil.example.com` },
    { name: 'extra port override parameter', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public&port=5432` },
    { name: 'extra database override parameter', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public&database=other` },
    { name: 'extra options parameter', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public&options=-c%20search_path%3Devil` },
    { name: 'duplicate schema parameter', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public&schema=public` },
    { name: 'fragment after valid target', url: `postgresql://postgres:${secret}@127.0.0.1:55432/kaoyan408_test?schema=public#override` },
  ];

  const assertRejected = (name, url, error) => {
    assert.ok(error instanceof Error, `${name}: validation must throw an Error`);
    assert.match(error.message, ISOLATED_DATABASE_ERROR_PATTERN, `${name}: expected isolated database rejection`);
    assert.ok(!error.message.includes(secret), `${name}: error must not leak database password`);
    if (url.length > 0) {
      assert.ok(!error.message.includes(url), `${name}: error must not leak the full connection string`);
    }
    return true;
  };

  for (const { name, url } of cases) {
    assert.throws(() => resolveIsolatedTestDatabaseUrl(url), (error) => assertRejected(name, url, error), name);

    let migrateCalls = 0;
    let connectCalls = 0;
    let writeCalls = 0;
    assert.throws(
      () => runWithAuthorizedIsolatedDatabase(url, () => {
        migrateCalls += 1;
        connectCalls += 1;
        writeCalls += 1;
      }),
      (error) => assertRejected(name, url, error),
      `${name}: must reject before migrate/connect/write actions`,
    );
    assert.equal(migrateCalls, 0, `${name}: migrate must not start`);
    assert.equal(connectCalls, 0, `${name}: database connection must not start`);
    assert.equal(writeCalls, 0, `${name}: database write must not occur`);
  }
});

// ---------------------------------------------------------------------------
// Isolated real PostgreSQL + HTTP acceptance (explicit opt-in)
// ---------------------------------------------------------------------------

if (process.env.P0_03_INTEGRATION === '1') {
  test('public HTTP + PostgreSQL: forged paid keys yield zero provider calls and explicit rejection paths', { timeout: 180_000 }, async () => {
    const root = process.cwd();
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const rawDatabaseUrl = process.env.TEST_DATABASE_URL ?? ISOLATED_TEST_DATABASE_URL;
    const apiPort = Number(process.env.P0_03_API_PORT ?? 3290);
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const runId = randomUUID().slice(0, 8);
    const password = 'P0-03-Cost-Boundary-Password-1';
    const jwtSecret = 'p0-03-ai-cost-boundary-secret-0123456789';
    const adminId = `p003-admin-${runId}`;
    const studentId = `p003-student-${runId}`;
    const pointId = `p003-point-${runId}`;
    const { hashPassword } = require('../apps/api/dist/auth/password.js');

    const calls = [];
    const providerServer = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        calls.push({ method: request.method, url: request.url, body });
        response.writeHead(200, { 'content-type': 'application/json' });
        if (request.url?.includes('/embeddings')) {
          response.end(JSON.stringify({ data: [{ embedding: [0.5, 0.5], index: 0 }], model: 'mock-embedding' }));
          return;
        }
        response.end(JSON.stringify({
          id: 'mock-chat', object: 'chat.completion', model: 'mock-paid-model',
          choices: [{ index: 0, message: { role: 'assistant', content: '{"criteria":[]}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }));
      });
    });
    await new Promise((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
    const providerPort = providerServer.address().port;

    let prisma = null;
    let api = null;
    let apiOutput = '';
    try {
      const databaseUrl = runWithAuthorizedIsolatedDatabase(rawDatabaseUrl, (validatedDatabaseUrl) => {
        const migrate = spawnSync(npx, ['prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], {
          cwd: root,
          env: { ...process.env, DATABASE_URL: validatedDatabaseUrl },
          encoding: 'utf8',
          shell: process.platform === 'win32',
        });
        assert.equal(migrate.status, 0, `migrate deploy failed: ${migrate.stderr || migrate.stdout}`);
        return validatedDatabaseUrl;
      });
      prisma = new PrismaClient({ datasourceUrl: databaseUrl });
      const passwordHash = await hashPassword(password);
      for (const [id, role, email, name] of [
        [adminId, 'ADMIN', `${adminId}@integration.test`, 'P003 Admin'],
        [studentId, 'STUDENT', `${studentId}@integration.test`, 'P003 Student'],
      ]) {
        await prisma.user.create({
          data: { id, email, name, role, passwordHash, trialStatus: 'ACTIVE', accountStatus: 'ACTIVE' },
        });
      }
      await prisma.knowledgePoint.create({
        data: { id: pointId, subject: 'OPERATING_SYSTEM', chapter: 'P003', title: 'P0-03 边界考点', importance: 4, frequency: 4, prerequisites: [] },
      });

      api = spawn(process.execPath, ['dist/main.js'], {
        cwd: `${root}/apps/api`,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          PORT: String(apiPort),
          DATABASE_URL: databaseUrl,
          JWT_SECRET: jwtSecret,
          WEB_ORIGIN: 'https://localhost:5173',
          VITE_API_BASE_URL: 'https://localhost:5173/api',
          ALLOW_DEMO_AUTH: 'false',
          AI_API_KEY: 'sk-forged-public-key-never-use',
          AI_BASE_URL: `http://127.0.0.1:${providerPort}`,
          AI_MODEL: 'mock-paid-model',
          AI_TIMEOUT_MS: '2000',
          AI_MAX_TOKENS: '100',
          EMBEDDING_API_KEY: 'sk-forged-embedding-key',
          EMBEDDING_BASE_URL: `http://127.0.0.1:${providerPort}`,
          EMBEDDING_MODEL: 'mock-embedding',
          AI_BACKEND: 'python',
          PYTHON_AI_BASE_URL: `http://127.0.0.1:${providerPort}`,
          SERVICE_TOKEN: 'mock-service-token-for-public-boundary',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      api.stdout.on('data', (chunk) => { apiOutput += chunk.toString(); });
      api.stderr.on('data', (chunk) => { apiOutput += chunk.toString(); });

      const waitForHealth = async () => {
        const deadline = Date.now() + 40_000;
        while (Date.now() < deadline) {
          if (api.exitCode != null) throw new Error(`API exited ${api.exitCode}: ${apiOutput.slice(-2000)}`);
          try {
            const response = await fetch(`${apiUrl}/health`);
            if (response.ok) return;
          } catch { /* retry */ }
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        throw new Error(`API health timeout: ${apiOutput.slice(-2000)}`);
      };
      await waitForHealth();

      const request = async (method, path, body, headers = {}) => {
        let response;
        if (body === undefined) {
          response = await fetch(`${apiUrl}${path}`, { method, headers });
        } else {
          response = await fetch(`${apiUrl}${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
          });
        }
        return { status: response.status, body: await response.json().catch(() => ({})) };
      };
      const login = async (email) => {
        const result = await request('POST', '/auth/login', { email, password });
        assert.ok([200, 201].includes(result.status), `login failed for ${email}: ${result.status} ${JSON.stringify(result.body).slice(0, 200)}`);
        return { authorization: `Bearer ${result.body.accessToken}` };
      };
      const adminHeaders = await login(`${adminId}@integration.test`);
      const studentHeaders = await login(`${studentId}@integration.test`);

      const created = await request('POST', '/questions', {
        stem: `P0-03 public boundary ${runId}`,
        options: ['作答区', '作答区'],
        answer: '',
        analysis: 'P0-03 public boundary fixture',
        knowledgePointIds: [pointId],
        difficulty: '中等',
        type: '综合题',
        source: 'p0-03-integration',
        expectedTimeSec: 60,
        questionSubtype: 'OS_PV',
        maxScore: 6,
        rubric: VALID_RUBRIC,
      }, adminHeaders);
      assert.ok([200, 201].includes(created.status), `question create failed: ${created.status} ${JSON.stringify(created.body).slice(0, 200)}`);
      const questionId = created.body.id;
      assert.ok(questionId);
      const approved = await request('POST', `/admin/review-queue/review-question-${questionId}/approve`, {}, adminHeaders);
      assert.ok([200, 201].includes(approved.status), `review approve failed: ${approved.status} ${JSON.stringify(approved.body).slice(0, 200)}`);
      assert.equal(approved.body.status, 'approved');

      const tutor = await request('POST', '/ai/tutor-reply', { questionId, selectedAnswer: 'A', prompt: '解释' }, studentHeaders);
      assert.ok([200, 201].includes(tutor.status), `tutor reply failed: ${tutor.status} ${JSON.stringify(tutor.body).slice(0, 200)}`);
      assert.equal(tutor.body.source, 'standard-analysis-assisted');

      const followUp = await request('POST', '/ai/follow-up', { questionId, message: '为什么？' }, studentHeaders);
      assert.ok([200, 201].includes(followUp.status), `follow-up failed: ${followUp.status} ${JSON.stringify(followUp.body).slice(0, 200)}`);
      assert.equal(followUp.body.source, 'standard-analysis-follow-up');

      const coach = await request('POST', '/ai/contextual-coach', { contextType: 'question', questionId }, studentHeaders);
      assert.ok([200, 201].includes(coach.status), `contextual coach failed: ${coach.status} ${JSON.stringify(coach.body).slice(0, 200)}`);
      assert.equal(coach.body.source, 'contextual-coach-template');

      const variant = await request('POST', `/questions/${questionId}/ai-variant`, { count: 1 }, adminHeaders);
      assert.equal(variant.status, 503, 'public AI variant must be explicitly rejected');

      const estimate = await request('POST', `/questions/${questionId}/ai-estimate`, { answerText: '我的作答' }, studentHeaders);
      assert.equal(estimate.status, 503, 'public AI estimate must be explicitly rejected');

      const agent = await request('POST', '/agent/study/run', { message: '帮我安排今天408学习' }, studentHeaders);
      assert.ok([200, 201].includes(agent.status), `agent workflow failed: ${agent.status} ${JSON.stringify(agent.body).slice(0, 200)}`);
      assert.equal(agent.body.mode, 'workflow');
      assert.equal(agent.body.source, 'workflow-deterministic');

      const rag = await request('GET', '/rag/knowledge/search?q=TCP&topK=1', undefined, studentHeaders);
      assert.ok([200, 201].includes(rag.status), `RAG search failed: ${rag.status} ${JSON.stringify(rag.body).slice(0, 200)}`);
      assert.equal(rag.body.source, 'local-deterministic-v1', 'public environment must use local embedding');

      assert.equal(calls.length, 0, `forged public provider must receive zero requests, got ${JSON.stringify(calls)}`);
    } finally {
      if (api) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        api.kill();
      }
      await new Promise((resolve) => providerServer.close(resolve));
      if (prisma) {
        try {
          const questionRow = await prisma.question.findFirst({
            where: { stem: `P0-03 public boundary ${runId}` },
            select: { id: true, familyId: true },
          });
          if (questionRow) {
            await prisma.question.deleteMany({ where: { familyId: questionRow.familyId } }).catch(() => undefined);
            await prisma.questionFamily.deleteMany({ where: { id: questionRow.familyId } }).catch(() => undefined);
          }
          const reviewRow = await prisma.runtimeState.findUnique({ where: { key: 'questionReviewItems' } }).catch(() => null);
          if (Array.isArray(reviewRow?.value)) {
            const remaining = reviewRow.value.filter((item) => item?.relatedId !== questionRow?.id);
            if (remaining.length !== reviewRow.value.length) {
              await prisma.runtimeState.update({ where: { key: 'questionReviewItems' }, data: { value: remaining } }).catch(() => undefined);
            }
          }
          await prisma.knowledgePoint.deleteMany({ where: { id: pointId } }).catch(() => undefined);
          await prisma.user.deleteMany({ where: { id: { in: [adminId, studentId] } } }).catch(() => undefined);
        } finally {
          await prisma.$disconnect().catch(() => undefined);
        }
      }
    }
  });
}

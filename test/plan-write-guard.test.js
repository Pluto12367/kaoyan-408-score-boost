/**
 * A0.1 — Recommendation plan lifecycle safety guard.
 *
 * TDD RED-first contract tests for `plan-write-guard.ts` and the four writers
 * that must route their plan lifecycle through it:
 *   - apps/api/src/study/plan-write-guard.ts               (new shared guard)
 *   - apps/api/src/study/recommendation.service.ts         (daily plan writer)
 *   - apps/api/src/score-center/repository.ts              (archive / legacy create)
 *   - apps/api/src/score-center/routes.ts                  (HTTP mapping)
 *   - apps/api/src/study/recommendation-action-adapter.service.ts (Action binding)
 *
 * GU ids follow the seven implementation groups from the A0.1 handoff. The
 * approved v1.0 document is not present in this workspace, so the mapping is
 * reconstructed from the handoff's seven groups and listed per test
 * (deviation recorded in the delivery report).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register');

const { ConflictException, ServiceUnavailableException } = require('@nestjs/common');

const {
  PlanWriteGuardError,
  PLAN_WRITE_LOCK_TIMEOUT_MS,
  acquirePlanWriteLock,
  assertArchiveCandidates,
  assertConditionalArchiveCount,
  assertPlanOwnership,
  buildPlanWriteIntent,
  isPlanWriteGuardError,
  isLockContentionError,
  parseGenerationIdentity,
  planWriteGuardHttpStatus,
  requireReliableGenerationIdentity,
  resolvePlanSourceForWrite,
} = require('../apps/api/src/study/plan-write-guard.ts');
const repo = require('../apps/api/src/score-center/repository.ts');
const { RecommendationService } = require('../apps/api/src/study/recommendation.service.ts');
const { RecommendationActionAdapterService } = require('../apps/api/src/study/recommendation-action-adapter.service.ts');
const { StudyPlanRepository } = require('../apps/api/src/study/study-plan.repository.ts');
const { createRecommendationActionKey } = require('../apps/api/src/study/action-creation-key.ts');
const { ScoreCenterController } = require('../apps/api/src/score-center/routes.ts');

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

const USER = 'u-1';

function activePlan(overrides = {}) {
  return {
    id: 'plan-1',
    userId: USER,
    source: 'score-center',
    status: 'ACTIVE',
    generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1`,
    ...overrides,
  };
}

/** A trusted write intent matching `activePlan()`'s default identity/date. */
function learningIntent(overrides = {}) {
  return {
    userId: USER,
    operation: 'LEARNING_LOOP',
    scheduledDate: '2026-09-03',
    source: 'score-center',
    generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1`,
    ...overrides,
  };
}

/** Tagged-template capable fake transaction with call recording. */
function createTx(overrides = {}) {
  const record = { queryRaw: [], archive: [], create: [], taskCreate: [] };
  const tx = {
    async $queryRaw(strings, ...values) {
      record.queryRaw.push({ sql: strings.join('?'), values });
      return [{ ok: 1 }];
    },
    studyPlan: {
      findMany: async (args) => {
        record.archiveFindMany = args;
        return [];
      },
      updateMany: async (args) => {
        record.archive.push(args);
        return { count: 0 };
      },
      create: async (args) => {
        record.create.push(args);
        return { id: 'plan-new', createdAt: new Date('2026-09-03T00:00:00Z'), ...args.data, tasks: [] };
      },
    },
    ...overrides,
  };
  return { tx, record };
}

function draft(code = 'PRACTICE', nodeId = 'node-1') {
  return {
    kind: 'TASK_DRAFT',
    knowledgeNodeId: nodeId,
    action: code,
    score: 80,
    estimatedMinutes: 20,
    reasonCodes: ['LOW_MASTERY'],
  };
}

function createServiceHarness({ adapters = {}, txOverrides = {}, drafts = [draft()] } = {}) {
  const { tx, record } = createTx(txOverrides);
  const prisma = { $transaction: async (callback) => callback(tx) };
  const service = new RecommendationService(prisma, adapters.actionAdapter, adapters.studyPlanRepository);
  service.runRecommendationForUser = async () => ({
    result: { items: drafts },
    nodeById: new Map([['node-1', { id: 'node-1', name: '树', subject: 'DS' }]]),
    breakdownByNode: new Map([['node-1', { mastery: 20 }]]),
    accuracyRateByNode: { 'node-1': 40 },
    overallAccuracyRate: 40,
    user: { targetScore: 115, currentScore: 70, examDate: null, remainingDays: 96, dailyHours: 3, stage: '强化' },
    daysToExam: 96,
  });
  return { service, tx, record, txOverrides };
}

async function withDatabaseUrl(run) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://a0-1-guard-test';
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

function memoryPlanRepository({ rows = new Map(), onCreate } = {}) {
  return {
    calls: [],
    rows,
    async findByGenerationKey(userId, generationKey) {
      return this.rows.get(`${userId}:${generationKey}`) ?? null;
    },
    async createOrGetByGenerationKey(input) {
      this.calls.push(input);
      if (onCreate) onCreate(input);
      const key = `${input.userId}:${input.generationKey}`;
      const existing = this.rows.get(key);
      if (existing) return existing;
      const plan = {
        id: `generated-plan-${this.calls.length}`,
        ...input,
        tasks: (input.tasks ?? []).map((task, index) => ({ id: `task-${index + 1}`, planId: 'p', ...task })),
      };
      this.rows.set(key, plan);
      return plan;
    },
  };
}

function actionAdapterStub(overrides = {}) {
  return {
    created: [],
    async createOrGetAction(input) {
      this.created.push(input);
      return { id: `action-${this.created.length}`, studyTaskId: null };
    },
    async findBoundPlan() {
      return null;
    },
    async findBoundPlanByCreationKeys() {
      return null;
    },
    async bindStudyTask() {
      return true;
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Group 1 — ownership / historical identity / cross-source / cross-date
// ---------------------------------------------------------------------------

test('GU-01: rejects a plan owned by another user', () => {
  assert.throws(
    () => assertPlanOwnership(activePlan({ userId: 'u-2' }), { userId: USER, source: 'score-center' }),
    (error) => isPlanWriteGuardError(error) && error.code === 'PLAN_OWNERSHIP_CONFLICT' && error.status === 409,
  );
});

test('GU-02: rejects a missing plan instead of treating it as reusable', () => {
  assert.throws(
    () => assertPlanOwnership(null, { userId: USER, source: 'score-center' }),
    (error) => error.code === 'PLAN_OWNERSHIP_CONFLICT',
  );
});

test('GU-03: rejects a plan from another business source (Agent plan must never be reused as a recommendation)', () => {
  assert.throws(
    () => assertPlanOwnership(activePlan({ source: 'study-agent' }), { userId: USER, source: 'score-center' }),
    (error) => error.code === 'PLAN_SOURCE_CONFLICT' && error.status === 409,
  );
  assert.throws(
    () => resolvePlanSourceForWrite('study-agent'),
    (error) => error.code === 'PLAN_SOURCE_CONFLICT' && error.status === 409,
  );
  assert.equal(resolvePlanSourceForWrite(null), 'score-center');
  assert.equal(resolvePlanSourceForWrite(undefined), 'score-center');
});

test('GU-04: rejects a plan that is no longer ACTIVE instead of reviving/archiving it implicitly', () => {
  assert.throws(
    () => assertPlanOwnership(activePlan({ status: 'ARCHIVED' }), { userId: USER, source: 'score-center', status: 'ACTIVE' }),
    (error) => error.code === 'PLAN_STATE_CONFLICT' && error.status === 409,
  );
});

test('GU-05: rejects a generation identity that does not name the authorized user', () => {
  assert.equal(requireReliableGenerationIdentity(`LEARNING_LOOP:${USER}:2026-09-03:v1`, USER), `LEARNING_LOOP:${USER}:2026-09-03:v1`);
  for (const forged of [`LEARNING_LOOP:u-2:2026-09-03:v1`, '   ', 'v1', null, undefined, 42]) {
    assert.throws(
      () => requireReliableGenerationIdentity(forged, USER),
      (error) => error.code === 'PLAN_GENERATION_IDENTITY_INVALID',
      `identity ${String(forged)} must be rejected`,
    );
  }
  assert.throws(
    () => assertPlanOwnership(activePlan({ generationKey: 'LEARNING_LOOP:u-2:2026-09-03:v1' }), {
      userId: USER,
      source: 'score-center',
      generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1`,
    }),
    (error) => error.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
});

// ---------------------------------------------------------------------------
// Group 2 — lock acquisition order / tx reuse / lock failure exit
// ---------------------------------------------------------------------------

test('GU-06: acquires the user-level advisory lock first, on the caller transaction', async () => {
  const { tx, record } = createTx();
  await acquirePlanWriteLock(tx, USER);

  assert.equal(record.queryRaw.length, 2, 'lock must be exactly two statements: timeout + advisory lock');
  assert.match(record.queryRaw[0].sql, /set_config\('lock_timeout'/);
  assert.deepEqual(record.queryRaw[0].values, [`${PLAN_WRITE_LOCK_TIMEOUT_MS}ms`]);
  assert.match(record.queryRaw[1].sql, /pg_advisory_xact_lock\(hashtext\(/);
  assert.deepEqual(record.queryRaw[1].values, [USER], 'the lock key must be the raw authorized user id');
});

test('GU-07: refuses a global client, a nested-only client and a blank user', async () => {
  const globalClient = { $queryRaw: async () => [{ ok: 1 }], $transaction: async () => ({}) };
  await assert.rejects(
    acquirePlanWriteLock(globalClient, USER),
    (error) => error.code === 'PLAN_WRITE_TX_REQUIRED',
  );
  await assert.rejects(
    acquirePlanWriteLock(undefined, USER),
    (error) => error.code === 'PLAN_WRITE_TX_REQUIRED',
  );
  const { tx } = createTx();
  await assert.rejects(
    acquirePlanWriteLock(tx, '   '),
    (error) => error.code === 'PLAN_WRITE_LOCK_USER_REQUIRED',
  );
});

test('GU-08: maps only real lock-contention SQL states to 503 and propagates every other error untouched', async () => {
  const lockBusy = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
  const statementTimeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  const wrapped = Object.assign(new Error('raw query failed'), { code: 'P2010', meta: { code: '55P03' } });
  const unrelated = Object.assign(new Error('relation does not exist'), { code: '42P01' });
  const unknown = new Error('boom');

  for (const error of [lockBusy, statementTimeout, wrapped]) {
    const { tx } = createTx({ $queryRaw: async () => { throw error; } });
    await assert.rejects(acquirePlanWriteLock(tx, USER), (thrown) => {
      assert.equal(thrown.code, 'PLAN_LOCK_CONTENTION');
      assert.equal(thrown.status, 503);
      return true;
    });
  }
  for (const error of [unrelated, unknown]) {
    const { tx } = createTx({ $queryRaw: async () => { throw error; } });
    await assert.rejects(acquirePlanWriteLock(tx, USER), (thrown) => thrown === error);
    assert.equal(isLockContentionError(error), false);
  }
  assert.equal(isLockContentionError(lockBusy), true);
  assert.equal(isLockContentionError(wrapped), true);
  assert.equal(planWriteGuardHttpStatus(new PlanWriteGuardError('PLAN_LOCK_CONTENTION', 'busy', 503)), 503);
  assert.equal(planWriteGuardHttpStatus(new PlanWriteGuardError('PLAN_OWNERSHIP_CONFLICT', 'x', 409)), 409);
  assert.equal(planWriteGuardHttpStatus(new Error('plain')), null);
});

// ---------------------------------------------------------------------------
// Group 3 — complete archive candidate set / count verification / no writes
// ---------------------------------------------------------------------------

test('GU-09: archives exactly the proven candidate ids with the original user, source and status', async () => {
  const candidates = [activePlan({ id: 'p1' }), activePlan({ id: 'p2' })];
  const { tx, record } = createTx({
    studyPlan: {
      findMany: async () => candidates,
      updateMany: async (args) => { record.archive.push(args); return { count: 2 }; },
      create: async () => { throw new Error('unexpected create'); },
    },
  });
  const result = await repo.archiveScoreCenterPlans(tx, USER, learningIntent());

  assert.deepEqual(result, { count: 2, ids: ['p1', 'p2'] });
  assert.equal(record.archive.length, 1);
  assert.deepEqual(record.archive[0].where, { id: { in: ['p1', 'p2'] }, userId: USER, source: 'score-center', status: 'ACTIVE' });
  assert.deepEqual(record.archive[0].data, { status: 'ARCHIVED' });
});

test('GU-10: one unprovable candidate rejects the whole archive and performs zero writes', async () => {
  const unsafeSets = [
    [activePlan({ id: 'p1' }), activePlan({ id: 'p2', userId: 'u-2' })],
    [activePlan({ id: 'p1' }), activePlan({ id: 'p2', source: 'study-agent' })],
    [activePlan({ id: 'p1' }), activePlan({ id: 'p2', status: 'COMPLETED' })],
    [activePlan({ id: 'p1', generationKey: 'LEARNING_LOOP:u-2:2026-09-03:v1' })],
    [activePlan({ id: '' })],
    [null],
  ];
  for (const candidates of unsafeSets) {
    let writes = 0;
    const { tx } = createTx({
      studyPlan: {
        findMany: async () => candidates,
        updateMany: async () => { writes += 1; return { count: candidates.length }; },
        create: async () => { throw new Error('unexpected create'); },
      },
    });
    await assert.rejects(
      repo.archiveScoreCenterPlans(tx, USER, learningIntent()),
      (error) => error.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE' && error.status === 409,
    );
    assert.equal(writes, 0, 'a rejected archive must not write anything');
  }
  assert.throws(
    () => assertArchiveCandidates([activePlan({ id: 'p9', userId: 'u-2' })], learningIntent()),
    (error) => error.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE',
  );
});

test('GU-11: a conditional-update count mismatch is a conflict, never a silent partial archive', async () => {
  const { tx } = createTx({
    studyPlan: {
      findMany: async () => [activePlan({ id: 'p1' }), activePlan({ id: 'p2' })],
      updateMany: async () => ({ count: 1 }),
      create: async () => { throw new Error('unexpected create'); },
    },
  });
  await assert.rejects(
    repo.archiveScoreCenterPlans(tx, USER, learningIntent()),
    (error) => error.code === 'PLAN_ARCHIVE_COUNT_MISMATCH' && error.status === 409,
  );
  assert.throws(
    () => assertConditionalArchiveCount(2, 1),
    (error) => error.code === 'PLAN_ARCHIVE_COUNT_MISMATCH',
  );
  assert.doesNotThrow(() => assertConditionalArchiveCount(0, 0));
});

test('GU-12: an empty candidate set archives nothing and issues no update', async () => {
  const { tx, record } = createTx();
  const result = await repo.archiveScoreCenterPlans(tx, USER, learningIntent());
  assert.deepEqual(result, { count: 0, ids: [] });
  assert.equal(record.archive.length, 0);
});

// ---------------------------------------------------------------------------
// Group 4 — legitimate generation-identity reuse / archived or foreign plans
// ---------------------------------------------------------------------------

test('GU-13: a same-identity ACTIVE plan is reused without archiving or creating again', async () => {
  await withDatabaseUrl(async () => {
    const generationKey = `LEARNING_LOOP:${USER}:2026-09-03:v1`;
    const existing = activePlan({ generationKey, tasks: [] });
    const { service, record } = createServiceHarness({
      adapters: { studyPlanRepository: memoryPlanRepository({ rows: new Map([[`${USER}:${generationKey}`, existing]]) }) },
    });
    const plan = await service.generateDailyPlanFromState(USER, {
      availableMinutes: 60,
      scheduledDate: '2026-09-03',
      generationKey,
    });
    assert.equal(plan.id, existing.id);
    assert.equal(record.archive.length, 0, 'idempotent reuse must not archive a live plan');
    assert.equal(record.create.length, 0);
  });
});

test('GU-14: an ARCHIVED plan for the same generation identity is rejected, not returned', async () => {
  await withDatabaseUrl(async () => {
    const generationKey = `LEARNING_LOOP:${USER}:2026-09-03:v1`;
    const archived = activePlan({ generationKey, status: 'ARCHIVED', tasks: [] });
    const { service, record } = createServiceHarness({
      adapters: { studyPlanRepository: memoryPlanRepository({ rows: new Map([[`${USER}:${generationKey}`, archived]]) }) },
    });
    await assert.rejects(
      service.generateDailyPlanFromState(USER, { availableMinutes: 60, scheduledDate: '2026-09-03', generationKey }),
      (error) => error.code === 'PLAN_STATE_CONFLICT' && error.status === 409,
    );
    assert.equal(record.archive.length, 0);
  });
});

test('GU-15: a bound plan that belongs to another user or source is rejected, not returned as reuse', async () => {
  await withDatabaseUrl(async () => {
    for (const boundPlan of [activePlan({ userId: 'u-2' }), activePlan({ source: 'study-agent' })]) {
      const adapter = actionAdapterStub({
        async findBoundPlan() { return boundPlan; },
      });
      const { service, record } = createServiceHarness({ adapters: { actionAdapter: adapter } });
      await assert.rejects(
        service.generateDailyPlanFromState(USER, { availableMinutes: 60, scheduledDate: '2026-09-03' }),
        (error) => error.code === 'PLAN_OWNERSHIP_CONFLICT' || error.code === 'PLAN_SOURCE_CONFLICT',
      );
      assert.equal(record.archive.length, 0, 'a rejected bound plan must keep the live plan untouched');
    }
  });
});

// ---------------------------------------------------------------------------
// Group 5 — Action association / partial binding / P2002 / bind failure
// ---------------------------------------------------------------------------

function actionDelegate({ upsertError, rows = new Map() } = {}) {
  const calls = { upsert: 0, findUnique: 0, findMany: 0, updateMany: 0 };
  const delegate = {
    async upsert() {
      calls.upsert += 1;
      if (upsertError) throw upsertError;
      throw new Error('not used');
    },
    async findUnique() { calls.findUnique += 1; return null; },
    async findMany() { calls.findMany += 1; return []; },
    async updateMany() { calls.updateMany += 1; return { count: 0 }; },
  };
  return { delegate, calls };
}

test('GU-16: a P2002 inside the transaction exits the failed transaction without querying it again', async () => {
  const upsertError = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
  const { delegate, calls } = actionDelegate({ upsertError });
  const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
  const tx = { recommendationAction: delegate };

  await assert.rejects(
    adapter.createOrGetAction({
      userId: USER,
      scheduledDate: '2026-09-03',
      actionType: 'PRACTICE',
      targetType: 'KNOWLEDGE_NODE',
      targetId: 'node-1',
      reason: 'x',
      evidenceRefs: [],
    }, tx),
    (error) => error.code === 'PLAN_ACTION_CREATE_CONFLICT' && error.status === 409,
  );
  assert.equal(calls.upsert, 1);
  assert.equal(calls.findUnique, 0, 'the aborted transaction must not be queried again');
});

test('GU-17: partial binding is not accepted as a complete reuse basis', async () => {
  const action = { id: 'a1', studyTaskId: null, studyTask: null };
  const delegate = {
    async findMany() { return [{ id: 'a1', studyTaskId: null, studyTask: null }, { id: 'a2', studyTaskId: 't2', studyTask: { planId: 'p1', plan: activePlan({ tasks: [] }) } }]; },
  };
  const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
  assert.equal(await adapter.findBoundPlan(['a1', 'a2'], USER), null);
  assert.equal(await adapter.findBoundPlan([], USER), null);
});

test('GU-18: actions bound to different plans are never mixed into one reused plan', async () => {
  const delegate = {
    async findMany() {
      return [
        { id: 'a1', studyTaskId: 't1', studyTask: { planId: 'p1', plan: activePlan({ id: 'p1', tasks: [] }) } },
        { id: 'a2', studyTaskId: 't2', studyTask: { planId: 'p2', plan: activePlan({ id: 'p2', tasks: [] }) } },
      ];
    },
  };
  const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
  assert.equal(await adapter.findBoundPlan(['a1', 'a2'], USER), null);
});

test('GU-19: an action whose plan belongs to another user is not a reusable binding', async () => {
  const delegate = {
    async findMany() {
      return [{ id: 'a1', studyTaskId: 't1', studyTask: { planId: 'p1', plan: activePlan({ id: 'p1', userId: 'u-2', tasks: [] }) } }];
    },
  };
  const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
  assert.equal(await adapter.findBoundPlan(['a1'], USER), null);
});

test('GU-20: binding verifies action and task ownership and refuses rebinding to another task', async () => {
  const calls = [];
  const delegate = {
    async findUnique(args) {
      calls.push(['findUnique', args]);
      if (args.where.id === 'a1') return { userId: USER, studyTaskId: null };
      if (args.where.id === 'a2') return { userId: USER, studyTaskId: 't-other' };
      return null;
    },
    async updateMany(args) { calls.push(['updateMany', args]); return { count: 1 }; },
  };
  const studyTask = {
    async findUnique(args) {
      calls.push(['taskFindUnique', args]);
      return { plan: { userId: USER } };
    },
  };
  const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate, studyTask });
  const tx = { recommendationAction: delegate, studyTask };

  assert.equal(await adapter.bindStudyTask('a1', 't1', tx, { userId: USER }), true);
  assert.deepEqual(calls.at(-1)[1].where, { id: 'a1', studyTaskId: null, userId: USER });

  await assert.rejects(
    adapter.bindStudyTask('a2', 't1', tx, { userId: USER }),
    (error) => error.code === 'PLAN_ACTION_BIND_CONFLICT',
  );

  const foreign = {
    async findUnique() { return { userId: USER, studyTaskId: null }; },
    async updateMany() { return { count: 1 }; },
  };
  const foreignTask = { async findUnique() { return { plan: { userId: 'u-2' } }; } };
  const foreignAdapter = new RecommendationActionAdapterService({
    recommendationAction: foreign,
    studyTask: foreignTask,
  });
  await assert.rejects(
    foreignAdapter.bindStudyTask('a1', 't1', { recommendationAction: foreign, studyTask: foreignTask }, { userId: USER }),
    (error) => error.code === 'PLAN_ACTION_TASK_OWNERSHIP_CONFLICT',
  );
});

// ---------------------------------------------------------------------------
// Group 6 — HTTP mapping / safe exception propagation / stale compatibility
// ---------------------------------------------------------------------------

function controllerHarness(serviceImpl, fallback = null) {
  const calls = { fallback: 0, statuses: [] };
  const service = {
    async generateDailyPlan() { return serviceImpl(); },
    async getTodayScoreCenterPlan() { calls.fallback += 1; return fallback; },
  };
  const controller = new ScoreCenterController(service);
  const res = { status(code) { calls.statuses.push(code); return this; } };
  return { controller, res, calls };
}

async function callGenerate(controller, res) {
  return controller.generate({ id: USER, role: 'student' }, { availableMinutes: 60 }, res);
}

test('GU-21: ownership/source/state conflicts surface as 409 and never fall back to a stale plan', async () => {
  for (const code of ['PLAN_OWNERSHIP_CONFLICT', 'PLAN_SOURCE_CONFLICT', 'PLAN_STATE_CONFLICT', 'PLAN_ARCHIVE_CANDIDATE_UNSAFE']) {
    const { controller, res, calls } = controllerHarness(() => { throw new PlanWriteGuardError(code, code, 409); }, { id: 'stale' });
    await assert.rejects(callGenerate(controller, res), (error) => error instanceof ConflictException);
    assert.equal(calls.fallback, 0);
  }
});

test('GU-22: lock contention surfaces as 503, while an ordinary failure keeps the existing stale fallback', async () => {
  const { controller, res, calls } = controllerHarness(
    () => { throw new PlanWriteGuardError('PLAN_LOCK_CONTENTION', 'busy', 503); },
    { id: 'stale' },
  );
  await assert.rejects(callGenerate(controller, res), (error) => error instanceof ServiceUnavailableException);
  assert.equal(calls.fallback, 0);

  const ordinary = controllerHarness(() => { throw new Error('engine down'); }, { id: 'stale', stale: false });
  const result = await callGenerate(ordinary.controller, ordinary.res);
  assert.equal(ordinary.calls.fallback, 1);
  assert.deepEqual(ordinary.calls.statuses, [200]);
  assert.equal(result.stale, true);
  assert.equal(result.id, 'stale');

  const noFallback = controllerHarness(() => { throw new Error('engine down'); }, null);
  await assert.rejects(callGenerate(noFallback.controller, noFallback.res), /engine down/);
});

// ---------------------------------------------------------------------------
// Group 7 — legacy clients and other shared consumers
// ---------------------------------------------------------------------------

test('GU-23: the legacy no-generationKey path still writes one score-center plan, but refuses an Agent source', async () => {
  const { service, record } = createServiceHarness();
  const plan = await service.generateDailyPlanFromState(USER, { availableMinutes: 60, scheduledDate: '2026-09-03' });
  assert.equal(plan.id, 'plan-new');
  assert.ok(record.archiveFindMany, 'legacy path still reads the complete archive candidate set');
  assert.equal(record.archive.length, 0, 'an empty candidate set issues no archive update');
  assert.equal(record.create.length, 1);
  assert.equal(record.create[0].data.source, 'score-center');

  const agent = createServiceHarness();
  await assert.rejects(
    agent.service.generateDailyPlanFromState(USER, {
      availableMinutes: 60,
      scheduledDate: '2026-09-03',
      source: 'study-agent',
    }),
    (error) => error.code === 'PLAN_SOURCE_CONFLICT',
  );
  assert.equal(agent.record.archive.length, 0, 'a refused write must not archive anything');
});

test('GU-24: existing consumers keep their contract (legacy creationKey, shared adapter without ownership option)', async () => {
  const legacy = RecommendationActionAdapterService.creationKey({
    userId: USER,
    scheduledDate: '2026-09-03',
    actionType: 'PRACTICE',
    targetType: 'KNOWLEDGE_NODE',
    targetId: 'node-1',
  });
  assert.equal(legacy, 'u-1:2026-09-03:PRACTICE:KNOWLEDGE_NODE:node-1');
  assert.equal(
    RecommendationActionAdapterService.resolveCreationKey({
      userId: USER,
      scheduledDate: '2026-09-03',
      generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1`,
      actionType: 'PRACTICE',
      targetType: 'KNOWLEDGE_NODE',
      targetId: 'node-1',
    }),
    createRecommendationActionKey(`LEARNING_LOOP:${USER}:2026-09-03:v1`, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1'),
  );

  // Transfer-probe and other shared consumers call bindStudyTask without the
  // optional ownership scope and must keep the previous boolean contract.
  const delegate = {
    async updateMany() { return { count: 0 }; },
    async findUnique() { return { studyTaskId: 't-old' }; },
  };
  const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
  assert.equal(await adapter.bindStudyTask('a1', 't-new', { recommendationAction: delegate }), false);
});

// ===========================================================================
// A0.1-R1 rework: GR-01 to GR-18
// ===========================================================================

function stubRecommendationResult(service, drafts = [draft()]) {
  service.runRecommendationForUser = async () => ({
    result: { items: drafts },
    nodeById: new Map([
      ['node-1', { id: 'node-1', name: '树', subject: 'DS' }],
      ['node-2', { id: 'node-2', name: '图', subject: 'DS' }],
    ]),
    breakdownByNode: new Map([['node-1', { mastery: 20 }], ['node-2', { mastery: 20 }]]),
    accuracyRateByNode: { 'node-1': 40 },
    overallAccuracyRate: 40,
    user: { targetScore: 115, currentScore: 70, examDate: null, remainingDays: 96, dailyHours: 3, stage: '强化' },
    daysToExam: 96,
  });
  return service;
}

/**
 * In-memory Prisma-shaped store with real transaction staging: mutations made
 * through the transaction view are discarded when the callback throws. It is a
 * test double — it proves control flow, never real PostgreSQL behaviour.
 */
function createMemoryStore() {
  const state = { plans: new Map(), tasks: new Map(), actions: new Map(), seq: { plan: 0, task: 0, action: 0 } };
  const lockCalls = { count: 0 };
  const snapshot = () => structuredClone(state);
  const restore = (saved) => { state.plans = saved.plans; state.tasks = saved.tasks; state.actions = saved.actions; state.seq = saved.seq; };

  const actionForTask = (taskId) => [...state.actions.values()].find((a) => a.studyTaskId === taskId);
  const planView = (plan) => ({
    ...plan,
    tasks: [...state.tasks.values()]
      .filter((t) => t.planId === plan.id)
      .sort((a, b) => (a.generatedRank ?? 0) - (b.generatedRank ?? 0))
      .map((t) => ({ ...t, action: actionForTask(t.id) ? { id: actionForTask(t.id).id } : null })),
  });
  const actionView = (row) => {
    const task = row.studyTaskId ? state.tasks.get(row.studyTaskId) : null;
    if (!task) return { ...row, studyTask: null };
    const plan = state.plans.get(task.planId);
    return { ...row, studyTask: { planId: task.planId, plan: planView(plan) } };
  };

  const delegates = {
    recommendationAction: {
      async upsert({ where, create }) {
        const key = where.userId_creationKey;
        const existing = [...state.actions.values()].find((a) => a.userId === key.userId && a.creationKey === key.creationKey);
        if (existing) return { ...existing };
        const row = { id: `action-${++state.seq.action}`, studyTaskId: null, ...create };
        state.actions.set(row.id, row);
        return { ...row };
      },
      async findUnique({ where }) {
        let row = null;
        if (where.id) row = state.actions.get(where.id) ?? null;
        else if (where.userId_creationKey) {
          row = [...state.actions.values()].find((a) => a.userId === where.userId_creationKey.userId
            && a.creationKey === where.userId_creationKey.creationKey) ?? null;
        }
        return row ? { ...row } : null;
      },
      async findMany({ where }) {
        return [...state.actions.values()].filter((a) => {
          if (where.id?.in && !where.id.in.includes(a.id)) return false;
          if (where.userId !== undefined && a.userId !== where.userId) return false;
          if (where.studyTaskId?.in && !where.studyTaskId.in.includes(a.studyTaskId)) return false;
          if (where.creationKey?.in && !where.creationKey.in.includes(a.creationKey)) return false;
          if (typeof where.creationKey?.startsWith === 'string' && !a.creationKey.startsWith(where.creationKey.startsWith)) return false;
          return true;
        }).map(actionView);
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const row of state.actions.values()) {
          if (where.id !== undefined && row.id !== where.id) continue;
          if (where.studyTaskId !== undefined && row.studyTaskId !== where.studyTaskId) continue;
          if (where.userId !== undefined && row.userId !== where.userId) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    studyPlan: {
      async findMany({ where }) {
        return [...state.plans.values()]
          .filter((p) => (where.userId === undefined || p.userId === where.userId)
            && (where.source === undefined || p.source === where.source)
            && (where.status === undefined || p.status === where.status))
          .map((p) => ({ id: p.id, userId: p.userId, source: p.source, status: p.status, generationKey: p.generationKey ?? null }));
      },
      async findUnique({ where }) {
        if (where.userId_generationKey) {
          const { userId, generationKey } = where.userId_generationKey;
          const plan = [...state.plans.values()].find((p) => p.userId === userId && p.generationKey === generationKey);
          return plan ? planView(plan) : null;
        }
        const plan = state.plans.get(where.id);
        return plan ? planView(plan) : null;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const plan of state.plans.values()) {
          if (where.id?.in && !where.id.in.includes(plan.id)) continue;
          if (where.userId !== undefined && plan.userId !== where.userId) continue;
          if (where.source !== undefined && plan.source !== where.source) continue;
          if (where.status !== undefined && plan.status !== where.status) continue;
          Object.assign(plan, data);
          count += 1;
        }
        return { count };
      },
      async create({ data }) {
        const { tasks: nested, ...rest } = data;
        const plan = { id: `plan-${++state.seq.plan}`, createdAt: new Date('2026-09-03T00:00:00.000Z'), ...rest };
        state.plans.set(plan.id, plan);
        for (const task of nested?.create ?? []) {
          const row = { id: `task-${++state.seq.task}`, planId: plan.id, ...task };
          state.tasks.set(row.id, row);
        }
        return planView(plan);
      },
    },
    studyTask: {
      async create({ data }) {
        const task = { id: `task-${++state.seq.task}`, ...data };
        state.tasks.set(task.id, task);
        return task;
      },
      async findUnique({ where }) {
        const task = state.tasks.get(where.id);
        if (!task) return null;
        const plan = state.plans.get(task.planId);
        return { plan: { userId: plan?.userId } };
      },
    },
  };

  const makeTx = () => ({
    ...delegates,
    async $queryRaw() { lockCalls.count += 1; return [{ ok: 1 }]; },
  });
  const prisma = {
    ...delegates,
    async $transaction(callback) {
      const saved = snapshot();
      try {
        return await callback(makeTx());
      } catch (error) {
        restore(saved);
        throw error;
      }
    },
  };
  const seedPlan = (overrides = {}) => {
    const plan = { id: `plan-${++state.seq.plan}`, userId: USER, source: 'score-center', status: 'ACTIVE', generationKey: null, phase: 'score-center', modelVersion: 'score-center-v1', createdAt: new Date('2026-09-03T00:00:00.000Z'), ...overrides };
    state.plans.set(plan.id, plan);
    return plan;
  };
  const seedTask = (planId, overrides = {}) => {
    const task = { id: `task-${++state.seq.task}`, planId, knowledgeNodeId: 'node-1', scheduledDate: '2026-09-03', generatedRank: 1, ...overrides };
    state.tasks.set(task.id, task);
    return task;
  };
  const seedAction = (overrides = {}) => {
    const action = { id: `action-${++state.seq.action}`, userId: USER, studyTaskId: null, targetType: 'KNOWLEDGE_NODE', targetId: 'node-1', actionType: 'PRACTICE', creationKey: `seed-${state.seq.action}`, ...overrides };
    state.actions.set(action.id, action);
    return action;
  };
  return { state, lockCalls, prisma, seedPlan, seedTask, seedAction };
}

function agentInput(scheduledDate = '2026-09-03') {
  return {
    availableMinutes: 60,
    scheduledDate,
    source: 'study-agent',
    generationKey: `AGENT:${USER}:${scheduledDate}:v1`,
  };
}

function learningInput(scheduledDate = '2026-09-03') {
  return {
    availableMinutes: 60,
    scheduledDate,
    source: 'score-center',
    generationKey: `LEARNING_LOOP:${USER}:${scheduledDate}:v1`,
  };
}

// ---------------------------------------------------------------------------
// GR-01 .. GR-06, GR-14, GR-15 — identity, date and operation authorization
// ---------------------------------------------------------------------------

test('GR-01: null/undefined/empty/blank historical generationKey rejects the archive with zero writes', async () => {
  for (const generationKey of [null, undefined, '', '   ']) {
    let writes = 0;
    const candidates = [activePlan({ id: 'hist-1', generationKey })];
    const { tx } = createTx({
      studyPlan: {
        findMany: async () => candidates,
        updateMany: async () => { writes += 1; return { count: 1 }; },
        create: async () => { throw new Error('must not create'); },
      },
    });
    await assert.rejects(
      repo.archiveScoreCenterPlans(tx, USER, learningIntent()),
      (error) => error.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE' && error.status === 409,
      `generationKey ${String(generationKey)} must not be archivable`,
    );
    assert.equal(writes, 0);
  }
});

test('GR-02: a lawful candidate mixed with a key-less candidate rejects the whole archive (no partial write)', async () => {
  const writes = [];
  const { tx } = createTx({
    studyPlan: {
      findMany: async () => [activePlan({ id: 'lawful-1' }), activePlan({ id: 'legacy-1', generationKey: null })],
      updateMany: async (args) => { writes.push(args); return { count: 1 }; },
      create: async () => { throw new Error('must not create'); },
    },
  });
  await assert.rejects(repo.archiveScoreCenterPlans(tx, USER, learningIntent()), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(writes.length, 0);
});

test('GR-03: same user/date/source is not enough — crossing dates or manual↔automatic never authorizes archiving', async () => {
  const makeTx = (candidates) => {
    const writes = [];
    return {
      writes,
      tx: createTx({
        studyPlan: {
          findMany: async () => candidates,
          updateMany: async (args) => { writes.push(args); return { count: candidates.length }; },
          create: async () => { throw new Error('must not create'); },
        },
      }).tx,
    };
  };
  const dateIntent = learningIntent({ scheduledDate: '2026-09-04', generationKey: `LEARNING_LOOP:${USER}:2026-09-04:v1` });

  // yesterday's automatic plan vs today's intent
  const a = makeTx([activePlan({ id: 'yesterday', generationKey: `LEARNING_LOOP:${USER}:2026-09-02:v1` })]);
  await assert.rejects(repo.archiveScoreCenterPlans(a.tx, USER, learningIntent({ scheduledDate: '2026-09-03' })), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(a.writes.length, 0);
  // today's automatic plan vs tomorrow's intent
  const b = makeTx([activePlan({ id: 'today' })]);
  await assert.rejects(repo.archiveScoreCenterPlans(b.tx, USER, dateIntent), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(b.writes.length, 0);
  // a manual intent (no key) cannot replace a LEARNING_LOOP plan of the same date
  const manualIntent = { userId: USER, operation: 'MANUAL', scheduledDate: '2026-09-03', source: 'score-center' };
  const c = makeTx([activePlan({ id: 'auto-same-day' })]);
  await assert.rejects(repo.archiveScoreCenterPlans(c.tx, USER, manualIntent), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(c.writes.length, 0);
  // an automatic intent cannot replace a MANUAL-keyed plan of the same date
  const d = makeTx([activePlan({ id: 'manual-same-day', generationKey: `MANUAL:${USER}:2026-09-03:req-1` })]);
  await assert.rejects(repo.archiveScoreCenterPlans(d.tx, USER, learningIntent()), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(d.writes.length, 0);
  // positive control: the same MANUAL operation on the same date is allowed
  const e = makeTx([activePlan({ id: 'manual-same-day', generationKey: `MANUAL:${USER}:2026-09-03:req-1` })]);
  const result = await repo.archiveScoreCenterPlans(e.tx, USER, manualIntent);
  assert.deepEqual(result.ids, ['manual-same-day']);
  assert.equal(e.writes.length, 1);
});

test('GR-04: unknown generation namespaces are never trusted evidence', () => {
  assert.equal(parseGenerationIdentity('UNKNOWN:other:u'), null);
  assert.equal(parseGenerationIdentity('TRANSFER_PROBE:u-1:2026-09-03:v1'), null);
  assert.equal(parseGenerationIdentity('LEARNING_LOOP:u-1:2026-09-03'), null, 'missing version field');
  assert.equal(parseGenerationIdentity('LEARNING_LOOP:u-1:2026-09-03:v1:extra'), null, 'extra field');
  assert.equal(parseGenerationIdentity('LEARNING_LOOP::2026-09-03:v1'), null, 'blank user field');

  const intent = learningIntent();
  assert.throws(
    () => assertArchiveCandidates([activePlan({ id: 'u1', generationKey: 'UNKNOWN:other:u' })], intent),
    (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE',
  );
  assert.throws(
    () => buildPlanWriteIntent({ userId: USER, source: 'score-center', generationKey: 'UNKNOWN:other:u', scheduledDate: '2026-09-03' }),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID' && e.status === 409,
  );
});

test('GR-05: a user id in the wrong segment is rejected — positions are part of the contract', () => {
  // Structurally parsed, but the user field is `other`, not the authorized user.
  assert.equal(parseGenerationIdentity('LEARNING_LOOP:other:2026-09-03:u-1').userId, 'other');
  assert.equal(parseGenerationIdentity('AGENT:other:2026-09-03:u-1').userId, 'other');
  assert.equal(parseGenerationIdentity(`LEARNING_LOOP:${USER}:2026-09-03:v1`).userId, USER);

  assert.throws(
    () => requireReliableGenerationIdentity('LEARNING_LOOP:other:2026-09-03:u-1', USER),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
  assert.throws(
    () => buildPlanWriteIntent({ userId: USER, source: 'score-center', generationKey: 'LEARNING_LOOP:other:2026-09-03:u-1', scheduledDate: '2026-09-03' }),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
  assert.throws(
    () => buildPlanWriteIntent({ userId: USER, source: 'score-center', generationKey: `AGENT:other:2026-09-03:${USER}`, scheduledDate: '2026-09-03' }),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
});

test('GR-06: malformed or impossible calendar dates in an identity are rejected', () => {
  for (const key of [
    `LEARNING_LOOP:${USER}:2026-02-30:v1`,
    `LEARNING_LOOP:${USER}:2026-13-01:v1`,
    `LEARNING_LOOP:${USER}:invalid-date:v1`,
    `LEARNING_LOOP:${USER}:2026-9-3:v1`,
    `LEARNING_LOOP:${USER}:2026-02-29:v1`,
  ]) {
    assert.equal(parseGenerationIdentity(key), null, key);
    assert.throws(
      () => buildPlanWriteIntent({ userId: USER, source: 'score-center', generationKey: key, scheduledDate: '2026-09-03' }),
      (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
      key,
    );
  }
  assert.equal(parseGenerationIdentity(`LEARNING_LOOP:${USER}:2024-02-29:v1`).date, '2024-02-29');
  // identity date disagrees with the authorized business date
  assert.throws(
    () => buildPlanWriteIntent({ userId: USER, source: 'score-center', generationKey: `LEARNING_LOOP:${USER}:2026-09-04:v1`, scheduledDate: '2026-09-03' }),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
  // identity namespace disagrees with the declared source
  assert.throws(
    () => buildPlanWriteIntent({ userId: USER, source: 'study-agent', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1`, scheduledDate: '2026-09-03' }),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
});

test('GR-14: a key-less empty-task plan is never given a guessed date and is not archivable', async () => {
  let writes = 0;
  const { tx } = createTx({
    studyPlan: {
      findMany: async () => [{ ...activePlan({ id: 'empty-legacy', generationKey: null }), tasks: [] }],
      updateMany: async () => { writes += 1; return { count: 1 }; },
      create: async () => { throw new Error('must not create'); },
    },
  });
  await assert.rejects(repo.archiveScoreCenterPlans(tx, USER, learningIntent()), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(writes, 0);
});

test('GR-15: task dates/order never decide plan ownership — the generation identity date does', async () => {
  const run = async (candidates, intent) => {
    const writes = [];
    const { tx } = createTx({
      studyPlan: {
        findMany: async () => candidates,
        updateMany: async (args) => { writes.push(args); return { count: candidates.length }; },
        create: async () => { throw new Error('must not create'); },
      },
    });
    try {
      const result = await repo.archiveScoreCenterPlans(tx, USER, intent);
      return { ok: true, result, writes: writes.length };
    } catch (error) {
      return { ok: false, code: error.code, writes: writes.length };
    }
  };
  const mixed = { ...activePlan({ id: 'multi-date' }), tasks: [
    { scheduledDate: '2026-09-05' }, { scheduledDate: '2026-09-02' }, { scheduledDate: '2026-09-03' },
  ] };
  // allowed: identity date is 2026-09-03; task dates/order are irrelevant
  const a = await run([mixed], learningIntent());
  assert.equal(a.ok, true);
  assert.equal(a.writes, 1);
  // changed (postponed) task dates keep the same identity: still same plan
  const postponed = { ...activePlan({ id: 'postponed' }), tasks: [{ scheduledDate: '2026-10-01' }] };
  const b = await run([postponed], learningIntent());
  assert.equal(b.ok, true);
  // task dates equal the intent date but the identity belongs to a FUTURE date → reject
  const futureIdentity = activePlan({ id: 'future-id', generationKey: `LEARNING_LOOP:${USER}:2026-09-04:v1` });
  futureIdentity.tasks = [{ scheduledDate: '2026-09-03' }];
  const c = await run([futureIdentity], learningIntent());
  assert.equal(c.ok, false);
  assert.equal(c.code, 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(c.writes, 0);
  // two plans share task dates; operation comes from identity, and one unsafe candidate rejects all
  const sameDates = { ...activePlan({ id: 'manual-sibling', generationKey: `MANUAL:${USER}:2026-09-03:req-9` }), tasks: [{ scheduledDate: '2026-09-03' }] };
  const sibling = { ...activePlan({ id: 'learning-sibling' }), tasks: [{ scheduledDate: '2026-09-03' }] };
  const d = await run([sibling, sameDates], learningIntent());
  assert.equal(d.ok, false);
  assert.equal(d.writes, 0);
});

// ---------------------------------------------------------------------------
// GR-07 .. GR-09 — Agent must never replace an ordinary recommendation
// ---------------------------------------------------------------------------

test('GR-07: a real AGENT generation identity never authorizes archiving a score-center plan', async () => {
  const intent = buildPlanWriteIntent({
    userId: USER,
    source: 'study-agent',
    generationKey: `AGENT:${USER}:2026-09-03:v1`,
    scheduledDate: '2026-09-03',
  });
  assert.equal(intent.operation, 'AGENT');
  assert.equal(intent.source, 'study-agent');
  assert.throws(
    () => assertArchiveCandidates([activePlan({ id: 'recommended', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1` })], intent),
    (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE' && e.status === 409,
  );
  // and an ordinary recommendation intent cannot masquerade as AGENT
  assert.throws(
    () => buildPlanWriteIntent({ userId: USER, source: 'score-center', generationKey: `AGENT:${USER}:2026-09-03:v1`, scheduledDate: '2026-09-03' }),
    (e) => e.code === 'PLAN_GENERATION_IDENTITY_INVALID',
  );
});

test('GR-08: Agent with an Action adapter rejects the whole write and leaves no plan, task or Action', async () => {
  await withDatabaseUrl(async () => {
    const store = createMemoryStore();
    const existing = store.seedPlan({ id: 'recommended-plan', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1` });
    store.seedTask(existing.id, { generatedRank: 1 });
    const adapter = new RecommendationActionAdapterService(store.prisma);
    const service = stubRecommendationResult(new RecommendationService(store.prisma, adapter, new StudyPlanRepository(store.prisma)));

    await assert.rejects(service.generateDailyPlanFromState(USER, agentInput()), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE' && e.status === 409);
    assert.equal(store.state.plans.size, 1, 'no replacement plan was created');
    assert.equal(store.state.plans.get('recommended-plan').status, 'ACTIVE', 'the existing recommendation stays untouched');
    assert.equal(store.state.actions.size, 0, 'the created Action was rolled back with the failed transaction');
    assert.equal(store.state.tasks.size, 1, 'no task was added');
  });
});

test('GR-09: Agent without an Action adapter also refuses to archive; empty candidates still allow a legal Agent plan', async () => {
  await withDatabaseUrl(async () => {
    const store = createMemoryStore();
    const existing = store.seedPlan({ id: 'recommended-plan', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1` });
    store.seedTask(existing.id, { generatedRank: 1 });
    const service = stubRecommendationResult(new RecommendationService(store.prisma, undefined, new StudyPlanRepository(store.prisma)));
    await assert.rejects(service.generateDailyPlanFromState(USER, agentInput()), (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
    assert.equal(store.state.plans.size, 1);
    assert.equal(store.state.plans.get('recommended-plan').status, 'ACTIVE');
  });
  await withDatabaseUrl(async () => {
    // positive control: no existing score-center candidate → legal Agent creation + safe replay
    const store = createMemoryStore();
    const adapter = new RecommendationActionAdapterService(store.prisma);
    const service = stubRecommendationResult(new RecommendationService(store.prisma, adapter, new StudyPlanRepository(store.prisma)));
    const first = await service.generateDailyPlanFromState(USER, agentInput());
    assert.equal(first.source, 'study-agent');
    assert.equal(first.generationKey, `AGENT:${USER}:2026-09-03:v1`);
    const counts = { plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size };
    const replay = await service.generateDailyPlanFromState(USER, agentInput());
    assert.equal(replay.id, first.id);
    assert.deepEqual({ plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size }, counts);
  });
  await withDatabaseUrl(async () => {
    const store = createMemoryStore();
    const service = stubRecommendationResult(new RecommendationService(store.prisma, undefined, new StudyPlanRepository(store.prisma)));
    const plan = await service.generateDailyPlanFromState(USER, agentInput());
    assert.equal(plan.source, 'study-agent');
    assert.equal(store.state.plans.size, 1);
  });
});

// ---------------------------------------------------------------------------
// GR-10, GR-16, GR-17 — Action linkage and replay compatibility
// ---------------------------------------------------------------------------

test('GR-10: a generation-identity hit with partial or wrong Action linkage is rejected, not reused', async () => {
  await withDatabaseUrl(async () => {
    for (const variant of ['partial', 'wrong-target', 'foreign-user']) {
      const store = createMemoryStore();
      const plan = store.seedPlan({ id: 'existing', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1` });
      const t1 = store.seedTask(plan.id, { id: 'task-a', knowledgeNodeId: 'node-1', generatedRank: 1 });
      const t2 = store.seedTask(plan.id, { id: 'task-b', knowledgeNodeId: 'node-2', generatedRank: 2 });
      store.seedAction({
        id: 'act-a',
        studyTaskId: t1.id,
        targetId: variant === 'wrong-target' ? 'node-2' : 'node-1',
        userId: variant === 'foreign-user' ? 'u-2' : USER,
        creationKey: `ACTION:LEARNING_LOOP:${USER}:2026-09-03:v1:PRACTICE:KNOWLEDGE_NODE:node-1`,
      });
      if (variant !== 'partial') {
        store.seedAction({
          id: 'act-b',
          studyTaskId: t2.id,
          targetId: 'node-2',
          creationKey: `ACTION:LEARNING_LOOP:${USER}:2026-09-03:v1:PRACTICE:KNOWLEDGE_NODE:node-2`,
        });
      }
      const adapter = new RecommendationActionAdapterService(store.prisma);
      const service = stubRecommendationResult(new RecommendationService(store.prisma, adapter, new StudyPlanRepository(store.prisma)));
      const before = { plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size };

      await assert.rejects(service.generateDailyPlanFromState(USER, learningInput()), (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409, variant);
      assert.deepEqual({ plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size }, before, variant);
      assert.equal(store.state.plans.get('existing').status, 'ACTIVE', variant);
    }
  });
});

test('GR-16: a valid generationKey replay with complete linkage reuses the plan without duplicates', async () => {
  await withDatabaseUrl(async () => {
    const store = createMemoryStore();
    const adapter = new RecommendationActionAdapterService(store.prisma);
    const service = stubRecommendationResult(new RecommendationService(store.prisma, adapter, new StudyPlanRepository(store.prisma)));
    const first = await service.generateDailyPlanFromState(USER, learningInput());
    assert.equal(store.state.plans.size, 1);
    assert.equal(store.state.tasks.size, 1);
    assert.equal(store.state.actions.size, 1);
    const counts = { plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size };
    const replay = await service.generateDailyPlanFromState(USER, learningInput());
    assert.equal(replay.id, first.id);
    assert.deepEqual({ plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size }, counts);
  });
});

test('GR-17: the non-transaction transfer-probe consumer keeps its creationKey and recovery contract', async () => {
  await withDatabaseUrl(async () => {
    const created = [];
    const delegate = {
      async upsert(args) { created.push(args); return { id: 'probe-action', ...args.create }; },
      async findUnique() { return null; },
    };
    const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
    const action = await adapter.createOrGetAction({
      userId: USER,
      scheduledDate: '2026-09-03',
      generationKey: `probe:${USER}:node-1:2026-09-03`,
      actionType: 'TRANSFER_PROBE',
      targetType: 'KNOWLEDGE_NODE',
      targetId: 'node-1',
      reason: '迁移复测',
      evidenceRefs: [],
    });
    assert.equal(action.actionType, 'TRANSFER_PROBE');
    assert.equal(created[0].create.creationKey, `ACTION:probe:${USER}:node-1:2026-09-03:TRANSFER_PROBE:KNOWLEDGE_NODE:node-1`);
    // legacy boolean bind contract without ownership scope
    const bindDelegate = {
      async updateMany() { return { count: 0 }; },
      async findUnique() { return { studyTaskId: 't-old' }; },
    };
    const bind = new RecommendationActionAdapterService({ recommendationAction: bindDelegate });
    assert.equal(await bind.bindStudyTask('a1', 't-new'), false);
  });
});

// ---------------------------------------------------------------------------
// GR-11 .. GR-13, GR-18 — P2002 recovery and error propagation
// ---------------------------------------------------------------------------

test('GR-11: a non-transactional P2002 reads back the real winner and only reuses it when it matches', async () => {
  await withDatabaseUrl(async () => {
    const input = {
      userId: USER,
      scheduledDate: '2026-09-03',
      actionType: 'PRACTICE',
      targetType: 'KNOWLEDGE_NODE',
      targetId: 'node-1',
      reason: 'x',
      evidenceRefs: [],
    };
    const creationKey = `u-1:2026-09-03:PRACTICE:KNOWLEDGE_NODE:node-1`;
    const p2002 = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    const winner = { id: 'winner', userId: USER, creationKey };

    const recoverable = {
      async upsert() { throw p2002; },
      async findUnique(args) {
        assert.deepEqual(args.where.userId_creationKey, { userId: USER, creationKey });
        return winner;
      },
    };
    const adapter = new RecommendationActionAdapterService({ recommendationAction: recoverable });
    assert.equal((await adapter.createOrGetAction(input)).id, 'winner');

    for (const row of [null, { ...winner, userId: 'u-2' }, { ...winner, creationKey: 'other' }]) {
      const adapter2 = new RecommendationActionAdapterService({
        recommendationAction: { async upsert() { throw p2002; }, async findUnique() { return row; } },
      });
      await assert.rejects(adapter2.createOrGetAction(input), (e) => e.code === 'PLAN_ACTION_CREATE_CONFLICT' && e.status === 409);
    }

    const other = Object.assign(new Error('connection reset'), { code: 'P1017' });
    const adapter3 = new RecommendationActionAdapterService({
      recommendationAction: { async upsert() { throw other; }, async findUnique() { throw new Error('must not read'); } },
    });
    await assert.rejects(adapter3.createOrGetAction(input), (e) => e === other);
  });
});

function generationTaskPlan(overrides = {}) {
  return {
    id: 'plan-generated',
    userId: USER,
    source: 'score-center',
    status: 'ACTIVE',
    generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v1`,
    tasks: [{ id: 'task-1', knowledgeNodeId: 'node-1', generatedRank: 1 }],
    ...overrides,
  };
}

test('GR-12: a task/action count mismatch is a 409 domain conflict and never becomes a stale 200', async () => {
  await withDatabaseUrl(async () => {
    const adapter = actionAdapterStub();
    const repository = {
      async findByGenerationKey() { return null; },
      async createOrGetByGenerationKey() { return generationTaskPlan({ tasks: [{ id: 't1' }, { id: 't2' }] }); },
    };
    const { service } = createServiceHarness({ adapters: { actionAdapter: adapter, studyPlanRepository: repository } });
    await assert.rejects(
      service.generateDailyPlanFromState(USER, learningInput()),
      (e) => e.code === 'PLAN_TASK_COUNT_MISMATCH' && e.status === 409,
    );

    const { controller, res, calls } = controllerHarness(
      () => { throw new PlanWriteGuardError('PLAN_TASK_COUNT_MISMATCH', 'mismatch', 409); },
      { id: 'stale' },
    );
    await assert.rejects(callGenerate(controller, res), (e) => e instanceof ConflictException);
    assert.equal(calls.fallback, 0);
  });
});

test('GR-13: bindStudyTask returning false raises PLAN_ACTION_BIND_CONFLICT 409 and never enters stale', async () => {
  await withDatabaseUrl(async () => {
    const adapter = actionAdapterStub({ async bindStudyTask() { return false; } });
    const repository = {
      async findByGenerationKey() { return null; },
      async createOrGetByGenerationKey() { return generationTaskPlan(); },
    };
    const { service } = createServiceHarness({ adapters: { actionAdapter: adapter, studyPlanRepository: repository } });
    await assert.rejects(
      service.generateDailyPlanFromState(USER, learningInput()),
      (e) => e.code === 'PLAN_ACTION_BIND_CONFLICT' && e.status === 409,
    );

    const { controller, res, calls } = controllerHarness(
      () => { throw new PlanWriteGuardError('PLAN_ACTION_BIND_CONFLICT', 'bind failed', 409); },
      { id: 'stale' },
    );
    await assert.rejects(callGenerate(controller, res), (e) => e instanceof ConflictException);
    assert.equal(calls.fallback, 0);
  });
});

test('GR-18: an ordinary recommendation generation failure keeps the legal 200 stale fallback', async () => {
  const { controller, res, calls } = controllerHarness(
    () => { throw new Error('recommendation engine unavailable'); },
    { id: 'last-valid', stale: false },
  );
  const result = await callGenerate(controller, res);
  assert.equal(calls.fallback, 1);
  assert.deepEqual(calls.statuses, [200]);
  assert.equal(result.id, 'last-valid');
  assert.equal(result.stale, true);
});

// ===========================================================================
// A0.1-R2: RR-01 to RR-16 (appended only; the original 42 tests above are
// untouched, including their shared fixtures).
// ===========================================================================

/**
 * RR-dedicated in-memory Prisma-shaped store. Differences from the GR store:
 * `studyTask.findMany` exists (for the missing-task re-read branch), queries are
 * recorded for evidence, and hooks can hide/corrupt a plan's `tasks`.
 */
function createRrStore(hooks = {}) {
  const state = { plans: new Map(), tasks: new Map(), actions: new Map(), seq: { plan: 0, task: 0, action: 0 } };
  const stats = { planUpdateMany: 0, taskReload: 0 };
  const queries = [];
  const snapshot = () => structuredClone(state);
  const restore = (saved) => { state.plans = saved.plans; state.tasks = saved.tasks; state.actions = saved.actions; state.seq = saved.seq; };
  const planTasks = (planId) => [...state.tasks.values()]
    .filter((t) => t.planId === planId)
    .sort((a, b) => (a.generatedRank ?? 0) - (b.generatedRank ?? 0));
  const actionForTask = (taskId) => [...state.actions.values()].find((a) => a.studyTaskId === taskId);
  const planView = (plan) => ({
    ...plan,
    tasks: planTasks(plan.id).map((t) => ({ ...t, action: actionForTask(t.id) ? { id: actionForTask(t.id).id } : null })),
  });
  const actionView = (row) => {
    const task = row.studyTaskId ? state.tasks.get(row.studyTaskId) : null;
    if (!task) return { ...row, studyTask: null };
    const plan = state.plans.get(task.planId);
    return { ...row, studyTask: { planId: task.planId, plan: planView(plan) } };
  };

  const delegates = {
    recommendationAction: {
      async upsert({ where, create }) {
        const key = where.userId_creationKey;
        const existing = [...state.actions.values()].find((a) => a.userId === key.userId && a.creationKey === key.creationKey);
        if (existing) return { ...existing };
        const row = { id: `action-${++state.seq.action}`, studyTaskId: null, ...create };
        state.actions.set(row.id, row);
        return { ...row };
      },
      async findUnique({ where }) {
        if (where.id) return state.actions.get(where.id) ? { ...state.actions.get(where.id) } : null;
        if (where.userId_creationKey) {
          const row = [...state.actions.values()].find((a) => a.userId === where.userId_creationKey.userId
            && a.creationKey === where.userId_creationKey.creationKey);
          return row ? { ...row } : null;
        }
        return null;
      },
      async findMany({ where }) {
        queries.push(where);
        return [...state.actions.values()].filter((a) => {
          if (where.id?.in && !where.id.in.includes(a.id)) return false;
          if (where.userId !== undefined && a.userId !== where.userId) return false;
          if (where.studyTaskId?.in && !where.studyTaskId.in.includes(a.studyTaskId)) return false;
          if (where.creationKey?.in && !where.creationKey.in.includes(a.creationKey)) return false;
          if (typeof where.creationKey?.startsWith === 'string' && !a.creationKey.startsWith(where.creationKey.startsWith)) return false;
          return true;
        }).map(actionView);
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const row of state.actions.values()) {
          if (where.id !== undefined && row.id !== where.id) continue;
          if (where.studyTaskId !== undefined && row.studyTaskId !== where.studyTaskId) continue;
          if (where.userId !== undefined && row.userId !== where.userId) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    studyPlan: {
      async findMany({ where }) {
        return [...state.plans.values()]
          .filter((p) => (where.userId === undefined || p.userId === where.userId)
            && (where.source === undefined || p.source === where.source)
            && (where.status === undefined || p.status === where.status))
          .map((p) => ({ id: p.id, userId: p.userId, source: p.source, status: p.status, generationKey: p.generationKey ?? null }));
      },
      async findUnique({ where }) {
        if (where.userId_generationKey) {
          const { userId, generationKey } = where.userId_generationKey;
          const plan = [...state.plans.values()].find((p) => p.userId === userId && p.generationKey === generationKey);
          if (!plan) return null;
          const view = planView(plan);
          if (hooks.omitTasksFor === plan.id) delete view.tasks;
          if (hooks.corruptTasksFor === plan.id) view.tasks = 'not-an-array';
          return view;
        }
        const plan = state.plans.get(where.id);
        return plan ? planView(plan) : null;
      },
      async updateMany({ where, data }) {
        stats.planUpdateMany += 1;
        let count = 0;
        for (const plan of state.plans.values()) {
          if (where.id?.in && !where.id.in.includes(plan.id)) continue;
          if (where.userId !== undefined && plan.userId !== where.userId) continue;
          if (where.source !== undefined && plan.source !== where.source) continue;
          if (where.status !== undefined && plan.status !== where.status) continue;
          Object.assign(plan, data);
          count += 1;
        }
        return { count };
      },
      async create({ data }) {
        const { tasks: nested, ...rest } = data;
        const plan = { id: `plan-${++state.seq.plan}`, createdAt: new Date('2026-09-03T00:00:00.000Z'), ...rest };
        state.plans.set(plan.id, plan);
        for (const task of nested?.create ?? []) {
          const row = { id: `task-${++state.seq.task}`, planId: plan.id, ...task };
          state.tasks.set(row.id, row);
        }
        return planView(plan);
      },
    },
    studyTask: {
      async create({ data }) {
        const task = { id: `task-${++state.seq.task}`, ...data };
        state.tasks.set(task.id, task);
        return task;
      },
      async findUnique({ where }) {
        const task = state.tasks.get(where.id);
        if (!task) return null;
        const plan = state.plans.get(task.planId);
        return { plan: { userId: plan?.userId } };
      },
      async findMany({ where }) {
        stats.taskReload += 1;
        if (hooks.failTaskReload) throw new Error('task re-read failed');
        const plan = state.plans.get(where?.planId);
        if (!plan) return [];
        if (where?.plan?.userId !== undefined && plan.userId !== where.plan.userId) return [];
        return planTasks(plan.id).map((t) => ({ ...t }));
      },
    },
  };

  const makeTx = () => ({
    ...delegates,
    async $queryRaw() { return [{ ok: 1 }]; },
  });
  const prisma = {
    ...delegates,
    async $transaction(callback) {
      const saved = snapshot();
      try {
        return await callback(makeTx());
      } catch (error) {
        restore(saved);
        throw error;
      }
    },
  };
  const seedPlan = (overrides = {}) => {
    const plan = { id: `plan-${++state.seq.plan}`, userId: USER, source: 'score-center', status: 'ACTIVE', generationKey: null, phase: 'score-center', modelVersion: 'score-center-v1', createdAt: new Date('2026-09-03T00:00:00.000Z'), ...overrides };
    state.plans.set(plan.id, plan);
    return plan;
  };
  const seedTask = (planId, overrides = {}) => {
    const task = { id: `task-${++state.seq.task}`, planId, knowledgeNodeId: 'node-1', scheduledDate: '2026-09-03', generatedRank: 1, ...overrides };
    state.tasks.set(task.id, task);
    return task;
  };
  const seedAction = (overrides = {}) => {
    const action = { id: `action-${++state.seq.action}`, userId: USER, studyTaskId: null, targetType: 'KNOWLEDGE_NODE', targetId: 'node-1', actionType: 'PRACTICE', creationKey: `seed-${state.seq.action}`, ...overrides };
    state.actions.set(action.id, action);
    return action;
  };
  return { state, stats, queries, prisma, seedPlan, seedTask, seedAction };
}

function rrService(store) {
  const adapter = new RecommendationActionAdapterService(store.prisma);
  const service = stubRecommendationResult(new RecommendationService(store.prisma, adapter, new StudyPlanRepository(store.prisma)));
  return { service, adapter };
}

/** Snapshot of every persisted fact the review asks to compare before/after. */
function rrFingerprint(store) {
  return structuredClone({
    plans: [...store.state.plans.values()].map((p) => ({ id: p.id, userId: p.userId, source: p.source, status: p.status, generationKey: p.generationKey ?? null })),
    tasks: [...store.state.tasks.values()].map((t) => ({ id: t.id, planId: t.planId, knowledgeNodeId: t.knowledgeNodeId, generatedRank: t.generatedRank, scheduledDate: t.scheduledDate })),
    actions: [...store.state.actions.values()].map((a) => ({ id: a.id, userId: a.userId, studyTaskId: a.studyTaskId, targetType: a.targetType, targetId: a.targetId, creationKey: a.creationKey })),
  });
}

function rrActiveLearningPlan(store, { date = '2026-09-03', taskNodes = ['node-1'], generationKey } = {}) {
  const key = generationKey ?? `LEARNING_LOOP:${USER}:${date}:v1`;
  const plan = store.seedPlan({ id: `rr-plan-${date}`, generationKey: key, status: 'ACTIVE' });
  const tasks = taskNodes.map((node, index) => store.seedTask(plan.id, { id: `rr-task-${date}-${index + 1}`, knowledgeNodeId: node, generatedRank: index + 1 }));
  return { plan, tasks, key };
}

// ---------------------------------------------------------------------------
// RR-01 .. RR-03 — replacement-version authorization and legal replay
// ---------------------------------------------------------------------------

test('RR-01: a v1 automatic operation refuses a same-user/same-day candidate whose version is ???', async () => {
  const writes = [];
  const candidate = activePlan({ id: 'rr-unknown-version', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:???` });
  const { tx } = createTx({
    studyPlan: {
      findMany: async () => [candidate],
      updateMany: async (args) => { writes.push(args); return { count: 1 }; },
      create: async () => { throw new Error('must not create'); },
    },
  });
  await assert.rejects(
    repo.archiveScoreCenterPlans(tx, USER, learningIntent()),
    (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE' && e.status === 409,
  );
  assert.equal(writes.length, 0);
});

test('RR-02: v999 is refused against v1, mixed valid/unknown rejects the whole archive, and unknown never authorizes unknown', async () => {
  const outcome = async (candidates, intent) => {
    const writes = [];
    const { tx } = createTx({
      studyPlan: {
        findMany: async () => candidates,
        updateMany: async (args) => { writes.push(args); return { count: candidates.length }; },
        create: async () => { throw new Error('must not create'); },
      },
    });
    try {
      await repo.archiveScoreCenterPlans(tx, USER, intent);
      return { ok: true, writes: writes.length };
    } catch (error) {
      return { ok: false, code: error.code, status: error.status, writes: writes.length };
    }
  };
  const valid = activePlan({ id: 'rr-valid-v1' });
  const v999 = activePlan({ id: 'rr-v999', generationKey: `LEARNING_LOOP:${USER}:2026-09-03:v999` });
  const unknown = `LEARNING_LOOP:${USER}:2026-09-03:???`;
  const unknownCandidate = activePlan({ id: 'rr-unknown', generationKey: unknown });

  const a = await outcome([v999], learningIntent());
  assert.deepEqual(a, { ok: false, code: 'PLAN_ARCHIVE_CANDIDATE_UNSAFE', status: 409, writes: 0 });
  const b = await outcome([valid, v999], learningIntent());
  assert.deepEqual(b, { ok: false, code: 'PLAN_ARCHIVE_CANDIDATE_UNSAFE', status: 409, writes: 0 });

  // unknown intent version against the same unknown candidate version
  const unknownIntent = buildPlanWriteIntent({
    userId: USER,
    source: 'score-center',
    generationKey: unknown,
    scheduledDate: '2026-09-03',
  });
  assert.equal(unknownIntent.operation, 'LEARNING_LOOP', 'still structurally parsed');
  const c = await outcome([unknownCandidate], unknownIntent);
  assert.deepEqual(c, { ok: false, code: 'PLAN_ARCHIVE_CANDIDATE_UNSAFE', status: 409, writes: 0 });
});

test('RR-03: legal v1 replay reuses the original id for Learning Loop and the existing Agent contract without duplicates', async () => {
  await withDatabaseUrl(async () => {
    // Learning Loop replay
    const store = createRrStore();
    const { service } = rrService(store);
    const first = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    const counts = { plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size, updates: store.stats.planUpdateMany };
    const replay = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(replay.id, first.id);
    assert.deepEqual({ plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size, updates: store.stats.planUpdateMany }, counts);
  });
  await withDatabaseUrl(async () => {
    // existing Agent contract (source study-agent + AGENT key)
    const store = createRrStore();
    const { service } = rrService(store);
    const first = await service.generateDailyPlanFromState(USER, agentInput('2026-09-03'));
    assert.equal(first.generationKey, `AGENT:${USER}:2026-09-03:v1`);
    const counts = { plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size };
    const replay = await service.generateDailyPlanFromState(USER, agentInput('2026-09-03'));
    assert.equal(replay.id, first.id);
    assert.deepEqual({ plans: store.state.plans.size, tasks: store.state.tasks.size, actions: store.state.actions.size }, counts);
  });
});

// ---------------------------------------------------------------------------
// RR-04 .. RR-10 — bidirectional Action set verification (CR-05-R1/R2)
// ---------------------------------------------------------------------------

function actionKeyFor(generationKey, action = 'PRACTICE', targetType = 'KNOWLEDGE_NODE', targetId = 'node-1') {
  return `ACTION:${generationKey}:${action}:${targetType}:${targetId}`;
}

test('RR-04: a current task bound to a next-day generation Action is rejected on the generationKey-hit branch with no rebuild', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore();
    const { plan, tasks } = rrActiveLearningPlan(store, { date: '2026-09-03' });
    const nextDayKey = `LEARNING_LOOP:${USER}:2026-09-04:v1`;
    store.seedAction({ id: 'rr-action-nextday', userId: USER, studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(nextDayKey) });
    const before = rrFingerprint(store);

    const { service } = rrService(store);
    await assert.rejects(
      service.generateDailyPlanFromState(USER, learningInput('2026-09-03')),
      (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409,
    );
    assert.deepEqual(rrFingerprint(store), before, 'plan, task and Action linkage must be unchanged; no rebuild');
    assert.equal(store.state.plans.get(plan.id).status, 'ACTIVE');
    assert.equal(store.state.tasks.size, 1);
    assert.equal(store.state.actions.size, 1);
    assert.equal(store.stats.planUpdateMany, 0, 'no archive write on the rejected branch');
  });
});

test('RR-05: two tasks each bound — one current batch, one foreign batch — reject even when counts match; same size with different set also rejects', async () => {
  await withDatabaseUrl(async () => {
    // (a) one of each batch: |B| = 2, |G| = 1
    const a = createRrStore();
    const aPlan = rrActiveLearningPlan(a, { date: '2026-09-03', taskNodes: ['node-1', 'node-2'] });
    const foreignKey = `LEARNING_LOOP:${USER}:2026-09-04:v1`;
    const currentKey = aPlan.key;
    a.seedAction({ id: 'rr-a1', studyTaskId: aPlan.tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(currentKey, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    a.seedAction({ id: 'rr-a2', studyTaskId: aPlan.tasks[1].id, targetId: 'node-2', creationKey: actionKeyFor(foreignKey, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
    let before = rrFingerprint(a);
    await assert.rejects(rrService(a).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')), (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409);
    assert.deepEqual(rrFingerprint(a), before);

    // (b) same size (2 vs 2) but different member sets: B={current-bound, foreign-bound}, G={current-bound, current-unbound}
    const b = createRrStore();
    const bPlan = rrActiveLearningPlan(b, { date: '2026-09-03', taskNodes: ['node-1', 'node-2'] });
    b.seedAction({ id: 'rr-b1', studyTaskId: bPlan.tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(bPlan.key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    b.seedAction({ id: 'rr-b2', studyTaskId: bPlan.tasks[1].id, targetId: 'node-2', creationKey: actionKeyFor(foreignKey, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
    b.seedAction({ id: 'rr-b3', studyTaskId: null, targetId: 'node-2', creationKey: actionKeyFor(bPlan.key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
    before = rrFingerprint(b);
    await assert.rejects(rrService(b).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')), (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409);
    assert.deepEqual(rrFingerprint(b), before);
  });
});

test('RR-06: a current-batch Action pointing at another plan\'s task is rejected; extra/mixed bindings keep the originals intact', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore();
    const { plan, tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
    const otherPlan = store.seedPlan({ id: 'rr-other-plan', generationKey: `LEARNING_LOOP:${USER}:2026-09-02:v1` });
    const otherTask = store.seedTask(otherPlan.id, { id: 'rr-other-task', knowledgeNodeId: 'node-1', generatedRank: 1 });
    // current batch Action is bound to the OTHER plan's task
    store.seedAction({ id: 'rr-c1', studyTaskId: otherTask.id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    const before = rrFingerprint(store);
    await assert.rejects(rrService(store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')), (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409);
    assert.deepEqual(rrFingerprint(store), before);
    assert.equal(store.state.actions.get('rr-c1').studyTaskId, otherTask.id);

    // mixed: correct binding + an extra current-batch Action bound to the other plan
    const mix = createRrStore();
    const mixPlan = rrActiveLearningPlan(mix, { date: '2026-09-03' });
    const mixOther = mix.seedPlan({ id: 'rr-mix-other' });
    const mixOtherTask = mix.seedTask(mixOther.id, { id: 'rr-mix-other-task', knowledgeNodeId: 'node-2', generatedRank: 1 });
    mix.seedAction({ id: 'rr-m1', studyTaskId: mixPlan.tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(mixPlan.key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    mix.seedAction({ id: 'rr-m2', studyTaskId: mixOtherTask.id, targetId: 'node-2', creationKey: actionKeyFor(mixPlan.key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
    const mixBefore = rrFingerprint(mix);
    await assert.rejects(rrService(mix).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')), (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409);
    assert.deepEqual(rrFingerprint(mix), mixBefore);
    assert.equal(mix.state.actions.get('rr-m1').studyTaskId, mixPlan.tasks[0].id);
    assert.equal(mix.state.actions.get('rr-m2').studyTaskId, mixOtherTask.id);
  });
});

test('RR-07: a fully complete bidirectional batch replays unchanged, and task order does not change the result', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore();
    const { plan, tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03', taskNodes: ['node-1', 'node-2'] });
    store.seedAction({ id: 'rr-g1', studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    store.seedAction({ id: 'rr-g2', studyTaskId: tasks[1].id, targetId: 'node-2', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
    const before = rrFingerprint(store);
    const { service, adapter } = rrService(store);
    const replay = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(replay.id, plan.id);
    assert.deepEqual(rrFingerprint(store), before);
    assert.equal(replay.tasks.length, 2);

    // order control: same verification with the task array reversed
    const tx = { ...store.prisma, $transaction: undefined };
    const reversed = { ...plan, tasks: [...store.state.tasks.values()].filter((t) => t.planId === plan.id).reverse() };
    const txView = { $queryRaw: async () => [{ ok: 1 }], $transaction: undefined };
    await assert.doesNotReject(
      adapter.verifyGenerationPlanBinding(reversed, USER, key, { ...txView, ...store.prisma, $transaction: undefined }),
    );
  });
});

test('RR-08: an empty-task plan with a current-batch Action is rejected — whether bound to another plan or left unbound', async () => {
  await withDatabaseUrl(async () => {
    for (const variant of ['bound-other-plan', 'unbound']) {
      const store = createRrStore();
      const { plan, key } = rrActiveLearningPlan(store, { date: '2026-09-03', taskNodes: [] });
      let boundTaskId = null;
      if (variant === 'bound-other-plan') {
        const otherPlan = store.seedPlan({ id: 'rr-other-empty-neighbor' });
        const otherTask = store.seedTask(otherPlan.id, { id: 'rr-other-empty-task', knowledgeNodeId: 'node-1', generatedRank: 1 });
        boundTaskId = otherTask.id;
      }
      store.seedAction({ id: 'rr-empty-batch-action', studyTaskId: boundTaskId, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
      const before = rrFingerprint(store);
      const queryStart = store.queries.length;
      await assert.rejects(
        rrService(store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')),
        (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409,
        variant,
      );
      assert.deepEqual(rrFingerprint(store), before, variant);
      const batchQueries = store.queries.slice(queryStart).filter((where) => typeof where.creationKey?.startsWith === 'string');
      assert.ok(batchQueries.length >= 1, 'the generation batch must actually be queried even for an empty task plan');
      assert.equal(batchQueries[0].creationKey.startsWith, `ACTION:${key}:`);
      assert.equal(store.stats.planUpdateMany, 0);
    }
  });
});

test('RR-09: a confirmed legal empty plan with no batch Action is reused with proof that the batch was queried and nothing back-filled', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore();
    const { plan, key } = rrActiveLearningPlan(store, { date: '2026-09-03', taskNodes: [] });
    const before = rrFingerprint(store);
    const queryStart = store.queries.length;
    const replay = await rrService(store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(replay.id, plan.id);
    assert.deepEqual(rrFingerprint(store), before);
    const batchQueries = store.queries.slice(queryStart).filter((where) => typeof where.creationKey?.startsWith === 'string');
    assert.ok(batchQueries.length >= 1);
    assert.equal(batchQueries[0].creationKey.startsWith, `ACTION:${key}:`);
    assert.equal(store.state.actions.size, 0, 'no Action may be back-filled');
    assert.equal(store.stats.planUpdateMany, 0);
  });
});

test('RR-10: missing/corrupt tasks are re-read in the same context — success and unconfirmable both covered', async () => {
  await withDatabaseUrl(async () => {
    // (a) tasks omitted from the hit plan but re-readable → verified, reused, nothing added
    const ok = createRrStore();
    const okPlan = rrActiveLearningPlan(ok, { date: '2026-09-03' });
    ok.seedAction({ id: 'rr-r1', studyTaskId: okPlan.tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(okPlan.key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    const okHooks = { omitTasksFor: okPlan.plan.id };
    const okStore = attachRrHooks(ok, okHooks);
    const okBefore = rrFingerprint(okStore);
    const okReplay = await rrService(okStore).service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(okReplay.id, okPlan.plan.id);
    assert.equal(okStore.stats.taskReload >= 1, true, 'the stored tasks were re-read by plan id + user');
    assert.deepEqual(rrFingerprint(okStore), okBefore);

    // (b) tasks corrupt + re-read fails → reject, nothing changes
    const bad = createRrStore();
    const badPlan = rrActiveLearningPlan(bad, { date: '2026-09-03' });
    bad.seedAction({ id: 'rr-r2', studyTaskId: badPlan.tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(badPlan.key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    const badStore = attachRrHooks(bad, { corruptTasksFor: badPlan.plan.id, failTaskReload: true });
    const badBefore = rrFingerprint(badStore);
    await assert.rejects(
      rrService(badStore).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')),
      (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409,
    );
    assert.deepEqual(rrFingerprint(badStore), badBefore);
  });
});

/**
 * RR-10 hook helper: builds an RR store whose plan `tasks` shape is altered on
 * read (the same underlying state/delegates are kept).
 */
function attachRrHooks(store, hooks) {
  // Re-create the store view with hooks by wrapping the studyPlan.findUnique
  // delegate and the studyTask.findMany delegate the service actually uses.
  const wrapped = { ...store };
  const delegates = store.prisma;
  const wrapTx = (tx) => ({
    ...tx,
    studyPlan: {
      ...tx.studyPlan,
      async findUnique(args) {
        const view = await tx.studyPlan.findUnique(args);
        if (!view) return view;
        if (hooks.omitTasksFor === view.id) { const copy = { ...view }; delete copy.tasks; return copy; }
        if (hooks.corruptTasksFor === view.id) { return { ...view, tasks: 'not-an-array' }; }
        return view;
      },
    },
    studyTask: {
      ...tx.studyTask,
      async findMany(args) {
        store.stats.taskReload += 1;
        if (hooks.failTaskReload) throw new Error('task re-read failed');
        return tx.studyTask.findMany(args);
      },
    },
  });
  const prisma = {
    ...delegates,
    async $transaction(callback) {
      const saved = {
        plans: [...store.state.plans.entries()].map(([k, v]) => [k, { ...v }]),
        tasks: [...store.state.tasks.entries()].map(([k, v]) => [k, { ...v }]),
        actions: [...store.state.actions.entries()].map(([k, v]) => [k, { ...v }]),
      };
      try {
        return await callback(wrapTx(makeRrTxView(store)));
      } catch (error) {
        store.state.plans = new Map(saved.plans);
        store.state.tasks = new Map(saved.tasks);
        store.state.actions = new Map(saved.actions);
        throw error;
      }
    },
  };
  wrapped.prisma = prisma;
  return wrapped;
}

/** The RR store exposes its transaction view through a helper below. */
function makeRrTxView(store) {
  const prisma = store.prisma;
  return {
    recommendationAction: prisma.recommendationAction,
    studyPlan: prisma.studyPlan,
    studyTask: prisma.studyTask,
    async $queryRaw() { return [{ ok: 1 }]; },
  };
}

// ---------------------------------------------------------------------------
// RR-11 .. RR-16 — lock cancellation classification, manual/tomorrow,
// order control, and the real Transfer Probe key
// ---------------------------------------------------------------------------

test('RR-11: a 57014 caused by an explicit user cancel is NOT lock contention and writes nothing', async () => {
  const direct = Object.assign(new Error('canceling statement due to user request'), { code: '57014' });
  const wrapped = Object.assign(new Error('raw query failed'), { code: 'P2010', meta: { code: '57014', message: 'canceling statement due to user request' } });
  const caused = Object.assign(new Error('query failed'), { cause: direct });
  assert.equal(isLockContentionError(direct), false);
  assert.equal(isLockContentionError(wrapped), false);
  assert.equal(isLockContentionError(caused), false);
  for (const error of [direct, wrapped]) {
    const { tx } = createTx({ $queryRaw: async () => { throw error; } });
    await assert.rejects(acquirePlanWriteLock(tx, USER), (thrown) => thrown === error && !isPlanWriteGuardError(thrown));
  }
  const { service, record } = createServiceHarness({ txOverrides: { $queryRaw: async () => { throw direct; } } });
  await assert.rejects(service.generateDailyPlanFromState(USER, learningInput()), (thrown) => thrown === direct);
  assert.equal(record.archive.length, 0);
  assert.equal(record.create.length, 0);
});

test('RR-12: explicit lock-wait timeout keeps domain 503 with no stale and no write; statement-timeout wording remains covered', async () => {
  const lockBusy = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
  const wrapped = Object.assign(new Error('raw query failed'), { code: 'P2010', meta: { code: '55P03' } });
  const statementTimeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  assert.equal(isLockContentionError(statementTimeout), true, 'GU-08 input keeps its expectation');
  for (const error of [lockBusy, wrapped]) {
    const { service, record } = createServiceHarness({ txOverrides: { $queryRaw: async () => { throw error; } } });
    await assert.rejects(
      service.generateDailyPlanFromState(USER, learningInput()),
      (e) => e.code === 'PLAN_LOCK_CONTENTION' && e.status === 503,
    );
    assert.equal(record.archive.length, 0);
    assert.equal(record.create.length, 0);
  }
  const { controller, res, calls } = controllerHarness(
    () => { throw new PlanWriteGuardError('PLAN_LOCK_CONTENTION', 'busy', 503); },
    { id: 'stale' },
  );
  await assert.rejects(callGenerate(controller, res), (e) => e instanceof ServiceUnavailableException);
  assert.equal(calls.fallback, 0);
});

test('RR-13: today\'s key-less manual operation against tomorrow\'s automatic plan rejects 409 with the plan ACTIVE and zero archive writes', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore();
    const tomorrow = rrActiveLearningPlan(store, { date: '2026-09-04' });
    const before = rrFingerprint(store);
    const { service } = rrService(store);
    await assert.rejects(
      service.generateDailyPlanFromState(USER, { availableMinutes: 60, scheduledDate: '2026-09-03' }),
      (e) => e.code === 'PLAN_ARCHIVE_CANDIDATE_UNSAFE' && e.status === 409,
    );
    assert.deepEqual(rrFingerprint(store), before);
    assert.equal(store.state.plans.get(tomorrow.plan.id).status, 'ACTIVE');
    assert.equal(store.stats.planUpdateMany, 0);
    assert.equal(store.state.actions.size, 0, 'the created Action rolls back with the failed transaction');
  });
});

test('RR-14: reversing the same task set leaves archive permission and writes identical; a future identity is still refused', async () => {
  const run = async (candidate) => {
    const writes = [];
    const { tx } = createTx({
      studyPlan: {
        findMany: async () => [candidate],
        updateMany: async (args) => { writes.push(args); return { count: 1 }; },
        create: async () => { throw new Error('must not create'); },
      },
    });
    try {
      await repo.archiveScoreCenterPlans(tx, USER, learningIntent());
      return { ok: true, writes };
    } catch (error) {
      return { ok: false, code: error.code, writes };
    }
  };
  const tasksForward = [
    { id: 'rr-ord-t1', knowledgeNodeId: 'node-1', scheduledDate: '2026-09-03', generatedRank: 1 },
    { id: 'rr-ord-t2', knowledgeNodeId: 'node-2', scheduledDate: '2026-09-03', generatedRank: 2 },
  ];
  const tasksReverse = [...tasksForward].reverse();
  const base = activePlan({ id: 'rr-order' });
  const a = await run({ ...base, tasks: tasksForward });
  const b = await run({ ...base, tasks: tasksReverse });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(a.writes, b.writes);
  assert.equal(a.writes.length, 1);

  const future = await run({
    ...activePlan({ id: 'rr-order', generationKey: `LEARNING_LOOP:${USER}:2026-09-04:v1` }),
    tasks: tasksReverse,
  });
  assert.equal(future.ok, false);
  assert.equal(future.code, 'PLAN_ARCHIVE_CANDIDATE_UNSAFE');
  assert.equal(future.writes.length, 0);
});

const rrShared = require('../packages/shared/dist/index.js');

test('RR-15: the real Transfer Probe generation identity drives the actual Adapter creationKey, actionType and boolean bind contract', async () => {
  await withDatabaseUrl(async () => {
    const probeKey = rrShared.deriveProbeCreationKey(USER, 'node-1', '2026-09-03');
    assert.equal(probeKey, `TRANSFER_PROBE:${USER}:node-1:2026-09-03`);
    assert.equal(parseGenerationIdentity(probeKey), null, 'a probe key is never a plan replacement identity');
    const created = [];
    const delegate = {
      async upsert(args) { created.push(args); return { id: 'rr-probe-action', ...args.create }; },
      async findUnique() { return null; },
    };
    const adapter = new RecommendationActionAdapterService({ recommendationAction: delegate });
    const action = await adapter.createOrGetAction({
      userId: USER,
      scheduledDate: '2026-09-03',
      generationKey: probeKey,
      actionType: 'TRANSFER_PROBE',
      targetType: 'KNOWLEDGE_NODE',
      targetId: 'node-1',
      reason: '迁移复测',
      evidenceRefs: [{ kind: 'transfer-probe' }],
    });
    assert.equal(action.actionType, 'TRANSFER_PROBE');
    assert.equal(
      created[0].create.creationKey,
      `ACTION:TRANSFER_PROBE:${USER}:node-1:2026-09-03:TRANSFER_PROBE:KNOWLEDGE_NODE:node-1`,
    );
    const bindDelegate = {
      async updateMany() { return { count: 0 }; },
      async findUnique() { return { studyTaskId: 'rr-task-old' }; },
    };
    const bind = new RecommendationActionAdapterService({ recommendationAction: bindDelegate });
    assert.equal(await bind.bindStudyTask('rr-probe-action', 'rr-task-new'), false);
  });
});

test('RR-16: non-transactional P2002 with the real probe key reads back by exact user+creationKey and reuses only a matching winner', async () => {
  await withDatabaseUrl(async () => {
    const probeKey = rrShared.deriveProbeCreationKey(USER, 'node-1', '2026-09-03');
    const expectedKey = `ACTION:${probeKey}:TRANSFER_PROBE:KNOWLEDGE_NODE:node-1`;
    const input = {
      userId: USER,
      scheduledDate: '2026-09-03',
      generationKey: probeKey,
      actionType: 'TRANSFER_PROBE',
      targetType: 'KNOWLEDGE_NODE',
      targetId: 'node-1',
      reason: '迁移复测',
      evidenceRefs: [],
    };
    const p2002 = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    let seenWhere = null;
    const winner = { id: 'rr-probe-winner', userId: USER, creationKey: expectedKey, actionType: 'TRANSFER_PROBE' };
    const adapter = new RecommendationActionAdapterService({
      recommendationAction: { async upsert() { throw p2002; }, async findUnique({ where }) { seenWhere = where; return winner; } },
    });
    const got = await adapter.createOrGetAction(input);
    assert.equal(got.id, winner.id);
    assert.deepEqual(seenWhere, { userId_creationKey: { userId: USER, creationKey: expectedKey } });
    for (const row of [null, { ...winner, userId: 'u-2' }, { ...winner, creationKey: `${expectedKey}-x` }]) {
      const a = new RecommendationActionAdapterService({
        recommendationAction: { async upsert() { throw p2002; }, async findUnique() { return row; } },
      });
      await assert.rejects(a.createOrGetAction(input), (e) => e.code === 'PLAN_ACTION_CREATE_CONFLICT' && e.status === 409);
    }
    const other = Object.assign(new Error('connection reset'), { code: 'P1017' });
    const a3 = new RecommendationActionAdapterService({
      recommendationAction: { async upsert() { throw other; }, async findUnique() { throw new Error('must not read'); } },
    });
    await assert.rejects(a3.createOrGetAction(input), (e) => e === other);
  });
});

// ===========================================================================
// A0.1-R2.1: RF-01 to RF-06 (appended at the very end; the original 96,836
// bytes are untouched). The defect under test: verification re-reads the tasks
// but the caller still receives the original plan whose `tasks` is undefined.
// ===========================================================================

function rfPlanWithTasks(store, { planId, tasks, key }) {
  return tasks;
}

test('RF-01: generationKey direct hit without loaded tasks re-reads them once and returns them on the plan', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore({ omitTasksFor: 'rr-plan-2026-09-03' });
    const { plan, tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
    store.seedAction({ id: 'rf-01-a1', studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    const before = rrFingerprint(store);
    const { service } = rrService(store);
    const result = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(result.id, plan.id);
    assert.equal(Array.isArray(result.tasks), true, 'returned plan must carry the verified task array');
    assert.equal(result.tasks.length, 1);
    assert.equal(result.tasks[0].id, tasks[0].id);
    assert.equal(result.tasks[0].planId, plan.id);
    assert.equal(result.tasks[0].knowledgeNodeId, 'node-1');
    assert.equal(store.stats.taskReload, 1, 'exactly one re-read by planId + userId');
    assert.equal(store.stats.planUpdateMany, 0);
    assert.deepEqual(rrFingerprint(store), before, 'no create, no archive, no rebind');
    assert.equal(result.tasks.reduce((n) => n + 1, 0), 1, 'length/reduce consumers are safe');
  });
});

test('RF-02: a corrupt tasks value is replaced by the re-read real tasks and plan/task metadata is preserved', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore({ corruptTasksFor: 'rf02-plan' });
    const key = `LEARNING_LOOP:${USER}:2026-09-03:v1`;
    const plan = store.seedPlan({ id: 'rf02-plan', generationKey: key, targetScore: 118, remainingDays: 96, dailyHours: 4, availableMinutes: 60, modelVersion: 'score-center-v1' });
    const t1 = store.seedTask(plan.id, { id: 'rf02-t1', knowledgeNodeId: 'node-1', generatedRank: 2, title: '树', subject: 'DS', mode: '练习', minutes: 30, questionCount: 8, scheduledDate: '2026-09-03' });
    const t2 = store.seedTask(plan.id, { id: 'rf02-t2', knowledgeNodeId: 'node-2', generatedRank: 1, title: '图', subject: 'DS', mode: '复习', minutes: 20, questionCount: 5, scheduledDate: '2026-09-03' });
    store.seedAction({ id: 'rf02-a1', studyTaskId: t1.id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
    store.seedAction({ id: 'rf02-a2', studyTaskId: t2.id, targetId: 'node-2', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
    const before = rrFingerprint(store);
    const { service } = rrService(store);
    const result = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(Array.isArray(result.tasks), true, 'the corrupt string value must not leak to the caller');
    assert.equal(result.tasks.length, 2);
    assert.deepEqual(result.tasks.map((t) => t.id), ['rf02-t2', 'rf02-t1'], 'generatedRank order');
    assert.equal(result.tasks[0].planId, plan.id);
    assert.equal(result.tasks[0].knowledgeNodeId, 'node-2');
    assert.equal(result.tasks[0].title, '图');
    assert.equal(result.tasks[0].minutes, 20);
    assert.equal(result.targetScore, 118);
    assert.equal(result.availableMinutes, 60);
    assert.equal(result.dailyHours, 4);
    assert.equal(store.stats.taskReload, 1);
    assert.deepEqual(rrFingerprint(store), before);
  });
});

test('RF-03: bound-plan reuse with unloaded tasks (keyless manual path) re-reads and returns them without rebinding', async () => {
  await withDatabaseUrl(async () => {
    const store = createRrStore();
    const plan = store.seedPlan({ id: 'rf03-plan', generationKey: null });
    const task = store.seedTask(plan.id, { id: 'rf03-t1', knowledgeNodeId: 'node-1', generatedRank: 1 });
    store.seedAction({ id: 'rf03-a1', studyTaskId: task.id, targetId: 'node-1', creationKey: `${USER}:2026-09-03:PRACTICE:KNOWLEDGE_NODE:node-1` });
    const before = rrFingerprint(store);

    // The bound-plan read returns the nested plan without its tasks.
    const base = store.prisma;
    const strip = (rows) => rows.map((row) => {
      if (row?.studyTask?.plan?.id !== plan.id) return row;
      const strippedPlan = { ...row.studyTask.plan };
      delete strippedPlan.tasks;
      return { ...row, studyTask: { ...row.studyTask, plan: strippedPlan } };
    });
    const wrappedAction = { ...base.recommendationAction, findMany: async (args) => strip(await base.recommendationAction.findMany(args)) };
    const tx = { recommendationAction: wrappedAction, studyPlan: base.studyPlan, studyTask: base.studyTask, async $queryRaw() { return [{ ok: 1 }]; } };
    const prisma = { ...base, recommendationAction: wrappedAction, $transaction: async (cb) => cb(tx) };
    const adapter = new RecommendationActionAdapterService(prisma);
    const service = stubRecommendationResult(new RecommendationService(prisma, adapter, new StudyPlanRepository(prisma)));

    const result = await service.generateDailyPlanFromState(USER, { availableMinutes: 60, scheduledDate: '2026-09-03' });
    assert.equal(result.id, plan.id);
    assert.equal(Array.isArray(result.tasks), true);
    assert.equal(result.tasks.length, 1);
    assert.equal(result.tasks[0].id, 'rf03-t1');
    assert.equal(result.tasks[0].planId, plan.id);
    assert.equal(store.stats.taskReload >= 1, true);
    assert.deepEqual(rrFingerprint(store), before, 'no rebind, no create, no archive');
    assert.equal(store.stats.planUpdateMany, 0);
  });
});

test('RF-04: P2002 winner recovery (Action + StudyPlan) returns the winner with complete tasks and never reuses the failed tx', async () => {
  await withDatabaseUrl(async () => {
    const p2002 = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

    // (A) Action creation conflict: the failed transaction is dead; recovery
    // runs on the root client, where the winning plan's tasks are not loaded.
    {
      const store = createRrStore();
      const { plan, tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
      store.seedAction({ id: 'rf04-a1', studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
      const before = rrFingerprint(store);
      const base = store.prisma;
      let txAborted = false;
      const txTools = makeRrTxView(store);
      const guard = (delegate) => Object.fromEntries(Object.entries(delegate).map(([name, fn]) => [name, (...args) => {
        if (txAborted) throw new Error('RF_TX_USED_AFTER_FAILURE');
        return fn(...args);
      }]));
      const tx = {
        recommendationAction: guard({
          ...txTools.recommendationAction,
          async upsert() { txAborted = true; throw p2002; },
        }),
        studyPlan: { ...txTools.studyPlan, async findUnique() { return null; } },
        studyTask: guard(txTools.studyTask),
        async $queryRaw() { return [{ ok: 1 }]; },
      };
      // Root recovery view: bound plan comes back without tasks (refetch branch).
      const strip = (rows) => rows.map((row) => {
        if (row?.studyTask?.plan?.id !== plan.id) return row;
        const strippedPlan = { ...row.studyTask.plan };
        delete strippedPlan.tasks;
        return { ...row, studyTask: { ...row.studyTask, plan: strippedPlan } };
      });
      const rootAction = { ...base.recommendationAction, findMany: async (args) => strip(await base.recommendationAction.findMany(args)) };
      const prisma = { ...base, recommendationAction: rootAction, $transaction: async (cb) => cb(tx) };
      const adapter = new RecommendationActionAdapterService(prisma);
      const service = stubRecommendationResult(new RecommendationService(prisma, adapter, new StudyPlanRepository(prisma)));

      const result = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
      assert.equal(txAborted, true, 'the Action create conflict really happened inside the transaction');
      assert.equal(result.id, plan.id);
      assert.equal(Array.isArray(result.tasks), true);
      assert.equal(result.tasks.length, 1);
      assert.equal(result.tasks[0].id, tasks[0].id);
      assert.equal(result.tasks[0].planId, plan.id);
      assert.deepEqual(rrFingerprint(store), before, 'no duplicate plan/task/Action');
      assert.equal(store.state.actions.size, 1);
    }

    // (B) StudyPlan unique conflict: winner appears on the fresh read; its
    // tasks come back through the missing-task re-read.
    {
      const store = createRrStore({ omitTasksFor: 'rr-plan-2026-09-03' });
      const { plan, tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
      store.seedAction({ id: 'rf04-b1', studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
      const before = rrFingerprint(store);
      const base = store.prisma;
      let createAttempts = 0;
      const tx = {
        recommendationAction: {
          async upsert(args) { return { id: 'rf04-tx-action', ...args.create }; },
          async findMany() { return []; },
        },
        studyPlan: {
          ...base.studyPlan,
          async findUnique() { return null; },
          async findMany() { return []; },
          async updateMany() { return { count: 0 }; },
          async create() { createAttempts += 1; throw p2002; },
        },
        studyTask: base.studyTask,
        async $queryRaw() { return [{ ok: 1 }]; },
      };
      const prisma = { ...base, $transaction: async (cb) => cb(tx) };
      const adapter = new RecommendationActionAdapterService(prisma);
      const service = stubRecommendationResult(new RecommendationService(prisma, adapter, new StudyPlanRepository(prisma)));

      const result = await service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
      assert.equal(createAttempts, 1, 'the unique conflict came from the generation plan create');
      assert.equal(result.id, plan.id);
      assert.equal(Array.isArray(result.tasks), true);
      assert.equal(result.tasks.length, 1);
      assert.equal(result.tasks[0].id, tasks[0].id);
      assert.equal(result.tasks[0].planId, plan.id);
      assert.deepEqual(rrFingerprint(store), before, 'winner identity unchanged, no duplicate rows');
      assert.equal(store.state.plans.size, 1);
    }
  });
});

test('RF-05: re-read failure, unconfirmable data or a wrong association rejects (no raw plan / empty array / stale)', async () => {
  await withDatabaseUrl(async () => {
    // (a) re-read throws
    {
      const store = createRrStore({ omitTasksFor: 'rr-plan-2026-09-03', failTaskReload: true });
      const { plan, tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
      store.seedAction({ id: 'rf05-a1', studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
      const before = rrFingerprint(store);
      await assert.rejects(
        rrService(store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')),
        (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409,
      );
      assert.deepEqual(rrFingerprint(store), before);
    }
    // (b) re-read returns a non-array (unconfirmable)
    {
      const store = createRrStore({ omitTasksFor: 'rr-plan-2026-09-03' });
      const { tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
      store.seedAction({ id: 'rf05-b1', studyTaskId: tasks[0].id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
      const before = rrFingerprint(store);
      const base = store.prisma;
      const badTaskDelegate = { ...base.studyTask, async findMany() { return null; } };
      const tx = { ...makeRrTxView(store), studyTask: badTaskDelegate };
      const prisma = { ...base, studyTask: badTaskDelegate, $transaction: async (cb) => cb(tx) };
      const adapter = new RecommendationActionAdapterService(prisma);
      const service = stubRecommendationResult(new RecommendationService(prisma, adapter, new StudyPlanRepository(prisma)));
      await assert.rejects(
        service.generateDailyPlanFromState(USER, learningInput('2026-09-03')),
        (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409,
      );
      assert.deepEqual(rrFingerprint(store), before);
    }
    // (c) re-read exposes a wrong association (bound Action targets another node)
    {
      const store = createRrStore({ omitTasksFor: 'rr-plan-2026-09-03' });
      const { tasks, key } = rrActiveLearningPlan(store, { date: '2026-09-03' });
      store.seedAction({ id: 'rf05-c1', studyTaskId: tasks[0].id, targetId: 'node-999', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-999') });
      const before = rrFingerprint(store);
      await assert.rejects(
        rrService(store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03')),
        (e) => e.code === 'PLAN_ACTION_ASSOCIATION_CONFLICT' && e.status === 409,
      );
      assert.deepEqual(rrFingerprint(store), before);
      assert.equal(store.stats.planUpdateMany, 0);
    }
  });
});

test('RF-06: direct-loaded and re-read generation-hit views deliver the same key fields, task set, rank order and metadata', async () => {
  await withDatabaseUrl(async () => {
    const build = (omit) => {
      const store = createRrStore(omit ? { omitTasksFor: 'rr-plan-2026-09-03' } : {});
      const { plan, tasks } = rrActiveLearningPlan(store, { date: '2026-09-03', taskNodes: ['node-1', 'node-2'] });
      const key = plan.generationKey;
      // insertion order is t1 then t2, generatedRank order is t2 (1) then t1 (2)
      const first = store.state.tasks.get(tasks[0].id);
      const second = store.state.tasks.get(tasks[1].id);
      first.generatedRank = 2; first.title = '树'; first.minutes = 30; first.questionCount = 8; first.status = 'pending';
      second.generatedRank = 1; second.title = '图'; second.minutes = 20; second.questionCount = 5; second.status = 'pending';
      store.seedAction({ id: 'rf06-a1', studyTaskId: first.id, targetId: 'node-1', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-1') });
      store.seedAction({ id: 'rf06-a2', studyTaskId: second.id, targetId: 'node-2', creationKey: actionKeyFor(key, 'PRACTICE', 'KNOWLEDGE_NODE', 'node-2') });
      return { store, plan };
    };
    const direct = build(false);
    const reread = build(true);
    const r1 = await rrService(direct.store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    const r2 = await rrService(reread.store).service.generateDailyPlanFromState(USER, learningInput('2026-09-03'));
    assert.equal(direct.store.stats.taskReload, 0, 'a loaded task array is never re-read');
    assert.equal(reread.store.stats.taskReload, 1, 'the missing array is re-read exactly once');
    const pick = (r) => ({
      id: r.id,
      userId: r.userId,
      source: r.source,
      status: r.status,
      generationKey: r.generationKey,
      tasks: r.tasks.map((t) => ({
        id: t.id,
        planId: t.planId,
        knowledgeNodeId: t.knowledgeNodeId,
        generatedRank: t.generatedRank,
        title: t.title,
        minutes: t.minutes,
        questionCount: t.questionCount,
        status: t.status,
      })),
    });
    assert.deepEqual(pick(r2), pick(r1));
    assert.deepEqual(r1.tasks.map((t) => t.id), ['rr-task-2026-09-03-2', 'rr-task-2026-09-03-1'], 'generatedRank order, not insertion order');
    assert.deepEqual(r2.tasks.map((t) => t.id), ['rr-task-2026-09-03-2', 'rr-task-2026-09-03-1']);
    assert.equal(Array.isArray(r2.tasks), true);
  });
});

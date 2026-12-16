/**
 * FOLLOW-UP-04 - score-center manual generation request identity and idempotency.
 *
 * These tests drive the real call chain:
 *   ScoreCenterController.generate
 *     -> ScoreCenterService.generateDailyPlan
 *       -> RecommendationService.generateDailyPlanFromState
 *         -> plan-write-guard + StudyPlanRepository + RecommendationActionAdapterService
 *
 * Only the recommendation engine (`runRecommendationForUser`) and the Prisma
 * boundary are replaced: the engine is not what this contract is about, and the
 * in-memory store below records real transaction rollback / serialization
 * semantics so identity, archive and Action-binding control flow is exercised.
 * Real PostgreSQL + HTTP evidence lives in the integration gate report.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register');

process.env.DATABASE_URL = 'postgresql://followup04-unit-harness';

const { ScoreCenterController } = require('../apps/api/src/score-center/routes.ts');
const { ScoreCenterService } = require('../apps/api/src/score-center/service.ts');
const { RecommendationService } = require('../apps/api/src/study/recommendation.service.ts');
const { RecommendationActionAdapterService } = require('../apps/api/src/study/recommendation-action-adapter.service.ts');
const { StudyPlanRepository } = require('../apps/api/src/study/study-plan.repository.ts');
const { todayKey } = require('../apps/api/src/study/study-date.ts');

const USER_A = 'user-a';
const USER_B = 'user-b';
const TODAY = todayKey();
const REQ_A = '11111111-1111-4111-8111-111111111111';
const REQ_B = '22222222-2222-4222-8222-222222222222';
const REQ_C = '33333333-3333-4333-8333-333333333333';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const manualKey = (userId, requestKey, date = TODAY) => `MANUAL:${userId}:${date}:${requestKey}`;

function draft(knowledgeNodeId, action = 'PRACTICE', score = 80) {
  return {
    kind: 'TASK_DRAFT',
    knowledgeNodeId,
    action,
    score,
    estimatedMinutes: 20,
    reasonCodes: ['LOW_MASTERY'],
  };
}

const DEFAULT_DRAFTS = [draft('node-1', 'PRACTICE', 80), draft('node-2', 'REVIEW', 70)];

/**
 * In-memory Prisma-shaped store with real transaction rollback, a per-store
 * transaction mutex that mirrors the advisory-lock serialization, and hooks for
 * deterministic concurrency / insert-failure scenarios.
 */
function createMemoryStore() {
  const baseCreatedAt = Date.UTC(2026, 11, 15, 2, 0, 0);
  const state = {
    plans: new Map(),
    tasks: new Map(),
    actions: new Map(),
    seq: { plan: 0, task: 0, action: 0 },
  };
  const log = {
    transactions: 0,
    locks: 0,
    planCreateAttempts: 0,
    planCreates: 0,
    archiveUpdates: 0,
    actionUpserts: 0,
  };
  const store = {
    state,
    log,
    holdBeforePlanCreate: null,
    failNextPlanCreate: false,
  };

  const snapshot = () => structuredClone(state);
  const restore = (saved) => {
    state.plans = saved.plans;
    state.tasks = saved.tasks;
    state.actions = saved.actions;
    state.seq = saved.seq;
  };

  const actionForTask = (taskId) => [...state.actions.values()].find((action) => action.studyTaskId === taskId);
  const planView = (plan, taskFilter = null) => ({
    ...plan,
    tasks: [...state.tasks.values()]
      .filter((task) => task.planId === plan.id && (!taskFilter || taskFilter(task)))
      .sort((a, b) => (a.generatedRank ?? 0) - (b.generatedRank ?? 0))
      .map((task) => ({
        ...task,
        action: actionForTask(task.id) ? { id: actionForTask(task.id).id } : null,
      })),
  });
  const actionView = (row) => {
    const task = row.studyTaskId ? state.tasks.get(row.studyTaskId) : null;
    if (!task) return { ...row, studyTask: null };
    const plan = state.plans.get(task.planId);
    return { ...row, studyTask: { planId: task.planId, plan: plan ? planView(plan) : null } };
  };

  const delegates = {
    recommendationAction: {
      async upsert({ where, create }) {
        log.actionUpserts += 1;
        const key = where.userId_creationKey;
        const existing = [...state.actions.values()].find(
          (action) => action.userId === key.userId && action.creationKey === key.creationKey,
        );
        if (existing) return { ...existing };
        const row = { id: `action-${++state.seq.action}`, studyTaskId: null, ...create };
        state.actions.set(row.id, row);
        return { ...row };
      },
      async findUnique({ where }) {
        let row = null;
        if (where.id) row = state.actions.get(where.id) ?? null;
        else if (where.userId_creationKey) {
          row = [...state.actions.values()].find(
            (action) => action.userId === where.userId_creationKey.userId
              && action.creationKey === where.userId_creationKey.creationKey,
          ) ?? null;
        }
        return row ? { ...row } : null;
      },
      async findMany({ where }) {
        return [...state.actions.values()]
          .filter((action) => {
            if (where.id?.in && !where.id.in.includes(action.id)) return false;
            if (where.userId !== undefined && action.userId !== where.userId) return false;
            if (where.studyTaskId?.in && !where.studyTaskId.in.includes(action.studyTaskId)) return false;
            if (where.creationKey?.in && !where.creationKey.in.includes(action.creationKey)) return false;
            if (typeof where.creationKey?.startsWith === 'string'
              && !action.creationKey.startsWith(where.creationKey.startsWith)) return false;
            return true;
          })
          .map(actionView);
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
          .filter((plan) => (where.userId === undefined || plan.userId === where.userId)
            && (where.source === undefined || plan.source === where.source)
            && (where.status === undefined || plan.status === where.status)
            && (!where.id?.in || where.id.in.includes(plan.id)))
          .map((plan) => ({
            id: plan.id,
            userId: plan.userId,
            source: plan.source,
            status: plan.status,
            generationKey: plan.generationKey ?? null,
          }));
      },
      async findUnique({ where }) {
        if (where.userId_generationKey) {
          const { userId, generationKey } = where.userId_generationKey;
          const plan = [...state.plans.values()].find(
            (candidate) => candidate.userId === userId && candidate.generationKey === generationKey,
          );
          return plan ? planView(plan) : null;
        }
        const plan = state.plans.get(where.id);
        return plan ? planView(plan) : null;
      },
      async findFirst({ where, include }) {
        const scheduledDate = where?.tasks?.some?.scheduledDate;
        const candidates = [...state.plans.values()]
          .filter((plan) => (where.userId === undefined || plan.userId === where.userId)
            && (where.source === undefined || plan.source === where.source)
            && (scheduledDate === undefined
              || [...state.tasks.values()].some(
                (task) => task.planId === plan.id && task.scheduledDate === scheduledDate,
              )))
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        const plan = candidates[0];
        if (!plan) return null;
        const taskDate = include?.tasks?.where?.scheduledDate;
        return planView(plan, taskDate ? (task) => task.scheduledDate === taskDate : null);
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const plan of state.plans.values()) {
          if (where.id?.in && !where.id.in.includes(plan.id)) continue;
          if (where.id !== undefined && typeof where.id === 'string' && plan.id !== where.id) continue;
          if (where.userId !== undefined && plan.userId !== where.userId) continue;
          if (where.source !== undefined && plan.source !== where.source) continue;
          if (where.status !== undefined && plan.status !== where.status) continue;
          Object.assign(plan, data);
          count += 1;
        }
        log.archiveUpdates += 1;
        return { count };
      },
      async create({ data }) {
        log.planCreateAttempts += 1;
        if (store.holdBeforePlanCreate) {
          const hold = store.holdBeforePlanCreate;
          store.holdBeforePlanCreate = null;
          await hold();
        }
        if (store.failNextPlanCreate) {
          store.failNextPlanCreate = false;
          throw new Error('injected StudyPlan INSERT failure');
        }
        const { tasks: nested, ...rest } = data;
        if (rest.generationKey != null && [...state.plans.values()].some(
          (plan) => plan.userId === rest.userId && plan.generationKey === rest.generationKey,
        )) {
          const error = new Error('Unique constraint failed on the fields: (`userId`,`generationKey`)');
          error.code = 'P2002';
          throw error;
        }
        const idSeq = ++state.seq.plan;
        const plan = {
          id: `plan-${idSeq}`,
          createdAt: new Date(baseCreatedAt + idSeq * 1000),
          updatedAt: new Date(baseCreatedAt + idSeq * 1000),
          ...rest,
        };
        state.plans.set(plan.id, plan);
        for (const nestedTask of nested?.create ?? []) {
          const task = {
            id: `task-${++state.seq.task}`,
            planId: plan.id,
            completed: false,
            status: nestedTask.status ?? 'pending',
            completedAt: null,
            ...nestedTask,
          };
          state.tasks.set(task.id, task);
        }
        log.planCreates += 1;
        return planView(plan);
      },
    },
    studyTask: {
      async create({ data }) {
        const task = {
          id: `task-${++state.seq.task}`,
          completed: false,
          status: data.status ?? 'pending',
          completedAt: null,
          ...data,
        };
        state.tasks.set(task.id, task);
        return task;
      },
      async findUnique({ where }) {
        const task = state.tasks.get(where.id);
        if (!task) return null;
        const plan = state.plans.get(task.planId);
        return { planId: task.planId, plan: plan ? { userId: plan.userId } : null };
      },
    },
  };

  let queue = Promise.resolve();
  const makeTx = () => ({
    ...delegates,
    async $queryRaw() {
      log.locks += 1;
      return [{ ok: 1 }];
    },
  });
  const prisma = {
    ...delegates,
    async $transaction(callback) {
      let release;
      const previous = queue;
      queue = new Promise((resolve) => { release = resolve; });
      await previous;
      log.transactions += 1;
      const saved = snapshot();
      try {
        return await callback(makeTx());
      } catch (error) {
        restore(saved);
        throw error;
      } finally {
        release();
      }
    },
  };

  store.prisma = prisma;
  store.seedPlan = (overrides = {}) => {
    const idSeq = ++state.seq.plan;
    const plan = {
      id: `plan-${idSeq}`,
      userId: USER_A,
      source: 'score-center',
      status: 'ACTIVE',
      generationKey: null,
      phase: 'score-center',
      modelVersion: 'score-center-v1',
      availableMinutes: 120,
      stale: false,
      createdAt: new Date(baseCreatedAt + idSeq * 1000),
      ...overrides,
    };
    state.plans.set(plan.id, plan);
    return plan;
  };
  store.seedTask = (planId, overrides = {}) => {
    const task = {
      id: `task-${++state.seq.task}`,
      planId,
      knowledgeNodeId: 'node-1',
      scheduledDate: TODAY,
      generatedRank: 1,
      status: 'pending',
      completed: false,
      completedAt: null,
      ...overrides,
    };
    state.tasks.set(task.id, task);
    return task;
  };
  return store;
}

function createHarness() {
  const store = createMemoryStore();
  const prisma = store.prisma;
  const actionAdapter = new RecommendationActionAdapterService(prisma);
  const studyPlanRepository = new StudyPlanRepository(prisma);
  const recommendation = new RecommendationService(prisma, actionAdapter, studyPlanRepository);
  const harness = { store, prisma, actionAdapter, studyPlanRepository, recommendation };
  harness.drafts = DEFAULT_DRAFTS.map((item) => ({ ...item }));
  harness.recommendCalls = [];
  recommendation.runRecommendationForUser = async (userId, options) => {
    harness.recommendCalls.push({ userId, availableMinutes: options.availableMinutes });
    return {
      result: { items: harness.drafts.map((item) => ({ ...item })) },
      nodeById: new Map([
        ['node-1', { id: 'node-1', name: '树', subject: 'DS' }],
        ['node-2', { id: 'node-2', name: '图', subject: 'DS' }],
      ]),
      breakdownByNode: new Map([['node-1', { mastery: 20 }], ['node-2', { mastery: 30 }]]),
      accuracyRateByNode: { 'node-1': 40, 'node-2': 50 },
      overallAccuracyRate: 45,
      user: { targetScore: 115, currentScore: 70, examDate: null, remainingDays: 96, dailyHours: 3, stage: '强化' },
      daysToExam: 96,
    };
  };
  harness.score = new ScoreCenterService(prisma, recommendation);
  harness.controller = new ScoreCenterController(harness.score);
  harness.generate = async (userId, body) => {
    const statuses = [];
    const res = { status(code) { statuses.push(code); return this; } };
    try {
      const result = await harness.controller.generate({ id: userId, role: 'student' }, body, res);
      return { result, statuses };
    } catch (error) {
      return { error, statuses };
    }
  };
  return harness;
}

async function generateOk(harness, userId, body) {
  const outcome = await harness.generate(userId, body);
  if (outcome.error) throw outcome.error;
  return outcome;
}

async function generateExpectingError(harness, userId, body) {
  const outcome = await harness.generate(userId, body);
  assert.ok(outcome.error, 'expected the generate call to be rejected');
  return outcome.error;
}

function plans(store) { return [...store.state.plans.values()]; }
function tasks(store) { return [...store.state.tasks.values()]; }
function actions(store) { return [...store.state.actions.values()]; }
function bindings(store) {
  return actions(store)
    .map((action) => ({ actionId: action.id, studyTaskId: action.studyTaskId, creationKey: action.creationKey }))
    .sort((a, b) => a.actionId.localeCompare(b.actionId));
}

// ---------------------------------------------------------------------------
// MF-01 .. MF-14 contract
// ---------------------------------------------------------------------------

test('MF-01: first manual generation persists a complete MANUAL identity and server business date', async () => {
  const h = createHarness();
  const out = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.deepEqual(out.statuses, []);
  assert.equal(out.result.stale, false);
  assert.equal(out.result.availableMinutes, 120);
  assert.equal(out.result.items.length, 2);

  const plan = plans(h.store);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].id, out.result.id);
  assert.equal(plan[0].userId, USER_A);
  assert.equal(plan[0].source, 'score-center');
  assert.equal(plan[0].status, 'ACTIVE');
  assert.equal(plan[0].generationKey, manualKey(USER_A, REQ_A));
  assert.equal(plan[0].availableMinutes, 120);

  const persistedTasks = tasks(h.store).filter((task) => task.planId === plan[0].id);
  assert.equal(persistedTasks.length, 2);
  assert.ok(persistedTasks.every((task) => task.scheduledDate === TODAY));

  const persistedActions = actions(h.store);
  assert.equal(persistedActions.length, 2);
  for (const action of persistedActions) {
    assert.ok(action.creationKey.startsWith(`ACTION:${manualKey(USER_A, REQ_A)}:`));
    const task = h.store.state.tasks.get(action.studyTaskId);
    assert.ok(task, 'each Action must be bound to a persisted StudyTask');
    assert.equal(task.planId, plan[0].id);
  }
  assert.equal(new Set(persistedActions.map((action) => action.studyTaskId)).size, persistedTasks.length);
});

test('MF-02: replaying the same requestKey returns the same plan without duplicate rows', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.equal(h.store.state.plans.get(first.result.id).generationKey, manualKey(USER_A, REQ_A));
  const before = bindings(h.store);

  const second = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.equal(second.result.id, first.result.id);
  assert.equal(second.result.generatedAt, first.result.generatedAt);
  assert.equal(second.result.stale, false);
  assert.equal(plans(h.store).length, 1);
  assert.equal(plans(h.store)[0].status, 'ACTIVE');
  assert.equal(tasks(h.store).length, 2);
  assert.equal(actions(h.store).length, 2);
  assert.equal(h.store.log.planCreates, 1);
  assert.equal(h.store.log.planCreateAttempts, 1);
  assert.equal(h.store.log.actionUpserts, 2);
  assert.equal(h.store.log.archiveUpdates, 0);
  assert.deepEqual(bindings(h.store), before);
});

test('MF-03: concurrent submissions of the same requestKey converge on one effective batch', async () => {
  const h = createHarness();
  h.store.holdBeforePlanCreate = async () => { await delay(25); };
  const [first, second] = await Promise.all([
    generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A }),
    generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A }),
  ]);
  assert.equal(first.result.id, second.result.id);
  assert.equal(first.result.stale, false);
  assert.equal(second.result.stale, false);
  assert.equal(plans(h.store).length, 1);
  assert.equal(plans(h.store)[0].generationKey, manualKey(USER_A, REQ_A));
  assert.equal(tasks(h.store).length, 2);
  assert.equal(actions(h.store).length, 2);
  assert.equal(h.store.log.planCreateAttempts, 1);
  assert.equal(h.store.log.actionUpserts, 2);
  const taskIds = new Set(tasks(h.store).map((task) => task.id));
  for (const action of actions(h.store)) {
    assert.ok(taskIds.has(action.studyTaskId));
    assert.equal(h.store.state.tasks.get(action.studyTaskId).planId, plans(h.store)[0].id);
  }
});

test('MF-04: after learning completes, a new requestKey creates a new batch and archives the old one with history intact', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const oldPlan = h.store.state.plans.get(first.result.id);
  const oldTasks = tasks(h.store).filter((task) => task.planId === oldPlan.id);
  const oldActions = bindings(h.store);
  const completedAt = new Date('2026-12-15T03:00:00.000Z');
  oldTasks[0].status = 'completed';
  oldTasks[0].completed = true;
  oldTasks[0].completedAt = completedAt;
  // The learner state changed, so the engine now puts a different node first.
  h.drafts = [draft('node-2', 'REVIEW', 95), draft('node-1', 'PRACTICE', 70)];

  const second = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_B });
  assert.notEqual(second.result.id, first.result.id);
  assert.equal(second.result.stale, false);

  const archived = h.store.state.plans.get(oldPlan.id);
  assert.equal(archived.status, 'ARCHIVED');
  const archivedTasks = tasks(h.store).filter((task) => task.planId === oldPlan.id);
  assert.equal(archivedTasks.length, oldTasks.length);
  const kept = archivedTasks.find((task) => task.id === oldTasks[0].id);
  assert.equal(kept.completed, true);
  assert.equal(kept.status, 'completed');
  assert.equal(kept.completedAt.getTime(), completedAt.getTime());
  assert.equal(kept.generationKey, undefined);
  // Old Action bindings are untouched by archiving.
  for (const binding of oldActions) {
    assert.deepEqual(bindings(h.store).find((entry) => entry.actionId === binding.actionId), binding);
  }

  const newPlan = h.store.state.plans.get(second.result.id);
  assert.equal(newPlan.status, 'ACTIVE');
  assert.equal(newPlan.generationKey, manualKey(USER_A, REQ_B));
  assert.equal(newPlan.userId, USER_A);
  const newTasks = tasks(h.store).filter((task) => task.planId === newPlan.id).sort((a, b) => a.generatedRank - b.generatedRank);
  assert.deepEqual(newTasks.map((task) => task.knowledgeNodeId), ['node-2', 'node-1']);
  assert.ok(newTasks.every((task) => task.scheduledDate === TODAY && task.status === 'pending'));
  assert.equal(plans(h.store).filter((plan) => plan.status === 'ACTIVE').length, 1);
});

test('MF-05: an explicit refresh with a new requestKey creates a new batch even without new learning records', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const beforeMastery = JSON.stringify(h.store.state.tasks);
  const second = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_B });
  assert.notEqual(second.result.id, first.result.id);
  assert.equal(second.result.stale, false);
  assert.equal(plans(h.store).length, 2);
  assert.equal(h.store.state.plans.get(first.result.id).status, 'ARCHIVED');
  assert.equal(h.store.state.plans.get(second.result.id).status, 'ACTIVE');
  assert.equal(h.store.state.plans.get(second.result.id).generationKey, manualKey(USER_A, REQ_B));
  assert.equal(tasks(h.store).length, 4);
  assert.equal(actions(h.store).length, 4);
  assert.ok(beforeMastery.length > 0);
});

test('MF-06: a new batch recommending the same targets gets its own Actions and never rebinds the old ones', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const firstPlanId = first.result.id;
  const firstActions = actions(h.store).map((action) => ({ ...action }));
  assert.equal(firstActions.length, 2);
  const firstTasks = new Set(tasks(h.store).filter((task) => task.planId === firstPlanId).map((task) => task.id));

  const second = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_B });
  const secondPlanId = second.result.id;
  assert.notEqual(secondPlanId, firstPlanId);

  const allActions = actions(h.store);
  assert.equal(allActions.length, 4);
  const secondActions = allActions.filter((action) => !firstActions.some((old) => old.id === action.id));
  assert.equal(secondActions.length, 2);
  const oldKeys = new Set(firstActions.map((action) => action.creationKey));
  assert.ok([...oldKeys].every((key) => key.startsWith(`ACTION:${manualKey(USER_A, REQ_A)}:`)));
  assert.ok(secondActions.every((action) => action.creationKey.startsWith(`ACTION:${manualKey(USER_A, REQ_B)}:`)));
  assert.equal(new Set([...oldKeys, ...secondActions.map((action) => action.creationKey)]).size, 4);
  assert.deepEqual(
    firstActions.map((action) => action.targetId).sort(),
    secondActions.map((action) => action.targetId).sort(),
    'same recommendation targets must still be distinct Actions across generations',
  );

  for (const oldAction of firstActions) {
    const current = h.store.state.actions.get(oldAction.id);
    assert.equal(current.studyTaskId, oldAction.studyTaskId);
    assert.ok(firstTasks.has(current.studyTaskId));
    assert.equal(h.store.state.tasks.get(current.studyTaskId).planId, firstPlanId);
  }
  for (const action of secondActions) {
    const task = h.store.state.tasks.get(action.studyTaskId);
    assert.ok(task);
    assert.equal(task.planId, secondPlanId);
  }
  assert.equal(h.store.state.plans.get(firstPlanId).status, 'ARCHIVED');
  assert.equal(h.store.state.plans.get(secondPlanId).status, 'ACTIVE');
});

test('MF-07: replaying an old requestKey after its batch was archived is rejected and never reactivates it', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const second = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_B });
  assert.equal(h.store.state.plans.get(first.result.id).status, 'ARCHIVED');
  const beforePlans = plans(h.store).map((plan) => ({ ...plan }));
  const beforeBindings = bindings(h.store);
  const archiveUpdatesBefore = h.store.log.archiveUpdates;

  const error = await generateExpectingError(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.equal(error.getStatus(), 409);
  assert.match(error.message, /PLAN_STATE_CONFLICT/);
  assert.equal(h.store.state.plans.get(first.result.id).status, 'ARCHIVED');
  assert.equal(h.store.state.plans.get(second.result.id).status, 'ACTIVE');
  assert.equal(plans(h.store).length, 2);
  assert.equal(tasks(h.store).length, 4);
  assert.equal(actions(h.store).length, 4);
  assert.equal(h.store.log.archiveUpdates, archiveUpdatesBefore);
  assert.deepEqual(bindings(h.store), beforeBindings);
  assert.deepEqual(
    plans(h.store).map((plan) => ({ id: plan.id, status: plan.status, generationKey: plan.generationKey })),
    beforePlans.map((plan) => ({ id: plan.id, status: plan.status, generationKey: plan.generationKey })),
  );
});

test('MF-08: two users using the same requestKey never share plans, tasks or Actions', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const second = await generateOk(h, USER_B, { availableMinutes: 120, requestKey: REQ_A });
  assert.notEqual(first.result.id, second.result.id);
  assert.equal(h.store.state.plans.get(first.result.id).userId, USER_A);
  assert.equal(h.store.state.plans.get(second.result.id).userId, USER_B);
  assert.equal(h.store.state.plans.get(first.result.id).generationKey, manualKey(USER_A, REQ_A));
  assert.equal(h.store.state.plans.get(second.result.id).generationKey, manualKey(USER_B, REQ_A));
  assert.equal(plans(h.store).filter((plan) => plan.status === 'ACTIVE').length, 2);
  assert.equal(tasks(h.store).length, 4);
  assert.equal(actions(h.store).length, 4);

  for (const [userId, planId] of [[USER_A, first.result.id], [USER_B, second.result.id]]) {
    const ownedTasks = new Set(tasks(h.store).filter((task) => task.planId === planId).map((task) => task.id));
    const ownedActions = actions(h.store).filter((action) => action.userId === userId);
    assert.equal(ownedActions.length, 2);
    for (const action of ownedActions) {
      assert.ok(ownedTasks.has(action.studyTaskId));
      assert.ok(action.creationKey.startsWith(`ACTION:${manualKey(userId, REQ_A)}:`));
    }
  }
  const actionUserIds = new Set(actions(h.store).map((action) => action.userId));
  assert.deepEqual([...actionUserIds].sort(), [USER_A, USER_B].sort());
});

test('MF-09: illegal, blank, overlong and delimiter-bearing requestKeys are rejected with 400 and zero writes', async () => {
  const h = createHarness();
  const invalidKeys = [
    '',
    '   ',
    'not-a-uuid',
    'req-1',
    '11111111-1111-4111-8111-111111111111:extra',
    '11111111-1111-4111-8111-1111111111110',
    '11111111-1111-4111-8111-11111111111g',
    '11111111-1111-4111-0111-111111111111',
    '11111111-1111-4111-c111-111111111111',
    '11111111-1111-4111-8111-111111111111 ',
    ' 11111111-1111-4111-8111-111111111111',
    '11111111-1111-4111-8111-111111111111\n',
    'MANUAL:user-a:2026-12-15:11111111-1111-4111-8111-111111111111',
    12345,
    null,
    {},
    ['11111111-1111-4111-8111-111111111111'],
  ];
  for (const requestKey of invalidKeys) {
    const outcome = await h.generate(USER_A, { availableMinutes: 120, requestKey });
    assert.ok(outcome.error, `requestKey ${JSON.stringify(requestKey)} must be rejected`);
    assert.equal(outcome.error.getStatus(), 400, `requestKey ${JSON.stringify(requestKey)} must map to 400`);
    assert.match(outcome.error.message, /INVALID_REQUEST_KEY/);
    assert.deepEqual(outcome.statuses, []);
  }
  assert.equal(plans(h.store).length, 0);
  assert.equal(tasks(h.store).length, 0);
  assert.equal(actions(h.store).length, 0);
  assert.equal(h.store.log.transactions, 0);
  assert.equal(h.store.log.planCreateAttempts, 0);
  assert.equal(h.recommendCalls.length, 0);
});

test('MF-10: an existing key-less historical plan is refused (409) and never gets a backfilled key', async () => {
  const h = createHarness();
  const legacy = h.store.seedPlan({ id: 'legacy-plan', generationKey: null, source: 'score-center', status: 'ACTIVE' });
  const legacyTask = h.store.seedTask(legacy.id, {
    knowledgeNodeId: 'node-1',
    status: 'completed',
    completed: true,
    completedAt: new Date('2026-12-14T04:00:00.000Z'),
  });
  const error = await generateExpectingError(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.equal(error.getStatus(), 409);
  assert.match(error.message, /PLAN_ARCHIVE_CANDIDATE_UNSAFE/);
  assert.equal(plans(h.store).length, 1);
  assert.equal(h.store.state.plans.get('legacy-plan').status, 'ACTIVE');
  assert.equal(h.store.state.plans.get('legacy-plan').generationKey, null);
  assert.equal(h.store.state.plans.get('legacy-plan').source, 'score-center');
  assert.equal(tasks(h.store).length, 1);
  assert.equal(h.store.state.tasks.get(legacyTask.id).completed, true);
  assert.equal(actions(h.store).length, 0);
  assert.equal(h.store.log.archiveUpdates, 0);
  assert.equal(h.store.log.planCreates, 0);
});

test('MF-11: a MANUAL generation cannot archive an existing LEARNING_LOOP plan', async () => {
  const h = createHarness();
  const learningKey = `LEARNING_LOOP:${USER_A}:${TODAY}:v1`;
  const learning = h.store.seedPlan({
    id: 'learning-plan',
    source: 'score-center',
    status: 'ACTIVE',
    generationKey: learningKey,
  });
  const learningTask = h.store.seedTask(learning.id, { knowledgeNodeId: 'node-1' });
  const before = { status: learning.status, key: learning.generationKey, taskCount: tasks(h.store).length };

  const error = await generateExpectingError(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.equal(error.getStatus(), 409);
  assert.match(error.message, /PLAN_ARCHIVE_CANDIDATE_UNSAFE/);
  assert.equal(plans(h.store).length, 1);
  assert.equal(h.store.state.plans.get('learning-plan').status, before.status);
  assert.equal(h.store.state.plans.get('learning-plan').generationKey, before.key);
  assert.equal(tasks(h.store).length, before.taskCount);
  assert.equal(h.store.state.tasks.get(learningTask.id).planId, 'learning-plan');
  assert.equal(actions(h.store).length, 0);
  assert.equal(h.store.log.archiveUpdates, 0);
  assert.equal(h.store.log.planCreates, 0);
});

test('MF-11b: MANUAL generation never archives an AGENT plan owned by another source', async () => {
  const h = createHarness();
  const agent = h.store.seedPlan({
    id: 'agent-plan',
    source: 'study-agent',
    status: 'ACTIVE',
    generationKey: `AGENT:${USER_A}:${TODAY}:v1`,
  });
  const agentTask = h.store.seedTask(agent.id, { knowledgeNodeId: 'node-1' });
  const out = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  assert.equal(h.store.state.plans.get('agent-plan').status, 'ACTIVE');
  assert.equal(h.store.state.plans.get('agent-plan').generationKey, `AGENT:${USER_A}:${TODAY}:v1`);
  assert.equal(h.store.state.tasks.get(agentTask.id).planId, 'agent-plan');
  assert.equal(h.store.state.plans.get(out.result.id).status, 'ACTIVE');
  assert.equal(h.store.state.plans.get(out.result.id).generationKey, manualKey(USER_A, REQ_A));
  assert.equal(plans(h.store).filter((plan) => plan.status === 'ACTIVE').length, 2);
});

test('MF-12: a failed new-batch StudyPlan INSERT rolls back completely and the controller returns the last valid plan as stale', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const oldPlanId = first.result.id;
  const oldTasks = tasks(h.store).map((task) => ({ ...task }));
  const oldActions = actions(h.store).map((action) => ({ ...action }));
  const oldBindings = bindings(h.store);
  h.store.failNextPlanCreate = true;

  const out = await h.generate(USER_A, { availableMinutes: 120, requestKey: REQ_B });
  assert.equal(out.error, undefined, 'an ordinary database failure must use the stale fallback');
  assert.deepEqual(out.statuses, [200]);
  assert.equal(out.result.stale, true);
  assert.equal(out.result.id, oldPlanId);

  assert.equal(h.store.failNextPlanCreate, false, 'the insert fault must have been reached');
  assert.equal(h.store.log.planCreateAttempts, 2);
  assert.equal(h.store.log.planCreates, 1);
  assert.equal(plans(h.store).length, 1);
  assert.equal(plans(h.store)[0].id, oldPlanId);
  assert.equal(plans(h.store)[0].status, 'ACTIVE');
  assert.equal(plans(h.store)[0].generationKey, manualKey(USER_A, REQ_A));
  assert.deepEqual(tasks(h.store).map((task) => task.id), oldTasks.map((task) => task.id));
  assert.deepEqual(actions(h.store).map((action) => action.id), oldActions.map((action) => action.id));
  assert.deepEqual(bindings(h.store), oldBindings);
  assert.ok(tasks(h.store).every((task) => task.planId === oldPlanId));
});

test('MF-13: legacy clients without requestKey get a fresh, independent server-generated identity per call', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120 });
  const second = await generateOk(h, USER_A, { availableMinutes: 120 });
  assert.notEqual(first.result.id, second.result.id);
  assert.equal(first.result.stale, false);
  assert.equal(second.result.stale, false);
  assert.equal(plans(h.store).length, 2);
  const keys = plans(h.store).map((plan) => plan.generationKey);
  assert.ok(keys.every((key) => key !== null));
  for (const key of keys) {
    assert.ok(key.startsWith(`MANUAL:${USER_A}:${TODAY}:`));
    const requestKey = key.slice(`MANUAL:${USER_A}:${TODAY}:`.length);
    assert.match(requestKey, UUID_PATTERN);
  }
  assert.notEqual(keys[0], keys[1]);
  for (const plan of plans(h.store)) {
    const planKey = plan.generationKey;
    assert.ok(planKey.startsWith(`MANUAL:${USER_A}:${TODAY}:`));
    for (const task of tasks(h.store).filter((item) => item.planId === plan.id)) {
      assert.equal(task.scheduledDate, TODAY);
    }
    for (const action of actions(h.store).filter((item) => item.userId === USER_A)) {
      const task = h.store.state.tasks.get(action.studyTaskId);
      if (task && task.planId === plan.id) {
        assert.ok(action.creationKey.startsWith(`ACTION:${planKey}:`));
      }
    }
  }
  assert.equal(h.store.state.plans.get(first.result.id).status, 'ARCHIVED');
  assert.equal(h.store.state.plans.get(second.result.id).status, 'ACTIVE');
  assert.equal(tasks(h.store).length, 4);
  assert.equal(actions(h.store).length, 4);
});

test('MF-13b: client-supplied userId, source, scheduledDate and full generationKey are ignored (only authenticated user + server date + requestKey count)', async () => {
  const h = createHarness();
  const out = await generateOk(h, USER_A, {
    availableMinutes: 120,
    requestKey: REQ_C,
    userId: USER_B,
    source: 'study-agent',
    scheduledDate: '1999-01-01',
    generationKey: `LEARNING_LOOP:${USER_A}:${TODAY}:v1`,
  });
  assert.equal(out.result.userId, USER_A);
  const plan = h.store.state.plans.get(out.result.id);
  assert.equal(plan.userId, USER_A);
  assert.equal(plan.source, 'score-center');
  assert.equal(plan.generationKey, manualKey(USER_A, REQ_C));
  assert.ok(!plan.generationKey.startsWith('LEARNING_LOOP:'));
  assert.ok(tasks(h.store).every((task) => task.scheduledDate === TODAY));
  assert.ok(actions(h.store).every((action) => action.userId === USER_A));
});

test('MF-14: reusing the same requestKey with different availableMinutes is rejected without overwriting the original batch', async () => {
  const h = createHarness();
  const first = await generateOk(h, USER_A, { availableMinutes: 120, requestKey: REQ_A });
  const beforeBindings = bindings(h.store);
  const error = await generateExpectingError(h, USER_A, { availableMinutes: 60, requestKey: REQ_A });
  assert.equal(error.getStatus(), 409);
  assert.match(error.message, /PLAN_WRITE_INTENT_INVALID/);
  assert.equal(plans(h.store).length, 1);
  assert.equal(plans(h.store)[0].id, first.result.id);
  assert.equal(plans(h.store)[0].status, 'ACTIVE');
  assert.equal(plans(h.store)[0].availableMinutes, 120);
  assert.equal(plans(h.store)[0].generationKey, manualKey(USER_A, REQ_A));
  assert.equal(tasks(h.store).length, 2);
  assert.equal(actions(h.store).length, 2);
  assert.deepEqual(bindings(h.store), beforeBindings);
  assert.equal(h.store.log.archiveUpdates, 0);
  assert.equal(h.store.log.planCreates, 1);
});

test('MF-14b: concurrent same-requestKey calls with different availableMinutes leave one intact batch and reject the other with 409', async () => {
  const h = createHarness();
  h.store.holdBeforePlanCreate = async () => { await delay(25); };
  const [first, second] = await Promise.all([
    h.generate(USER_A, { availableMinutes: 120, requestKey: REQ_A }),
    h.generate(USER_A, { availableMinutes: 60, requestKey: REQ_A }),
  ]);
  const ok = [first, second].filter((outcome) => !outcome.error);
  const rejected = [first, second].filter((outcome) => outcome.error);
  assert.equal(ok.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].error.getStatus(), 409);
  assert.match(rejected[0].error.message, /PLAN_WRITE_INTENT_INVALID/);
  assert.equal(plans(h.store).length, 1);
  const persisted = plans(h.store)[0];
  assert.equal(persisted.status, 'ACTIVE');
  assert.equal(persisted.availableMinutes, ok[0].result.availableMinutes);
  assert.ok([120, 60].includes(persisted.availableMinutes));
  assert.equal(tasks(h.store).length, 2);
  assert.equal(actions(h.store).length, 2);
  assert.ok(actions(h.store).every((action) => {
    const task = h.store.state.tasks.get(action.studyTaskId);
    return task && task.planId === persisted.id;
  }));
});

test('MF-UI: frontend creates a requestKey per active generation, reuses it for retries and guards in-flight double clicks', async () => {
  const component = await readFile(
    new URL('../apps/web/src/features/today-score-center/TodaysScoreCenter.tsx', import.meta.url),
    'utf8',
  );
  const endpoint = await readFile(
    new URL('../apps/web/src/api/endpoints/score-center.ts', import.meta.url),
    'utf8',
  );
  assert.match(endpoint, /requestKey\s*:\s*string/);
  assert.match(endpoint, /requestKey/);
  assert.match(component, /requestKey/);
  assert.match(component, /randomUUID/);
  assert.match(component, /generatingRef/);
  assert.match(component, /if\s*\(generatingRef\.current\)\s*return/);
  assert.match(component, /generateScoreCenterPlan\(\{\s*availableMinutes:\s*nextMinutes,\s*requestKey\s*,?\s*\}\)/);
  assert.match(component, /retryRef|pendingRequestRef/);
});

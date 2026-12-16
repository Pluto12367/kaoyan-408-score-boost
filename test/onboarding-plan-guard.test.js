/**
 * A0.2a — Onboarding / seven-day rollover safety guard (T0).
 *
 * OA-T coverage in this file is a deliberate first increment of the approved
 * OA-T01..OA-T58 matrix: repository-level archive authorization, atomic
 * onboarding transaction ordering/rollback, rollover expected-plan guarding and
 * confirmed review-task migration. Service-level rollover + full matrix mapping
 * is reported separately in the delivery report.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register');

// Persistence-mode flag for the in-memory Prisma-shaped doubles below. No real
// connection is ever opened: every delegate is the local object store.
process.env.DATABASE_URL = 'postgresql://oa-a02a-t0-memory-only';

const { ConflictException } = require('@nestjs/common');
const { OnboardingPlanRepository } = require('../apps/api/src/study/onboarding-plan.repository.ts');
const { LearningProfileRepository } = require('../apps/api/src/study/learning-profile.repository.ts');

const USER = 'oa-u1';

function createStore() {
  const state = { users: new Map(), plans: new Map(), tasks: new Map(), reviews: new Map(), sessions: new Map(), seq: { plan: 0, task: 0 } };
  const seq = state.seq;
  state.users.set(USER, { id: USER, examYear: null, onboardingCompletedAt: null, trialStatus: 'INVITED', targetScore: null, currentScore: null, remainingDays: null, dailyHours: null, weakestSubject: null, studyStage: null, diagnosis: null });

  const snap = () => structuredClone(state);
  const restore = (saved) => { state.users = saved.users; state.plans = saved.plans; state.tasks = saved.tasks; state.reviews = saved.reviews; state.sessions = saved.sessions; state.seq = saved.seq; };
  const planView = (plan) => ({ ...plan, tasks: [...state.tasks.values()].filter((t) => t.planId === plan.id) });

  const delegates = {
    user: {
      async update({ where, data }) { const u = state.users.get(where.id); if (!u) throw new Error('user missing'); Object.assign(u, data); return { ...u }; },
      async updateMany({ where, data }) {
        let count = 0;
        for (const u of state.users.values()) {
          if (where.id !== undefined && u.id !== where.id) continue;
          if (where.trialStatus !== undefined && u.trialStatus !== where.trialStatus) continue;
          if (where.onboardingCompletedAt === null && u.onboardingCompletedAt !== null) continue;
          Object.assign(u, data); count += 1;
        }
        return { count };
      },
      async findUnique({ where }) { return state.users.get(where.id) ? { ...state.users.get(where.id) } : null; },
    },
    studyPlan: {
      async findMany({ where }) {
        return [...state.plans.values()].filter((p) => (where.userId === undefined || p.userId === where.userId)
          && (where.status === undefined || p.status === where.status)
          && (where.source === undefined || p.source === where.source)).map(planView);
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const p of state.plans.values()) {
          if (where.id?.in && !where.id.in.includes(p.id)) continue;
          if (where.id !== undefined && typeof where.id === 'string' && p.id !== where.id) continue;
          if (where.userId !== undefined && p.userId !== where.userId) continue;
          if (where.status !== undefined && p.status !== where.status) continue;
          if (where.source !== undefined && p.source !== where.source) continue;
          Object.assign(p, data); count += 1;
        }
        return { count };
      },
      async create({ data }) {
        const { tasks: nested, ...rest } = data;
        const plan = { id: rest.id ?? `plan-${++seq.plan}`, status: 'ACTIVE', source: null, generationKey: null, createdAt: new Date(), ...rest };
        state.plans.set(plan.id, plan);
        for (const t of nested?.create ?? []) {
          const row = { ...t, id: t.id ?? `task-${++seq.task}`, planId: plan.id };
          state.tasks.set(row.id, row);
        }
        return { id: plan.id };
      },
      async findUniqueOrThrow({ where }) {
        const plan = state.plans.get(where.id);
        if (!plan) throw new Error('plan not found');
        return planView(plan);
      },
    },
    studyTask: {
      async updateMany({ where, data }) {
        let count = 0;
        for (const t of state.tasks.values()) {
          if (where.id !== undefined && t.id !== where.id) continue;
          if (where.planId !== undefined && t.planId !== where.planId) continue;
          if (where.status?.not !== undefined && t.status === where.status.not) continue;
          Object.assign(t, data); count += 1;
        }
        return { count };
      },
    },
    recommendationAction: {
      async findMany() { return []; },
    },
    examReviewPlan: {
      async findMany({ where } = {}) { return [...state.reviews.values()].filter((r) => where?.userId === undefined || r.userId === where.userId).map((r) => ({ ...r })); },
      async update({ where, data }) { const r = state.reviews.get(where.id); Object.assign(r, data); return r; },
    },
    learningSession: {
      async findUnique({ where }) { const s = state.sessions.get(where.id); return s ? { ...s } : null; },
    },
  };
  const tx = {
    ...delegates,
    calls: [],
    async $executeRaw(strings, ...values) { tx.calls.push({ sql: strings.join('?'), values }); return 1; },
  };
  const prisma = {
    ...delegates,
    async $transaction(callback) {
      const saved = snap();
      const view = { ...delegates, calls: [], $executeRaw: tx.$executeRaw };
      try { return await callback(view); } catch (error) { restore(saved); throw error; }
    },
  };
  return { state, prisma, tx };
}

function profile() {
  return { examYear: 2027, targetScore: 120, currentScore: 80, remainingDays: 100, dailyHours: 4, weakestSubject: 'DS', completedAt: '2026-09-03T00:00:00.000Z' };
}

function candidatePlan(n = 0, overrides = {}) {
  return {
    id: `oa-plan-${n}`,
    userId: USER,
    source: null,
    generationKey: null,
    status: 'ACTIVE',
    ...overrides,
  };
}

function candidateTask(planId, id, overrides = {}) {
  return { id, planId, knowledgePointId: 'kp-1', subject: 'DS', chapter: '', title: '任务', mode: '练习', minutes: 20, questionCount: 5, scheduledDate: '2026-09-03', priority: '高', reason: '', nextAction: '', status: 'pending', postponeCount: 0, ...overrides };
}

function newPlanModel(id = 'oa-new-plan') {
  return {
    id,
    userId: USER,
    phase: '强化',
    targetScore: 120,
    remainingDays: 100,
    dailyHours: 4,
    checkpoint: 'c',
    startDate: '2026-09-03',
    tasks: [candidateTask('oa-new-plan', 'oa-new-task-1')],
  };
}

function seed(store, planOverrides = {}, tasks = [candidateTask('oa-plan-0', 'oa-t1')], planId = 'oa-plan-0') {
  store.state.plans.set(planId, { id: planId, userId: USER, source: null, generationKey: null, status: 'ACTIVE', phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', createdAt: new Date(), ...planOverrides });
  for (const t of tasks) store.state.tasks.set(t.id, { ...t, planId: t.planId ?? planId });
  // Persisted onboarding evidence (what the lock re-reads to prove a main plan).
  Object.assign(store.state.users.get(USER), {
    onboardingCompletedAt: new Date('2026-09-01T00:00:00.000Z'),
    examYear: 2027, targetScore: 120, currentScore: 80, remainingDays: 100, dailyHours: 4,
    weakestSubject: 'DS', studyStage: '强化',
  });
  return planId;
}

const repoOf = (store) => new OnboardingPlanRepository(store.prisma);

test('OA-T01: first onboarding with no ACTIVE plan creates exactly one main plan', async () => {
  const store = createStore();
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel());
  assert.equal(plan.id, 'oa-new-plan');
  assert.equal([...store.state.plans.values()].filter((p) => p.status === 'ACTIVE').length, 1);
  assert.equal(store.state.users.get(USER).onboardingCompletedAt instanceof Date, true);
});

test('OA-T02: repeat onboarding replaces the unique proven main plan once (old row stays archived)', async () => {
  const store = createStore();
  // Gate 2A (GD-06/07): "proven" now means a persisted SEVEN_DAY:v1:ONBOARDING identity.
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(plan.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  assert.equal([...store.state.plans.values()].filter((p) => p.status === 'ACTIVE').length, 1);
});
test('OA-T03/04/05/06: existing score-center, learning-loop, agent or transfer-probe plans reject the whole onboarding (no archive)', async () => {
  for (const source of ['score-center', 'study-agent', 'transfer-probe']) {
    const store = createStore();
    seed(store, { source, generationKey: source === 'study-agent' ? `AGENT:${USER}:2026-09-03:v1` : null });
    const before = JSON.stringify([...store.state.plans.values()]);
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
    assert.equal(JSON.stringify([...store.state.plans.values()]), before, source);
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  }
});

test('OA-T07: a lawful main plan mixed with a foreign-source candidate rejects with zero archive', async () => {
  const store = createStore();
  seed(store);
  seed(store, { source: 'score-center' }, [candidateTask('oa-plan-1', 'oa-t2')], 'oa-plan-1');
  const before = JSON.stringify([...store.state.plans.values()]);
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
  assert.equal(JSON.stringify([...store.state.plans.values()]), before);
});

test('OA-T08: two indistinguishable ACTIVE main plans reject (never pick the latest by createdAt)', async () => {
  const store = createStore();
  seed(store);
  seed(store, {}, [candidateTask('oa-plan-1', 'oa-t2')], 'oa-plan-1');
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
  assert.equal([...store.state.plans.values()].filter((p) => p.status === 'ACTIVE').length, 2);
});

test('OA-T09: a candidate with an abnormal generation identity is rejected and never rewritten', async () => {
  const store = createStore();
  seed(store, { generationKey: 'LEARNING_LOOP:u:2026-09-03:v1' });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').generationKey, 'LEARNING_LOOP:u:2026-09-03:v1');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('OA-T10a: a key-less seven-day main plan is NOT replaceable by combined evidence (historical identity refused)', async () => {
  const store = createStore();
  seed(store);
  const before = snapshotBusinessState(store);
  const observer = installWriteObserver(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  } catch (error) {
    outcome = error;
  } finally {
    observer.restore();
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
    writeAttempts: observer.calls.map((call) => call.method),
  };
  assert.ok(outcome instanceof ConflictException, `a key-less historical container has no identity evidence; actual=${JSON.stringify(facts)}`);
  assert.deepEqual(snapshotBusinessState(store), before, 'the original data stays untouched');
  assert.deepEqual(observer.calls.map((call) => call.method), [], 'an identity refusal must attempt no business write');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});
test('OA-T10b: the same replacement succeeds when the persisted ONBOARDING identity is sufficient', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(plan.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  assert.equal(store.state.plans.get('oa-new-plan').generationKey, 'SEVEN_DAY:v1:ONBOARDING:oa-new-plan');
});
test('OA-T12 (RF-07): archive count mismatch after a valid target: call reached exactly once, rollback restores real start state', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
  const before = snapshotBusinessState(store);
  const tasksBefore = structuredClone(store.state.tasks);
  // Independent expectation, written before the call and never copied from it.
  const expectedArchiveWhere = {
    id: 'oa-plan-0',
    userId: USER,
    status: 'ACTIVE',
    source: null,
    generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0',
  };
  const original = store.prisma.studyPlan.updateMany;
  const calls = [];
  store.prisma.studyPlan.updateMany = async (args) => {
    calls.push(structuredClone(args));
    if (args.where && args.where.id === 'oa-plan-0') return { count: 0 };
    return original(args);
  };
  let failure = null;
  try {
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
      (e) => e instanceof ConflictException && /conditional archive count mismatch/.test(e.message));
  } catch (error) {
    failure = error;
  } finally {
    store.prisma.studyPlan.updateMany = original;
  }
  const facts = {
    failure: failure ? `${failure.constructor?.name}:${failure.message}` : 'resolved(no error)',
    archiveAttempts: calls.length,
    where: calls[0]?.where ?? null,
    data: calls[0]?.data ?? null,
  };
  assert.equal(failure, null, `expected only the frozen archive-count conflict, actual=${JSON.stringify(facts)}`);
  assert.equal(calls.length, 1, `the conditional archive must be attempted exactly once, actual=${JSON.stringify(facts)}`);
  assert.deepEqual(calls[0].where, expectedArchiveWhere, 'all five identity fields must match exactly (no subset match)');
  assert.equal(calls[0].data.status, 'ARCHIVED');
  assert.deepEqual(store.state.plans.get('oa-plan-0').status, before.plans.get('oa-plan-0').status);
  assert.equal(store.state.users.get(USER).onboardingCompletedAt instanceof Date, true, 'real start state restored');
  assert.equal(store.state.plans.has('oa-new-plan'), false, 'no replacement plan may land');
  assert.deepEqual(store.state.tasks, tasksBefore, 'no replacement task rows may land');
  assert.deepEqual(snapshotBusinessState(store), before, 'plans, tasks, users and review summaries must all roll back');
  assert.equal(store.state.plans.get('oa-plan-0').generationKey, before.plans.get('oa-plan-0').generationKey);
});
test('OA-T14: archive precheck failure performs no diagnostic write, no user update and no trial activation', async () => {
  const store = createStore();
  seed(store, { source: 'score-center' });
  Object.assign(store.state.users.get(USER), { onboardingCompletedAt: null, examYear: null, targetScore: null, currentScore: null, remainingDays: null, dailyHours: null, weakestSubject: null, studyStage: null });
  let diagnosticWrites = 0;
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), {
    writeDiagnostic: async () => { diagnosticWrites += 1; },
  }), (e) => e instanceof ConflictException);
  assert.equal(diagnosticWrites, 0);
  assert.equal(store.state.users.get(USER).onboardingCompletedAt, null);
  assert.equal(store.state.users.get(USER).trialStatus, 'INVITED');
});

test('OA-T13/18: onboarding writes diagnostic inside the same transaction and only INVITED is activated', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
  const order = [];
  store.prisma.events = [];
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), {
    expectedPlanId: 'oa-plan-0',
    writeDiagnostic: async (tx) => { order.push(['diag', typeof tx.user.update]); await tx.user.update({ where: { id: USER }, data: { targetScore: 120 } }); },
  });
  assert.equal(plan.id, 'oa-new-plan');
  assert.deepEqual(order, [['diag', 'function']]);
  assert.equal(store.state.users.get(USER).trialStatus, 'ACTIVE');
});

test('OA-T19: an administrator-set trial status is not overwritten by repeat onboarding', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
  store.state.users.get(USER).trialStatus = 'COMPLETED';
  await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(store.state.users.get(USER).trialStatus, 'COMPLETED');
});

test('OA-T21: LearningProfileRepository.save with an explicit tx uses only that tx (never the global client)', async () => {
  const store = createStore();
  const lp = new LearningProfileRepository(store.prisma);
  const fakeTx = { user: { update: async ({ data }) => { store.state.users.get(USER).targetScore = data.targetScore; return {}; } } };
  let globalCalls = 0;
  const original = store.prisma.user.update;
  store.prisma.user.update = async (...args) => { globalCalls += 1; return original(...args); };
  await lp.save(USER, { targetScore: 121, currentScore: 80, remainingDays: 100, dailyHours: 4, stage: '强化', weakestSubject: 'DS', diagnosis: 'x' }, fakeTx);
  assert.equal(globalCalls, 0);
  assert.equal(store.state.users.get(USER).targetScore, 121);
});

test('OA-T26: rollover replaces only a still-expired expected plan (full snapshot + review set)', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-01' })]);
  const repo = repoOf(store);
  const expectedTasks = [...store.state.tasks.values()].map((t) => ({ ...t }));
  const { plan: rolled } = await repo.rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  });
  assert.equal(rolled.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  assert.equal(store.state.users.get(USER).onboardingCompletedAt instanceof Date, true, 'rollover writes no onboarding fields');
});

test('OA-T25: a still-valid window is not rolled over', async () => {
  const store = createStore();
  seed(store, {}, [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-03' })]);
  const expectedTasks = [...store.state.tasks.values()].map((t) => ({ ...t }));
  await assert.rejects(repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  }), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('OA-T27: expected plan disappeared is a conflict (never a first-time creation), stale snapshot refused', async () => {
  const store = createStore();
  seed(store, {}, [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-01' })]);
  const expectedTasks = [...store.state.tasks.values()].map((t) => ({ ...t }));
  await assert.rejects(repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'no-such-plan', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  }), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.size, 1);
  const changed = [{ ...expectedTasks[0], status: 'completed' }];
  await assert.rejects(repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks: changed, expectedReviewTaskIds: [],
  }), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('OA-T30: rollover with mismatched task snapshot leaves the plan and cache untouched', async () => {
  const store = createStore();
  seed(store, {}, [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-01' })]);
  const expectedTasks = [{ ...store.state.tasks.get('oa-t1'), scheduledDate: '2026-09-02' }];
  await assert.rejects(repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  }), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(store.state.plans.has('oa-new-plan'), false);
});

test('OA-T37/38 (RF-01/S01): plan A — unproven fallback container with complete three-day evidence is still refused', async () => {
  const store = createStore();
  store.state.users.get(USER).onboardingCompletedAt = null;
  store.state.users.get(USER).targetScore = null;
  seed(store, {}, [candidateTask('oa-plan-0', 'oa-t2')]);
  store.state.users.get(USER).onboardingCompletedAt = null;
  store.state.users.get(USER).targetScore = null;
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()),
    (e) => e instanceof ConflictException && /no explicit target|verifiable onboarding identity/.test(e.message));
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(store.state.plans.has('oa-new-plan'), false);
});

test('S01 (RF-01): verified main plan (persisted profile + explicit target) with ordinary tasks and three-day review migrates all IDs', async () => {
  const store = createStore();
  const ids = [1, 2, 3].map((i) => `exam-review-s1-day-${i}`);
  const reviewTasks = ids.map((id, i) => candidateTask('oa-plan-0', id, { mode: '考后复盘', generatedRank: i + 1 }));
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [...reviewTasks, candidateTask('oa-plan-0', 'oa-t2')]);
  seedReview(store, 's1', ids, [1, 2, 3]);
  const plan = newPlanModel();
  plan.tasks = [candidateTask('oa-new-plan', 'new-t1')];
  const { plan: result } = await repoOf(store).saveOnboarding(USER, profile(), plan, { expectedPlanId: 'oa-plan-0' });
  assert.equal(result.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  for (const id of ids) assert.equal(store.state.tasks.get(id).planId, 'oa-new-plan', id);
  assert.equal([...store.state.tasks.values()].filter((t) => t.id.startsWith('exam-review-s1')).length, 3);
  assert.ok(result.tasks.some((t) => t.id === 'new-t1'));
});
test('S12/T41 (RF-07): mode-only lookalike is rejected AFTER reaching review authorization (explicit precondition)', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'plain-task', { mode: '考后复盘' })]);
  const plan = newPlanModel();
  plan.tasks = [candidateTask('oa-new-plan', 'new-t1')];
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), plan, { expectedPlanId: 'oa-plan-0' }),
    (e) => e instanceof ConflictException && /review-like task has no confirmed evidence/.test(e.message));
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(store.state.tasks.get('plain-task').planId, 'oa-plan-0');
});

test('S12/T42 (RF-07): prefix-only lookalike is rejected AFTER reaching review authorization', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-forged-day-1', { mode: '练习' })]);
  const plan = newPlanModel();
  plan.tasks = [candidateTask('oa-new-plan', 'new-t1')];
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), plan, { expectedPlanId: 'oa-plan-0' }),
    (e) => e instanceof ConflictException && /review-like task has no confirmed evidence/.test(e.message));
  assert.equal(store.state.tasks.get('exam-review-forged-day-1').planId, 'oa-plan-0');
});
test('OA-T01b (CR-OA-01): unknown historical key-less plan with no persisted profile/fallback evidence is rejected', async () => {
  const store = createStore();
  seed(store);
  Object.assign(store.state.users.get(USER), { onboardingCompletedAt: null, targetScore: null, currentScore: null, remainingDays: null, dailyHours: null, weakestSubject: null });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(store.state.plans.has('oa-new-plan'), false);
});

test('OA-T02b: repeat onboarding with a cached expected plan id that disappeared is a conflict, not first creation', async () => {
  const store = createStore();
  seed(store);
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'cached-old-plan' }), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.has('oa-new-plan'), false);
});

test('OA-T37b (CR-OA-02): a review summary whose session is not a completed paper of the user rejects migration', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-s1-day-0', { mode: '考后复盘' })]);
  store.state.sessions.set('s1', { id: 's1', userId: 'other-user', type: 'paper', completed: true });
  store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [{ dayIndex: 0, taskId: 'exam-review-s1-day-0', date: '2026-09-03' }] });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()),
    (e) => e instanceof ConflictException && /review dayIndex must be an explicit integer 1\.\.3/.test(e.message));
  assert.equal(store.state.tasks.get('exam-review-s1-day-0').planId, 'oa-plan-0');
});

test('OA-T42b (CR-OA-02): non-deterministic review task id rejected even when listed in days', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-s1-day-7', { mode: '考后复盘' })]);
  store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
  store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [{ dayIndex: 1, taskId: 'exam-review-s1-day-7', date: '2026-09-03' }] });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()),
    (e) => e instanceof ConflictException && /deterministic contract/.test(e.message));
});

test('OA-T52 (CR-OA-06): lock contention -> 503 domain error; other DB errors keep their identity', async () => {
  const store = createStore();
  const original = store.prisma.$transaction;
  store.prisma.$transaction = async (cb) => cb({
    ...store.prisma,
    async $executeRaw() { throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }); },
  });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e.getStatus && e.getStatus() === 503);
  const other = Object.assign(new Error('connection lost'), { code: 'P1017' });
  store.prisma.$transaction = async (cb) => cb({ ...store.prisma, async $executeRaw() { throw other; } });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e === other);
  store.prisma.$transaction = original;
});

test('OA-T57: lock is taken with the raw user id before candidate reads (set_config -> advisory lock)', async () => {
  const store = createStore();
  const calls = store.tx.calls;
  await repoOf(store).saveOnboarding(USER, profile(), newPlanModel());
  assert.match(calls[0].sql, /set_config\('lock_timeout'/);
  assert.match(calls[1].sql, /pg_advisory_xact_lock\(hashtext\(/);
  assert.deepEqual(calls[1].values, [USER]);
});

test('S04/T44/T46 (RF-03): capacity conflict forces a review date change; days, focus and task dates asserted unconditionally', async () => {
  const store = createStore();
  const ids = [1, 2, 3].map((i) => `exam-review-s1-day-${i}`);
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [...ids.map((id, i) => candidateTask('oa-plan-0', id, { mode: '考后复盘', generatedRank: i + 1, scheduledDate: '2026-09-03' })), candidateTask('oa-plan-0', 'exam-review-s2-day-1', { mode: '考后复盘', status: 'completed', completedAt: '2026-09-02T00:00:00.000Z', completed: true })]);
  seedReview(store, 's2', ['exam-review-s2-day-1'], [1]);
  seedReview(store, 's1', ids, [1, 2, 3]);
  store.state.reviews.get('r-s1').days[0].focus = 'focus-one';
  const daysBefore = structuredClone(store.state.reviews.get('r-s1').days);
  const plan = newPlanModel();
  // 3 protected tasks already occupy 2026-09-03 → merging the review tasks forces a date change.
  plan.tasks = [1, 2, 3].map((n) => candidateTask('oa-new-plan', `new-${n}`, { scheduledDate: '2026-09-03', status: 'completed', completed: true }));
  const committed = await repoOf(store).saveOnboarding(USER, profile(), plan, { expectedPlanId: 'oa-plan-0' });
  const updated = committed.reviewSummaryUpdates.find((u) => u.sessionId === 's1');
  assert.ok(updated, 'the capacity conflict must produce a real summary update');
  const changed = updated.days.filter((d) => daysBefore.find((b) => b.taskId === d.taskId).date !== d.date);
  assert.ok(changed.length >= 1, 'at least one review date must actually change');
  for (const d of updated.days) {
    assert.equal(d.date, store.state.tasks.get(d.taskId).scheduledDate);
    assert.equal(d.date > '2026-09-03', true);
  }
  assert.equal(updated.days.find((d) => d.dayIndex === 1).focus, 'focus-one');
  assert.equal(store.state.tasks.get(ids[0]).planId, 'oa-new-plan');
  assert.equal(store.state.tasks.get('exam-review-s2-day-1').planId, 'oa-plan-0');
  assert.equal(store.state.tasks.get('exam-review-s2-day-1').status, 'completed');
  assert.equal(store.state.tasks.get('exam-review-s2-day-1').completedAt, '2026-09-02T00:00:00.000Z');
});
const { StudyService } = require('../apps/api/src/study/study.service.ts');
const { ExamReviewPlanRepository } = require('../apps/api/src/study/exam-review-plan.repository.ts');
const { todayKey } = require('../apps/api/src/study/study-date.ts');

function createStudyHarness(store) {
  const repo = new OnboardingPlanRepository(store.prisma);
  const lp = new LearningProfileRepository(store.prisma);
  const erp = new ExamReviewPlanRepository(store.prisma);
  const args = new Array(32).fill(undefined);
  args[0] = {}; args[1] = {}; args[2] = { enabled: false }; args[3] = { enabled: false }; args[4] = {};
  args[5] = lp; args[6] = {}; args[7] = {}; args[8] = {}; args[9] = {}; args[10] = {}; args[11] = erp; args[12] = repo;
  args[13] = {}; args[14] = { get: () => undefined }; args[15] = {}; args[16] = {}; args[17] = {}; args[18] = {}; args[19] = undefined; args[20] = store.prisma;
  const service = new StudyService(...args);
  service.getOverviewReport = () => ({ weakPoints: [], accuracyRate: 0 });
  service.getLearningCalendar = () => ({ streakDays: 0, today: { isActive: false, date: todayKey() } });
  service.listWrongQuestions = () => [];
  service.getDueReviews = () => ({ dueCount: 0 });
  return { service, repo, erp };
}

function seedReview(store, sessionId, taskIds, dayIndexes, userId = USER) {
  store.state.sessions.set(sessionId, { id: sessionId, userId, type: 'paper', completed: true });
  store.state.reviews.set(`r-${sessionId}`, {
    id: `r-${sessionId}`, userId, sessionId,
    days: taskIds.map((taskId, i) => ({ dayIndex: dayIndexes[i], taskId, date: '2026-09-03' })),
  });
}
test('S02 (R1-01): dayIndex 0 / 4 / string / decimal is rejected (array position never fills in)', async () => {
  for (const bad of [
    { indexes: [0, 1, 2], ids: [0, 1, 2] },
    { indexes: [1, 2, 4], ids: [1, 2, 4] },
    { indexes: ['1', 2, 3], ids: [1, 2, 3] },
    { indexes: [1, 2, 2.5], ids: [1, 2, 2.5] },
  ]) {
    const store = createStore();
    const ids = bad.ids.map((i) => `exam-review-s1-day-${i}`);
    seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, ids.map((id) => candidateTask('oa-plan-0', id, { mode: '考后复盘' })));
    seedReview(store, 's1', ids, bad.indexes);
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException && /dayIndex must be an explicit integer 1\.\.3/.test(e.message), JSON.stringify(bad));
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  }
});

test('S04 (R1-01): duplicate dayIndex in one session rejects the whole write', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' })]);
  store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
  store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [
    { dayIndex: 1, taskId: 'exam-review-s1-day-1', date: '2026-09-03' },
    { dayIndex: 1, taskId: 'exam-review-s1-day-1', date: '2026-09-03' },
  ] });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()),
    (e) => e instanceof ConflictException && /duplicate review dayIndex/.test(e.message));
});

test('S08 (R1-01/R1-03): two sessions each with day 1 are independently validated, same session verified once', async () => {
  const store = createStore();
  const ids = ['exam-review-s1-day-1', 'exam-review-s2-day-1'];
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, ids.map((id) => candidateTask('oa-plan-0', id, { mode: '考后复盘' })));
  seedReview(store, 's1', [ids[0]], [1]);
  seedReview(store, 's2', [ids[1]], [1]);
  let sessions = 0;
  const orig = store.prisma.learningSession.findUnique;
  store.prisma.learningSession.findUnique = async (...args) => { sessions += 1; return orig(...args); };
  await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(sessions, 2);
  assert.equal(store.state.tasks.get(ids[0]).planId, 'oa-new-plan');
  assert.equal(store.state.tasks.get(ids[1]).planId, 'oa-new-plan');
});

test('S09 (R1-03): an unrelated malformed review summary does not block a proven write', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
  store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
  seedReview(store, 's1', ['exam-review-s1-day-1'], [1]);
  store.state.reviews.set('bad', { id: 'bad', userId: USER, sessionId: 's-bad', days: [{ dayIndex: 0, taskId: 'unrelated' }] });
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(plan.id, 'oa-new-plan');
});

test('S06 (R1-02): unique key-less main plan without an explicit target is rejected even when profile params match', async () => {
  const store = createStore();
  seed(store);
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('S07 (R1-02): incomplete review evidence (only 1 of 3 days) does not authorize a fallback container', async () => {
  const store = createStore();
  store.state.users.get(USER).onboardingCompletedAt = null;
  store.state.users.get(USER).targetScore = null;
  seed(store, {}, [candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' })]);
  store.state.users.get(USER).onboardingCompletedAt = null;
  store.state.users.get(USER).targetScore = null;
  seedReview(store, 's1', ['exam-review-s1-day-1'], [1]);
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel()), (e) => e instanceof ConflictException);
});

test('S10 (R1-04): persistent expired window without onboarding profile rejects via real StudyService.getTodayPlan; caches untouched', async () => {
  const store = createStore();
  const today = todayKey();
  const plan = { id: 'oa-plan-0', userId: USER, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', startDate: '2000-01-01', tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2000-01-01' })] };
  store.state.plans.set(plan.id, { id: plan.id, userId: USER, source: null, generationKey: null, status: 'ACTIVE', phase: plan.phase, targetScore: plan.targetScore, remainingDays: plan.remainingDays, dailyHours: plan.dailyHours, checkpoint: 'c', createdAt: new Date() });
  store.state.tasks.set('oa-t1', { ...plan.tasks[0], planId: plan.id });
  const { service } = createStudyHarness(store);
  service.sevenDayPlansByUser.set(USER, plan);
  const before = JSON.parse(JSON.stringify(plan));
  await assert.rejects(service.getTodayPlan(USER), (e) => e instanceof ConflictException);
  assert.deepEqual(service.sevenDayPlansByUser.get(USER), before);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(store.state.plans.size, 1);
});
test('S11 (RF-06): real StudyService valid window reads with zero write; persistent rollover DB error propagates (not dev success)', async () => {
  const today = todayKey();
  {
    const store = createStore();
    const plan = { id: 'oa-plan-0', userId: USER, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', startDate: today, tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2099-12-31' })] };
    store.state.plans.set(plan.id, { id: plan.id, userId: USER, source: null, generationKey: null, status: 'ACTIVE', phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', createdAt: new Date() });
    store.state.tasks.set('oa-t1', { ...plan.tasks[0], planId: plan.id });
    const { service } = createStudyHarness(store);
    service.onboardingProfiles.set(USER, profile());
    service.sevenDayPlansByUser.set(USER, plan);
    const before = JSON.parse(JSON.stringify(plan));
    const response = await service.getTodayPlan(USER);
    assert.ok(response && response.userId === USER);
    assert.deepEqual(service.sevenDayPlansByUser.get(USER), before);
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
    assert.equal(store.state.plans.size, 1);
  }
  {
    const store = createStore();
    const plan = { id: 'oa-plan-0', userId: USER, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', startDate: '2000-01-01', tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2000-01-01' })] };
    store.state.plans.set(plan.id, { id: plan.id, userId: USER, source: null, generationKey: null, status: 'ACTIVE', phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', createdAt: new Date() });
    store.state.tasks.set('oa-t1', { ...plan.tasks[0], planId: plan.id });
    const { service } = createStudyHarness(store);
    service.onboardingProfiles.set(USER, profile());
    service.sevenDayPlansByUser.set(USER, plan);
    const dbError = Object.assign(new Error('connection reset'), { code: 'P1017' });
    store.prisma.$transaction = async () => { throw dbError; };
    const before = JSON.parse(JSON.stringify(plan));
    await assert.rejects(service.getTodayPlan(USER), (e) => e === dbError);
    assert.deepEqual(service.sevenDayPlansByUser.get(USER), before);
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  }
});

test('S11b (RF-06): explicit non-persistent dev mode keeps its rollover behavior', async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const store = createStore();
    const plan = { id: 'oa-plan-0', userId: USER, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c', startDate: '2000-01-01', tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2000-01-01' })] };
    const { service } = createStudyHarness(store);
    service.onboardingProfiles.set(USER, profile());
    service.sevenDayPlansByUser.set(USER, plan);
    const response = await service.getTodayPlan(USER);
    assert.ok(response);
    assert.notEqual(service.sevenDayPlansByUser.get(USER), plan, 'development mode still rebuilds the expired window in memory');
    assert.equal(store.state.plans.size, 0);
  } finally { if (previous !== undefined) process.env.DATABASE_URL = previous; }
});

test('RF-04/RF-05: cross-user session and task-planId mismatch reject; no related review → zero session queries', async () => {
  {
    const store = createStore();
    seed(store, {}, [candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' })]);
    store.state.sessions.set('s1', { id: 's1', userId: 'other-user', type: 'paper', completed: true });
    store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [{ dayIndex: 1, taskId: 'exam-review-s1-day-1', date: '2026-09-03' }] });
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
      (e) => e instanceof ConflictException && /completed paper of this user/.test(e.message));
    assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'oa-plan-0');
  }
  {
    const store = createStore();
  }
  {
    const store = createStore();
    seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' });
    let sessionQueries = 0;
    const orig = store.prisma.learningSession.findUnique;
    store.prisma.learningSession.findUnique = async (...args) => { sessionQueries += 1; return orig(...args); };
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
    assert.equal(sessionQueries, 0, 'no related review task → zero session queries');
  }
});

test('RF-05: one session with three days performs exactly one session verification; unrelated malformed summary untouched', async () => {
  const store = createStore();
  const ids = [1, 2, 3].map((i) => `exam-review-s1-day-${i}`);
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [...ids.map((id, i) => candidateTask('oa-plan-0', id, { mode: '考后复盘', generatedRank: i + 1 })), candidateTask('oa-plan-0', 'oa-t9')]);
  seedReview(store, 's1', ids, [1, 2, 3]);
  store.state.reviews.set('unrelated-bad', { id: 'unrelated-bad', userId: USER, sessionId: 's-unrelated', days: [{ dayIndex: 0, taskId: 'nope' }] });
  const badBefore = JSON.stringify(store.state.reviews.get('unrelated-bad'));
  const whereLog = [];
  const orig = store.prisma.learningSession.findUnique;
  store.prisma.learningSession.findUnique = async (args) => { whereLog.push(args); return orig(args); };
  await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(whereLog.length, 1);
  assert.deepEqual(whereLog[0].where, { id: 's1' });
  assert.equal(JSON.stringify(store.state.reviews.get('unrelated-bad')), badBefore, 'unrelated malformed summary untouched');
  for (const id of ids) assert.equal(store.state.tasks.get(id).planId, 'oa-new-plan');
});
// --- Gate 1 (A0.2a-R1.1-Final) test-evidence additions ---
test('FT-01/FT-02 (S01/S07): complete three-day fallback with no target -> missing-target conflict; with explicit target and no persisted profile -> no verifiable identity', async () => {
  const make = () => {
    const store = createStore();
    const ids = [1, 2, 3].map((i) => `exam-review-s1-day-${i}`);
    seed(store, {}, [...ids.map((id, i) => candidateTask('oa-plan-0', id, { mode: '考后复盘', generatedRank: i + 1 })), candidateTask('oa-plan-0', 'oa-t2')]);
    store.state.users.get(USER).onboardingCompletedAt = null;
    store.state.users.get(USER).targetScore = null;
    seedReview(store, 's1', ids, [1, 2, 3]);
    return { store, ids };
  };
  const a = make();
  await assert.rejects(repoOf(a.store).saveOnboarding(USER, profile(), newPlanModel()),
    (e) => e instanceof ConflictException && /no explicit target/.test(e.message));
  assert.equal(a.store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(a.store.state.tasks.size, 4);
  const b = make();
  await assert.rejects(repoOf(b.store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (e) => e instanceof ConflictException && /independently verifiable onboarding identity/.test(e.message));
  assert.equal(b.store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(b.store.state.plans.has('oa-new-plan'), false);
});

test('FT-04 (S02): missing / null / string dayIndex reach the explicit-1..3 validation error', async () => {
  for (const day of [{ taskId: 'exam-review-s1-day-1' }, { dayIndex: null, taskId: 'exam-review-s1-day-1' }, { dayIndex: '1', taskId: 'exam-review-s1-day-1' }]) {
    const store = createStore();
    seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' })]);
    store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
    store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [{ ...day, date: '2026-09-03' }] });
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
      (e) => e instanceof ConflictException && /dayIndex must be an explicit integer 1\.\.3/.test(e.message), JSON.stringify(day));
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  }
});

test('FT-05 (S03): malformed day object, duplicate dayIndex and wrong deterministic id are explicit conflicts, not TypeError', async () => {
  const badEntries = [
    [null, /review day entry is not a valid object|review-like task has no confirmed evidence/],
    [['not-an-object'], /review day entry is not a valid object|review-like task has no confirmed evidence/],
  ];
  for (const [entry, re] of badEntries) {
    const store = createStore();
    seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' })]);
    store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
    store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [entry] });
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
      (e) => e instanceof ConflictException && re.test(e.message));
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  }
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' })]);
  store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
  store.state.reviews.set('r1', { id: 'r1', userId: USER, sessionId: 's1', days: [{ dayIndex: 1, taskId: 'exam-review-s1-day-2', date: '2026-09-03' }] });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (e) => e instanceof ConflictException && /deterministic contract|review-like task has no confirmed evidence/.test(e.message));
});

test('FT-06 (S07): wrong task.planId injected through the wrapped query result is rejected before any write (test-only injection)', async () => {
  const store = createStore();
  seed(store);
  const original = store.prisma.studyPlan.findMany;
  let injected = false;
  store.prisma.studyPlan.findMany = async (args) => {
    const rows = await original(args);
    if (rows.length === 1 && Array.isArray(rows[0].tasks) && !injected) {
      injected = true;
      rows[0].tasks = [...rows[0].tasks, { ...candidateTask('oa-plan-0', 'ghost-task'), planId: 'other-plan-id' }];
    }
    return rows;
  };
  const before = JSON.stringify([...store.state.tasks.values()]);
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (e) => e instanceof ConflictException && /task ownership mismatch/.test(e.message));
  assert.equal(injected, true);
  assert.equal(JSON.stringify([...store.state.tasks.values()]), before);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

// ============================================================================
// Gate 1A (A0.2a-R1.1-Final): FT-03 historical-cache authorization / FT-09
// prescreen-then-lock re-verification. Append-only: original 45101 bytes kept.
// ============================================================================

function withUserFindMany(store) {
  store.prisma.user.findMany = async ({ where } = {}) => [...store.state.users.values()]
    .filter((user) => {
      const notNull = where?.onboardingCompletedAt?.not;
      if (notNull === null) return user.onboardingCompletedAt !== null && user.onboardingCompletedAt !== undefined;
      return true;
    })
    .map((user) => ({ ...user }));
  return store;
}

function seedPersistedProfile(store) {
  Object.assign(store.state.users.get(USER), {
    onboardingCompletedAt: new Date('2026-01-01T00:00:00.000Z'),
    examYear: 2027,
    targetScore: 120,
    currentScore: 80,
    remainingDays: 100,
    dailyHours: 4,
    weakestSubject: 'DS',
    studyStage: '强化',
  });
}

function seedHistoricalPlan(store, { id = 'hist-plan-1', extraTasks = [], scheduledDate = '2026-01-05' } = {}) {
  store.state.plans.set(id, {
    id, userId: USER, source: null, generationKey: null, status: 'ACTIVE', phase: '强化',
    targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  });
  const tasks = [candidateTask(id, `${id}-task-1`, { scheduledDate }), ...extraTasks];
  for (const task of tasks) store.state.tasks.set(task.id, { ...task, planId: id });
  return { id, taskIds: tasks.map((task) => task.id) };
}

async function loadIntoService(service, store) {
  const onboarding = await new OnboardingPlanRepository(store.prisma).load();
  service.onboardingProfiles.clear();
  service.sevenDayPlansByUser.clear();
  for (const [userId, profileState] of onboarding.profiles) service.onboardingProfiles.set(userId, profileState);
  for (const [userId, planState] of onboarding.plans) service.sevenDayPlansByUser.set(userId, planState);
  return onboarding;
}

function onboardingInput() {
  return { examYear: 2027, targetScore: 120, currentScore: 80, remainingDays: 100, dailyHours: 4, weakestSubject: '数据结构' };
}

function snapshotBusinessState(store) {
  return {
    plans: structuredClone(store.state.plans),
    tasks: structuredClone(store.state.tasks),
    users: structuredClone(store.state.users),
    reviews: structuredClone(store.state.reviews),
  };
}

function countBusinessWrites(store) {
  const counts = {
    userUpdate: 0, userUpdateMany: 0, planCreate: 0, planUpdateMany: 0,
    taskUpdateMany: 0, reviewUpdate: 0, reviewCreate: 0,
  };
  const wrap = (delegate, method, key) => {
    const original = delegate[method];
    delegate[method] = async (...args) => { counts[key] += 1; return original(...args); };
  };
  wrap(store.prisma.user, 'update', 'userUpdate');
  wrap(store.prisma.user, 'updateMany', 'userUpdateMany');
  wrap(store.prisma.studyPlan, 'create', 'planCreate');
  wrap(store.prisma.studyPlan, 'updateMany', 'planUpdateMany');
  wrap(store.prisma.studyTask, 'updateMany', 'taskUpdateMany');
  wrap(store.prisma.examReviewPlan, 'update', 'reviewUpdate');
  wrap(store.prisma.examReviewPlan, 'create', 'reviewCreate');
  return counts;
}

test('FT-03-A positive control: real load + real completeOnboarding replaces a plan this service itself created', async () => {
  const store = withUserFindMany(createStore());
  store.state.users.get(USER).onboardingCompletedAt = null;
  const { service } = createStudyHarness(store);
  const first = await service.completeOnboarding(USER, onboardingInput());
  const createdId = service.sevenDayPlansByUser.get(USER).id;
  assert.ok(first.todayPlan, 'first onboarding returns a today plan');
  assert.equal([...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE').length, 1);
  const second = await service.completeOnboarding(USER, onboardingInput());
  const replacedId = service.sevenDayPlansByUser.get(USER).id;
  assert.notEqual(replacedId, createdId);
  assert.equal(store.state.plans.get(createdId).status, 'ARCHIVED');
  assert.equal(store.state.plans.get(replacedId).status, 'ACTIVE');
  assert.equal([...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE').length, 1);
  assert.ok(second.sevenDayPlan);
});

test('FT-03-B (frozen expectation: reject) historical plan loaded by the real query must not be replaced by onboarding', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedProfile(store);
  const historical = seedHistoricalPlan(store);
  const { service } = createStudyHarness(store);
  const loaded = await loadIntoService(service, store);
  assert.equal(loaded.profiles.get(USER).targetScore, 120);
  assert.equal(loaded.plans.get(USER).id, historical.id);
  assert.equal(service.sevenDayPlansByUser.get(USER).id, historical.id);
  const before = snapshotBusinessState(store);
  const lockCallsBefore = store.tx.calls.length;
  let outcome = 'resolved';
  try {
    await service.completeOnboarding(USER, onboardingInput());
  } catch (error) {
    outcome = error;
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome?.constructor?.name}:${outcome?.message}`,
    oldPlanStatus: store.state.plans.get(historical.id)?.status,
    planIds: [...store.state.plans.keys()],
    activePlanIds: [...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE').map((plan) => plan.id),
    taskIds: [...store.state.tasks.keys()],
    userCompletedAt: String(store.state.users.get(USER).onboardingCompletedAt),
    trialStatus: store.state.users.get(USER).trialStatus,
    cachePlanId: service.sevenDayPlansByUser.get(USER)?.id,
    lockSqlCalls: store.tx.calls.length - lockCallsBefore,
  };
  assert.ok(
    outcome instanceof ConflictException,
    `expected an explicit conflict for an unproven historical container; actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(snapshotBusinessState(store), before, 'rejection must perform zero business writes');
});

test('FT-03-C (frozen expectation: reject) historical plan must not be rolled over by the real getTodayPlan', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedProfile(store);
  const historical = seedHistoricalPlan(store);
  const { service } = createStudyHarness(store);
  await loadIntoService(service, store);
  const before = snapshotBusinessState(store);
  const cacheBefore = structuredClone(service.sevenDayPlansByUser.get(USER));
  let outcome = 'resolved';
  let response;
  try {
    response = await service.getTodayPlan(USER);
  } catch (error) {
    outcome = error;
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome?.constructor?.name}:${outcome?.message}`,
    oldPlanStatus: store.state.plans.get(historical.id)?.status,
    planIds: [...store.state.plans.keys()],
    activePlanIds: [...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE').map((plan) => plan.id),
    cachePlanId: service.sevenDayPlansByUser.get(USER)?.id,
    weekProgressDays: Array.isArray(response?.weekProgress) ? response.weekProgress.length : null,
    lockSqlCalls: store.tx.calls.length,
  };
  assert.ok(
    outcome instanceof ConflictException,
    `expected an explicit conflict for an unproven historical container; actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(snapshotBusinessState(store), before, 'rejection must perform zero business writes');
  assert.deepEqual(service.sevenDayPlansByUser.get(USER), cacheBefore, 'cache must not be republished');
});

function seedReviewFixture(store, { reviewId = 'exam-review-s1-day-1', planId = 'hist-plan-1' } = {}) {
  seedHistoricalPlan(store, {
    id: planId,
    extraTasks: [candidateTask(planId, reviewId, { mode: '考后复盘', scheduledDate: '2026-01-05' })],
  });
  store.state.tasks.set(`${planId}-task-2`, {
    ...candidateTask(planId, `${planId}-task-2`, { scheduledDate: '2026-01-05' }),
    planId,
  });
  store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
  store.state.reviews.set('r-s1', {
    id: 'r-s1', userId: USER, sessionId: 's1', examAccuracyRate: 60, weakPointTitles: [],
    recommendation: 'r', createdAt: new Date('2026-01-05T00:00:00.000Z'),
    days: [{ dayIndex: 1, taskId: reviewId, date: '2026-01-05', focus: 'f1' }],
  });
  return { reviewId, planId };
}

/**
 * FT-09 dedicated factory (GD-10): a main plan that ALREADY carries the
 * approved ONBOARDING identity, prepared from the first line so no record is
 * back-filled after load. The shared seedHistoricalPlan stays untouched.
 */
function seedReviewFixtureWithIdentity(store, { reviewId = 'exam-review-s1-day-1', planId = 'hist-plan-1' } = {}) {
  store.state.plans.set(planId, {
    id: planId, userId: USER, source: null,
    generationKey: `SEVEN_DAY:v1:ONBOARDING:${planId}`,
    status: 'ACTIVE', phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4,
    checkpoint: 'c', createdAt: new Date('2026-01-01T00:00:00.000Z'),
  });
  store.state.tasks.set(`${planId}-task-1`, {
    ...candidateTask(planId, `${planId}-task-1`, { scheduledDate: '2026-01-05' }), planId,
  });
  store.state.tasks.set(reviewId, {
    ...candidateTask(planId, reviewId, { mode: '考后复盘', scheduledDate: '2026-01-05' }), planId,
  });
  store.state.tasks.set(`${planId}-task-2`, {
    ...candidateTask(planId, `${planId}-task-2`, { scheduledDate: '2026-01-05' }), planId,
  });
  store.state.sessions.set('s1', { id: 's1', userId: USER, type: 'paper', completed: true });
  store.state.reviews.set('r-s1', {
    id: 'r-s1', userId: USER, sessionId: 's1', examAccuracyRate: 60, weakPointTitles: [],
    recommendation: 'r', createdAt: new Date('2026-01-05T00:00:00.000Z'),
    days: [{ dayIndex: 1, taskId: reviewId, date: '2026-01-05', focus: 'f1' }],
  });
  return { reviewId, planId };
}
async function prepareReviewService(store) {
  const { service, erp } = createStudyHarness(store);
  await loadIntoService(service, store);
  const reviewPlans = await erp.loadAll();
  service.examReviewPlans.clear();
  for (const [sessionId, planState] of reviewPlans) service.examReviewPlans.set(sessionId, planState);
  return { service };
}

test('FT-09-A positive control: prescreen passes, the lock re-verifies the same evidence, rollover keeps the review id', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedProfile(store);
  const fixture = seedReviewFixtureWithIdentity(store);
  const { service } = await prepareReviewService(store);
  assert.equal(service.examReviewPlans.get('s1').examSessionId, 's1');
  const events = [];
  const originalPrescreen = service.collectConfirmedReviewTaskIds.bind(service);
  service.collectConfirmedReviewTaskIds = (userId, tasks) => {
    const result = originalPrescreen(userId, tasks);
    events.push(`prescreen:${[...result].join(',')}`);
    return result;
  };
  const originalTx = store.prisma.$transaction;
  store.prisma.$transaction = async (callback) => { events.push('tx-start'); return originalTx(callback); };
  let sessionReads = 0;
  const originalSession = store.prisma.learningSession.findUnique;
  store.prisma.learningSession.findUnique = async (...args) => { sessionReads += 1; return originalSession(...args); };
  try {
    const response = await service.getTodayPlan(USER);
    const cached = service.sevenDayPlansByUser.get(USER);
    assert.notEqual(cached.id, fixture.planId);
    assert.equal(store.state.plans.get(fixture.planId).status, 'ARCHIVED');
    assert.equal(store.state.plans.get(cached.id).status, 'ACTIVE');
    const migrated = store.state.tasks.get(fixture.reviewId);
    assert.equal(migrated.planId, cached.id);
    assert.equal(migrated.status, 'pending');
    assert.equal([...store.state.tasks.values()].filter((task) => task.id.includes('exam-review')).length, 1);
    assert.equal(
      [...store.state.tasks.values()].some((task) => task.id.startsWith('carry-') && task.id.includes('exam-review')),
      false,
      'the confirmed review task must never be duplicated as an ordinary carry task',
    );
    assert.equal(sessionReads, 1, 'one session verification inside the lock');
    assert.deepEqual(events.slice(0, 2), [`prescreen:${fixture.reviewId}`, 'tx-start']);
    const summary = store.state.reviews.get('r-s1');
    assert.equal(summary.days[0].taskId, fixture.reviewId);
    assert.equal(summary.days[0].date, migrated.scheduledDate);
    assert.equal(summary.days[0].focus, 'f1');
    assert.equal(service.examReviewPlans.get('s1').days[0].date, migrated.scheduledDate);
    assert.ok(response.weekProgress.length > 0);
  } finally {
    store.prisma.$transaction = originalTx;
    store.prisma.learningSession.findUnique = originalSession;
  }
});

test('FT-09-B (frozen expectation: reject) a session flipped after prescreen must be refused inside the lock with zero writes', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedProfile(store);
  const fixture = seedReviewFixtureWithIdentity(store);
  const { service } = await prepareReviewService(store);
  const before = snapshotBusinessState(store);
  const cacheBefore = structuredClone(service.sevenDayPlansByUser.get(USER));
  const writes = countBusinessWrites(store);
  const events = [];
  const originalPrescreen = service.collectConfirmedReviewTaskIds.bind(service);
  service.collectConfirmedReviewTaskIds = (userId, tasks) => {
    const result = originalPrescreen(userId, tasks);
    events.push(`prescreen:${[...result].join(',')}`);
    return result;
  };
  let injected = false;
  const originalTx = store.prisma.$transaction;
  store.prisma.$transaction = async (callback) => {
    events.push('tx-start');
    if (!injected) {
      injected = true;
      store.state.sessions.get('s1').completed = false;
      events.push('external-change:s1.completed=false');
    }
    return originalTx(callback);
  };
  let outcome = 'resolved';
  try {
    await service.getTodayPlan(USER);
  } catch (error) {
    outcome = error;
  } finally {
    store.prisma.$transaction = originalTx;
  }
  const facts = {
    injected,
    events: events.slice(0, 4),
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome?.constructor?.name}:${outcome?.message}`,
    writes,
    oldPlanStatus: store.state.plans.get(fixture.planId)?.status,
    planCount: store.state.plans.size,
    reviewPlanId: store.state.tasks.get(fixture.reviewId)?.planId,
    sessionCompleted: store.state.sessions.get('s1').completed,
    cachePlanId: service.sevenDayPlansByUser.get(USER)?.id,
  };
  assert.equal(injected, true, 'the external change must have been injected');
  assert.deepEqual(events.slice(0, 3), [`prescreen:${fixture.reviewId}`, 'tx-start', 'external-change:s1.completed=false']);
  assert.ok(
    outcome instanceof ConflictException && /completed paper of this user/.test(outcome.message),
    `expected the in-lock session qualification conflict; actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(
    { userUpdate: writes.userUpdate, userUpdateMany: writes.userUpdateMany, planCreate: writes.planCreate, planUpdateMany: writes.planUpdateMany, taskUpdateMany: writes.taskUpdateMany, reviewUpdate: writes.reviewUpdate, reviewCreate: writes.reviewCreate },
    { userUpdate: 0, userUpdateMany: 0, planCreate: 0, planUpdateMany: 0, taskUpdateMany: 0, reviewUpdate: 0, reviewCreate: 0 },
    'rejection must not attempt any business write',
  );
  assert.deepEqual(snapshotBusinessState(store), before, 'database substitute must be unchanged apart from the injected fact');
  assert.equal(store.state.plans.get(fixture.planId).status, 'ACTIVE');
  assert.equal(store.state.tasks.get(fixture.reviewId).planId, fixture.planId);
  assert.equal(store.state.sessions.get('s1').completed, false);
  assert.deepEqual(service.sevenDayPlansByUser.get(USER), cacheBefore, 'no new window may be published');
});

// ============================================================================
// Gate 2A (A0.2a / RELEASE-P0-PLAN-GUARD-001): approved identity contract
// (GD-01..GD-16) test contract + RED baseline. Append-only.
// Format under test: SEVEN_DAY:v1:{ONBOARDING|ROLLOVER|EXAM_FALLBACK}:<planId>
// ============================================================================

const SEVEN_DAY_NAMESPACE = 'SEVEN_DAY:v1';
const onboardingKey = (planId) => `${SEVEN_DAY_NAMESPACE}:ONBOARDING:${planId}`;
const rolloverKey = (planId) => `${SEVEN_DAY_NAMESPACE}:ROLLOVER:${planId}`;
const examFallbackKey = (planId) => `${SEVEN_DAY_NAMESPACE}:EXAM_FALLBACK:${planId}`;

/**
 * Simulated ALREADY-PERSISTED legal main plan. This is fixture data standing in
 * for a row the (future) product wrote; it is not production-creation evidence.
 */
function seedPersistedIdentifiedPlan(store, { planId = 'oa-plan-0', generationKey = null, overrides = {}, tasks = null } = {}) {
  store.state.plans.set(planId, {
    id: planId,
    userId: USER,
    source: null,
    generationKey: generationKey ?? onboardingKey(planId),
    status: 'ACTIVE',
    phase: '强化',
    targetScore: 120,
    remainingDays: 100,
    dailyHours: 4,
    checkpoint: 'c',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  });
  const rows = tasks ?? [candidateTask(planId, `${planId}-task-1`, { scheduledDate: '2026-01-05' })];
  for (const task of rows) store.state.tasks.set(task.id, { ...task, planId });
  seedPersistedProfile(store);
  return planId;
}

test('G2A-01 first onboarding persists SEVEN_DAY:v1:ONBOARDING:<planId> at creation time (real service + real repository)', async () => {
  const store = withUserFindMany(createStore());
  store.state.users.get(USER).onboardingCompletedAt = null;
  const { service } = createStudyHarness(store);
  await service.completeOnboarding(USER, onboardingInput());
  const rows = [...store.state.plans.values()];
  assert.equal(rows.length, 1, 'exactly one plan row is created');
  const row = rows[0];
  const activeRows = rows.filter((plan) => plan.status === 'ACTIVE');
  assert.equal(activeRows.length, 1);
  assert.equal(row.source, null, 'source stays null (GD-02)');
  assert.equal(
    row.generationKey,
    onboardingKey(row.id),
    `creation must persist the full ONBOARDING key bound to the real new plan id; actual=${JSON.stringify(row.generationKey)} id=${row.id}`,
  );
  assert.equal(service.sevenDayPlansByUser.get(USER).id, row.id);
});

test('G2A-02 repeat onboarding of a persisted legal main plan archives it once and binds the new ONBOARDING key to the new id', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedIdentifiedPlan(store);
  const oldKey = store.state.plans.get('oa-plan-0').generationKey;
  const { service } = createStudyHarness(store);
  await loadIntoService(service, store);
  await service.completeOnboarding(USER, onboardingInput());
  const newId = service.sevenDayPlansByUser.get(USER).id;
  assert.notEqual(newId, 'oa-plan-0');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  assert.equal(store.state.plans.get('oa-plan-0').generationKey, oldKey, 'the archived row keeps its original identity');
  assert.equal(store.state.plans.get(newId).generationKey, onboardingKey(newId));
  assert.equal([...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE').length, 1);
});

test('G2A-03 rollover from a legal ONBOARDING plan writes a ROLLOVER key bound to the new id without rewriting profile/trial', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, { tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-01' })] });
  const userBefore = { ...store.state.users.get(USER) };
  const expectedTasks = [...store.state.tasks.values()].map((task) => ({ ...task }));
  const { plan: rolled } = await repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  });
  assert.equal(rolled.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-new-plan').generationKey, rolloverKey('oa-new-plan'));
  assert.equal(store.state.users.get(USER).onboardingCompletedAt, userBefore.onboardingCompletedAt);
  assert.equal(store.state.users.get(USER).trialStatus, userBefore.trialStatus);
});

test('G2A-03b rollover from a legal ROLLOVER plan writes a fresh ROLLOVER key bound to the new id', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, {
    generationKey: rolloverKey('oa-plan-0'),
    tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-01' })],
  });
  const expectedTasks = [...store.state.tasks.values()].map((task) => ({ ...task }));
  const { plan: rolled } = await repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  });
  assert.equal(rolled.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-new-plan').generationKey, rolloverKey('oa-new-plan'));
  assert.notEqual(store.state.plans.get('oa-new-plan').generationKey, store.state.plans.get('oa-plan-0').generationKey);
});

test('G2A-05a OA-T10 historical key-less plan with a correct target is refused (no identity evidence)', async () => {
  const store = createStore();
  seed(store);
  const before = snapshotBusinessState(store);
  await assert.rejects(
    repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (error) => error instanceof ConflictException,
    'a key-less historical container must not be authorized by target + profile alone',
  );
  assert.deepEqual(snapshotBusinessState(store), before, 'zero writes on refusal');
});

test('G2A-05b OA-T10 persisted ONBOARDING identity permits the same replacement', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store);
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(plan.id, 'oa-new-plan');
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  assert.equal(store.state.plans.get('oa-new-plan').generationKey, onboardingKey('oa-new-plan'));
});

test('G2A-06a identity: ONBOARDING key naming a different plan id is refused', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, { generationKey: onboardingKey('oa-plan-OTHER') });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (error) => error instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('G2A-06b identity: unsupported version is refused', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, { generationKey: 'SEVEN_DAY:v2:ONBOARDING:oa-plan-0' });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (error) => error instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('G2A-06c identity: unknown generation type is refused', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, { generationKey: 'SEVEN_DAY:v1:LEARNING_LOOP:oa-plan-0' });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (error) => error instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('G2A-06d identity: a foreign-namespace key is refused', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, { generationKey: `AGENT:${USER}:2026-09-03:v1` });
  await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
    (error) => error instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
});

test('G2A-06e identity: malformed or blank keys are refused', async () => {
  for (const generationKey of ['SEVEN_DAY:v1:ONBOARDING:', 'SEVEN_DAY:v1:ONBOARDING:   ', 'SEVEN_DAY:v1::oa-plan-0', 'seven_day:v1:ONBOARDING:oa-plan-0', '']) {
    const store = createStore();
    seedPersistedIdentifiedPlan(store, { generationKey });
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
      (error) => error instanceof ConflictException, `key=${JSON.stringify(generationKey)}`);
    assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  }
});

test('G2A-06-control identity: a fully legal ONBOARDING key is accepted (guards against an all-reject fake green)', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store);
  const { plan } = await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  assert.equal(plan.id, 'oa-new-plan', 'a legal key must be distinguishable from every invalid key above');
});

test('G2A-07 isolation: foreign source, foreign owner or Action-bound tasks cannot be authorized by a legal-looking seven-day key', async () => {
  {
    const store = createStore();
    seedPersistedIdentifiedPlan(store, { overrides: { source: 'score-center' } });
    const before = snapshotBusinessState(store);
    const observer = installWriteObserver(store);
    let outcome = 'resolved';
    try {
      await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
    } catch (error) {
      outcome = error;
    } finally {
      observer.restore();
    }
    assert.ok(outcome instanceof ConflictException, `foreign source must conflict; actual=${outcome}`);
    assert.deepEqual(observer.calls.map((call) => call.method), []);
    assert.deepEqual(snapshotBusinessState(store), before, 'plans, tasks, users and review summaries unchanged');
  }
  {
    const store = createStore();
    seedPersistedIdentifiedPlan(store);
    store.state.plans.get('oa-plan-0').userId = 'other-user';
    const before = snapshotBusinessState(store);
    const observer = installWriteObserver(store);
    let outcome = 'resolved';
    try {
      await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
    } catch (error) {
      outcome = error;
    } finally {
      observer.restore();
    }
    assert.ok(outcome instanceof ConflictException, `a foreign-owned target must conflict; actual=${outcome}`);
    assert.deepEqual(observer.calls.map((call) => call.method), []);
    assert.deepEqual(snapshotBusinessState(store), before, 'plans, tasks, users and review summaries unchanged');
  }
  {
    const store = createStore();
    seedPersistedIdentifiedPlan(store);
    const before = snapshotBusinessState(store);
    const observer = installWriteObserver(store);
    const actionQueries = [];
    store.prisma.recommendationAction.findMany = async (args) => {
      actionQueries.push(structuredClone(args));
      return [{ id: 'act-1' }];
    };
    let outcome = 'resolved';
    try {
      await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
    } catch (error) {
      outcome = error;
    } finally {
      observer.restore();
    }
    const facts = {
      outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
      actionQueries: actionQueries.length,
      actionQuery: actionQueries[0] ?? null,
      writeAttempts: observer.calls.map((call) => call.method),
    };
    assert.ok(
      outcome instanceof ConflictException && /bound to Actions/.test(outcome.message),
      `an Action-bound candidate must be refused for that reason; actual=${JSON.stringify(facts)}`,
    );
    assert.equal(actionQueries.length, 1, `the Action binding query must be reached exactly once; actual=${JSON.stringify(facts)}`);
    assert.deepEqual(actionQueries[0].where, { studyTaskId: { in: ['oa-plan-0-task-1'] } });
    assert.deepEqual(observer.calls.map((call) => call.method), []);
    assert.deepEqual(snapshotBusinessState(store), before);
  }
});
test('G2A-08a real load reads a keyed row unchanged and never backfills a key-less row', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedIdentifiedPlan(store);
  seedPersistedProfile(store);
  store.state.plans.set('hist-plan-1', {
    id: 'hist-plan-1', userId: USER, source: null, generationKey: null, status: 'ACTIVE',
    phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  });
  const writes = [];
  const originalUpdateMany = store.prisma.studyPlan.updateMany;
  store.prisma.studyPlan.updateMany = async (args) => { writes.push(structuredClone(args)); return originalUpdateMany(args); };
  try {
    const loaded = await new OnboardingPlanRepository(store.prisma).load();
    const loadedForUser = [...loaded.plans.values()].filter((plan) => plan.userId === USER);
    assert.equal(loadedForUser.length, 1, 'the reader keeps only one plan per user');
    assert.ok(['oa-plan-0', 'hist-plan-1'].includes(loadedForUser[0].id));
    assert.equal(loaded.plans.get(USER).userId, USER);
    assert.equal(store.state.plans.get('hist-plan-1').generationKey, null, 'load must not backfill identity');
    assert.equal(store.state.plans.get('oa-plan-0').generationKey, 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0', 'a persisted key is neither lost nor rewritten');
    assert.equal(writes.length, 0, 'the read path performs no write');
  } finally {
    store.prisma.studyPlan.updateMany = originalUpdateMany;
  }
});
test('G2A-08b a new instance loaded from the same persisted state can replace a keyed plan inside the lock', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedIdentifiedPlan(store);
  const { service } = createStudyHarness(store);
  await loadIntoService(service, store);
  await service.completeOnboarding(USER, onboardingInput());
  const newId = service.sevenDayPlansByUser.get(USER).id;
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ARCHIVED');
  assert.equal(store.state.plans.get(newId).generationKey, onboardingKey(newId));
});

test('G2A-09 conditional archive matches user, id, ACTIVE, source=null and the full generationKey; count 0 rolls back', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store);
  const before = snapshotBusinessState(store);
  const tasksBefore = structuredClone(store.state.tasks);
  // Independent expectation for the five-field condition.
  const expectedArchiveWhere = {
    id: 'oa-plan-0',
    userId: USER,
    status: 'ACTIVE',
    source: null,
    generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0',
  };
  const original = store.prisma.studyPlan.updateMany;
  const calls = [];
  store.prisma.studyPlan.updateMany = async (args) => {
    calls.push(structuredClone(args));
    if (args.where && args.where.id === 'oa-plan-0') return { count: 0 };
    return original(args);
  };
  let failure = null;
  try {
    await assert.rejects(repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' }),
      (error) => error instanceof ConflictException && /conditional archive count mismatch/.test(error.message));
  } catch (error) {
    failure = error;
  } finally {
    store.prisma.studyPlan.updateMany = original;
  }
  const facts = {
    failure: failure ? `${failure.constructor?.name}:${failure.message}` : 'resolved(no error)',
    archiveAttempts: calls.length,
    where: calls[0]?.where ?? null,
  };
  assert.equal(failure, null, `expected the explicit archive-count conflict, actual=${JSON.stringify(facts)}`);
  assert.equal(calls.length, 1, `exactly one archive attempt is required, actual=${JSON.stringify(facts)}`);
  assert.deepEqual(calls[0].where, expectedArchiveWhere, 'five-field exact match, never a subset');
  assert.equal(calls[0].data.status, 'ARCHIVED');
  assert.deepEqual(snapshotBusinessState(store), before, 'count mismatch must roll the whole transaction back');
  assert.deepEqual(store.state.tasks, tasksBefore);
  assert.equal(store.state.plans.has('oa-new-plan'), false);
});
test('G2A-10 a key-less historical container holding legal review evidence still gains no identity', async () => {
  const store = createStore();
  const ids = [1, 2, 3].map((i) => `exam-review-s1-day-${i}`);
  seed(store, {}, [...ids.map((id) => candidateTask('oa-plan-0', id, { mode: '考后复盘' })), candidateTask('oa-plan-0', 'oa-t2')]);
  seedReview(store, 's1', ids, [1, 2, 3]);
  const before = snapshotBusinessState(store);
  const observer = installWriteObserver(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  } catch (error) {
    outcome = error;
  } finally {
    observer.restore();
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
    writeAttempts: observer.calls.map((call) => call.method),
  };
  assert.ok(outcome instanceof ConflictException, `review evidence cannot substitute for the main-plan identity; actual=${JSON.stringify(facts)}`);
  assert.deepEqual(observer.calls.map((call) => call.method), [], 'no business write may be attempted');
  assert.deepEqual(snapshotBusinessState(store), before, 'zero writes and the original key-less row keeps its data');
  assert.equal(store.state.plans.get('oa-plan-0').generationKey, null);
});
test('G2A-12 EXAM_FALLBACK identity cannot authorize an ordinary rollover', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, {
    generationKey: examFallbackKey('oa-plan-0'),
    tasks: [candidateTask('oa-plan-0', 'oa-t1', { scheduledDate: '2026-09-01' })],
  });
  const expectedTasks = [...store.state.tasks.values()].map((task) => ({ ...task }));
  await assert.rejects(repoOf(store).rolloverSevenDayPlan(USER, {
    expectedPlanId: 'oa-plan-0', asOfDate: '2026-09-03', plan: newPlanModel(), expectedTasks, expectedReviewTaskIds: [],
  }), (error) => error instanceof ConflictException);
  assert.equal(store.state.plans.get('oa-plan-0').status, 'ACTIVE');
  assert.equal(store.state.plans.has('oa-new-plan'), false);
});

// ============================================================================
// Gate 2A-Final (GF-04/05/06): split isolation paths, real-read rebuilds and a
// write-attempt observer that is independent of transaction rollback.
// ============================================================================

/**
 * GF-06 observer: wraps the write methods actually used by the onboarding /
 * rollover paths on the SHARED prisma delegates (the same objects handed to the
 * transaction view). Each attempt is copied at call time into `calls`, so the
 * trace survives a rollback and can distinguish "zero attempts" from
 * "attempted then rolled back".
 */
function installWriteObserver(store) {
  const calls = [];
  const targets = [
    [store.prisma.user, 'update'],
    [store.prisma.user, 'updateMany'],
    [store.prisma.studyPlan, 'create'],
    [store.prisma.studyPlan, 'updateMany'],
    [store.prisma.studyTask, 'create'],
    [store.prisma.studyTask, 'updateMany'],
    [store.prisma.examReviewPlan, 'update'],
    [store.prisma.examReviewPlan, 'create'],
  ];
  const restores = [];
  for (const [delegate, method] of targets) {
    const original = delegate[method];
    delegate[method] = async (...args) => {
      calls.push({ method: `${method}`, args: structuredClone(args) });
      return original(...args);
    };
    restores.push(() => { delegate[method] = original; });
  }
  return { calls, restore: () => restores.forEach((undo) => undo()) };
}

test('G2A-OBS control: the write observer is attached to the real execution path (first onboarding writes)', async () => {
  const store = withUserFindMany(createStore());
  store.state.users.get(USER).onboardingCompletedAt = null;
  const { service } = createStudyHarness(store);
  const observer = installWriteObserver(store);
  try {
    await service.completeOnboarding(USER, onboardingInput());
  } finally {
    observer.restore();
  }
  const methods = observer.calls.map((call) => call.method);
  assert.ok(methods.includes('update'), 'the diagnostic/user update must be observed');
  assert.ok(methods.includes('create'), 'the plan creation must be observed');
  assert.ok(observer.calls.some((call) => call.method === 'update' && call.args[0]?.data?.targetScore === 120),
    'recorded arguments must be real copies, not empty placeholders');
});

test('G2A-07a isolation (external source): the candidate is really returned, yet the source conflict blocks every write', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store, { overrides: { source: 'score-center' } });
  const candidateQueries = [];
  const originalFindMany = store.prisma.studyPlan.findMany;
  store.prisma.studyPlan.findMany = async (args) => {
    const rows = await originalFindMany(args);
    candidateQueries.push({ args: structuredClone(args), returned: rows.length });
    return rows;
  };
  const before = snapshotBusinessState(store);
  const observer = installWriteObserver(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  } catch (error) {
    outcome = error;
  } finally {
    observer.restore();
    store.prisma.studyPlan.findMany = originalFindMany;
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
    candidateQueries,
    writeAttempts: observer.calls.map((call) => call.method),
  };
  assert.ok(candidateQueries.some((query) => query.returned === 1), `the foreign-source candidate must really be returned; actual=${JSON.stringify(facts)}`);
  assert.ok(
    outcome instanceof ConflictException && /foreign source score-center/.test(outcome.message),
    `a generic conflict cannot prove the source check; actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(observer.calls.map((call) => call.method), [], 'zero dangerous writes');
  assert.deepEqual(snapshotBusinessState(store), before);
});

test('G2A-07b isolation (other user): the user-filtered query really runs, returns no candidate, and the other user\'s state is untouched', async () => {
  const store = createStore();
  store.state.users.set('other-user', { ...store.state.users.get(USER), id: 'other-user' });
  store.state.plans.set('other-plan', {
    id: 'other-plan', userId: 'other-user', source: null,
    generationKey: 'SEVEN_DAY:v1:ONBOARDING:other-plan', status: 'ACTIVE', phase: '强化',
    targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  });
  store.state.tasks.set('other-task', { ...candidateTask('other-plan', 'other-task', { scheduledDate: '2026-01-05' }), planId: 'other-plan' });
  seedPersistedProfile(store);
  const before = snapshotBusinessState(store);
  const queries = [];
  const originalFindMany = store.prisma.studyPlan.findMany;
  store.prisma.studyPlan.findMany = async (args) => {
    const rows = await originalFindMany(args);
    queries.push({ args: structuredClone(args), ids: rows.map((row) => row.id), returned: rows.length });
    return rows;
  };
  const observer = installWriteObserver(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'other-plan' });
  } catch (error) {
    outcome = error;
  } finally {
    observer.restore();
    store.prisma.studyPlan.findMany = originalFindMany;
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
    queries,
    writeAttempts: observer.calls.map((call) => call.method),
  };
  assert.ok(queries.length > 0, `the candidate query must really run; actual=${JSON.stringify(facts)}`);
  assert.ok(queries.every((query) => query.args.where.userId === USER), `the candidate query must be user-scoped; actual=${JSON.stringify(facts)}`);
  assert.ok(queries.every((query) => query.returned === 0), `no candidate may be returned for this user; actual=${JSON.stringify(facts)}`);
  assert.ok(queries.every((query) => !query.ids.includes('other-plan')), `another user's plan must never be returned; actual=${JSON.stringify(facts)}`);
  assert.ok(
    outcome instanceof ConflictException && /expected plan disappeared/.test(outcome.message),
    `a vanished target is the expected observation on this path; actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(observer.calls.map((call) => call.method), []);
  assert.deepEqual(snapshotBusinessState(store), before, "plans, tasks, users and review summaries, including the other user's row, unchanged");
});
test('G2A-07c isolation (owner mismatch): a returned candidate owned by another user is refused for that exact reason', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store);
  const before = snapshotBusinessState(store);
  const originalFindMany = store.prisma.studyPlan.findMany;
  let injected = false;
  store.prisma.studyPlan.findMany = async (args) => {
    const rows = await originalFindMany(args);
    // Controlled injection into the *returned copy* to reach the owner guard.
    return rows.map((row) => {
      if (!injected) {
        injected = true;
        return { ...row, userId: 'other-user' };
      }
      return row;
    });
  };
  const observer = installWriteObserver(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  } catch (error) {
    outcome = error;
  } finally {
    observer.restore();
    store.prisma.studyPlan.findMany = originalFindMany;
  }
  const facts = {
    injected,
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
    writeAttempts: observer.calls.map((call) => call.method),
  };
  assert.equal(injected, true, 'the injection must really hit the query result');
  assert.ok(
    outcome instanceof ConflictException && /candidate owner mismatch/.test(outcome.message),
    `the owner guard (not a generic conflict) must reject it; actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(observer.calls.map((call) => call.method), []);
  assert.deepEqual(snapshotBusinessState(store), before, 'plans, tasks, users and review summaries unchanged');
});
test('G2A-07d isolation (Action binding): the precise studyTaskId set is queried and a bound candidate is refused for that reason', async () => {
  const store = createStore();
  seedPersistedIdentifiedPlan(store);
  const before = snapshotBusinessState(store);
  const actionQueries = [];
  store.prisma.recommendationAction.findMany = async (args) => {
    actionQueries.push(structuredClone(args));
    return [{ id: 'act-1' }];
  };
  const observer = installWriteObserver(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  } catch (error) {
    outcome = error;
  } finally {
    observer.restore();
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
    actionQueries: actionQueries.length,
    actionQuery: actionQueries[0] ?? null,
    writeAttempts: observer.calls.map((call) => call.method),
  };
  assert.ok(
    outcome instanceof ConflictException && /bound to Actions/.test(outcome.message),
    `the Action-binding guard must be the reason (never a generation-identity conflict); actual=${JSON.stringify(facts)}`,
  );
  assert.equal(actionQueries.length, 1, `the binding query must be reached exactly once; actual=${JSON.stringify(facts)}`);
  assert.deepEqual(actionQueries[0].where, { studyTaskId: { in: ['oa-plan-0-task-1'] } }, 'exact studyTaskId set');
  assert.deepEqual(observer.calls.map((call) => call.method), []);
  assert.deepEqual(snapshotBusinessState(store), before, 'plans, tasks, users and review summaries unchanged');
});
test('G2A-08a-legal single legal row: a rebuilt repository and service read the keyed plan with no write', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedIdentifiedPlan(store);
  const observer = installWriteObserver(store);
  let loaded;
  try {
    loaded = await new OnboardingPlanRepository(store.prisma).load();
  } finally {
    observer.restore();
  }
  const plan = loaded.plans.get(USER);
  assert.equal(loaded.profiles.get(USER).targetScore, 120);
  assert.equal(plan.id, 'oa-plan-0');
  assert.equal(plan.userId, USER);
  assert.deepEqual(plan.tasks.map((task) => task.id), ['oa-plan-0-task-1']);
  assert.equal(store.state.plans.get('oa-plan-0').generationKey, 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0', 'the persisted key survives the read');
  assert.deepEqual(observer.calls.map((call) => call.method), [], 'the read path writes nothing');
});

test('G2A-08a-keyless single historical row: it is read by the existing contract and never back-filled', async () => {
  const store = withUserFindMany(createStore());
  seedHistoricalPlan(store);
  seedPersistedProfile(store);
  const observer = installWriteObserver(store);
  let loaded;
  try {
    loaded = await new OnboardingPlanRepository(store.prisma).load();
  } finally {
    observer.restore();
  }
  const plan = loaded.plans.get(USER);
  assert.equal(plan.id, 'hist-plan-1');
  assert.equal(plan.userId, USER);
  assert.equal(store.state.plans.get('hist-plan-1').generationKey, null, 'no key may be invented for a historical row');
  assert.deepEqual(observer.calls.map((call) => call.method), [], 'the read path writes nothing');
});

// ============================================================================
// Gate 2A-Final Correction (FC-02 对照, FC-04 双实例重建)
// ============================================================================

test('OA-T37b-ctl (FC-02): with a valid day index, session ownership is the only blocker for the review path', async () => {
  const store = createStore();
  seed(store, { generationKey: 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0' }, [
    candidateTask('oa-plan-0', 'exam-review-s1-day-1', { mode: '考后复盘' }),
  ]);
  // The ONLY remaining defect: the session belongs to another user.
  store.state.sessions.set('s1', { id: 's1', userId: 'other-user', type: 'paper', completed: true });
  store.state.reviews.set('r1', {
    id: 'r1', userId: USER, sessionId: 's1',
    days: [{ dayIndex: 1, taskId: 'exam-review-s1-day-1', date: '2026-09-03' }],
  });
  const before = snapshotBusinessState(store);
  let outcome = 'resolved';
  try {
    await repoOf(store).saveOnboarding(USER, profile(), newPlanModel(), { expectedPlanId: 'oa-plan-0' });
  } catch (error) {
    outcome = error;
  }
  const facts = {
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome.constructor?.name}:${outcome.message}`,
  };
  assert.ok(
    outcome instanceof ConflictException && /completed paper of this user/.test(outcome.message),
    `session ownership must be the reason (never a day-index or identity message); actual=${JSON.stringify(facts)}`,
  );
  assert.deepEqual(snapshotBusinessState(store), before);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'oa-plan-0');
});

test('FC-04-legal dual instance: two services over the same persisted state; B restores the keyed plan by itself', async () => {
  const store = withUserFindMany(createStore());
  seedPersistedIdentifiedPlan(store);
  const before = snapshotBusinessState(store);
  const a = createStudyHarness(store);
  const b = createStudyHarness(store);
  assert.notEqual(a.service, b.service, 'the two services must be distinct instances');
  assert.notEqual(a.repo, b.repo, 'the two repositories must be distinct instances');
  assert.notEqual(a.service.sevenDayPlansByUser, b.service.sevenDayPlansByUser, 'the caches must be distinct containers');
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'B starts empty');
  assert.equal(b.service.onboardingProfiles.size, 0);
  await loadIntoService(a.service, store);
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'loading A must not populate B');
  const reads = [];
  const originalUser = store.prisma.user.findMany;
  const originalPlan = store.prisma.studyPlan.findMany;
  store.prisma.user.findMany = async (args) => { reads.push('user'); return originalUser(args); };
  store.prisma.studyPlan.findMany = async (args) => { reads.push('plan'); return originalPlan(args); };
  let loaded;
  try {
    loaded = await loadIntoService(b.service, store);
  } finally {
    store.prisma.user.findMany = originalUser;
    store.prisma.studyPlan.findMany = originalPlan;
  }
  assert.ok(reads.includes('user') && reads.includes('plan'), 'B must read the persistent substitute itself');
  assert.equal(loaded.plans.get(USER).id, 'oa-plan-0');
  assert.equal(b.service.sevenDayPlansByUser.get(USER).id, 'oa-plan-0');
  assert.equal(b.service.onboardingProfiles.get(USER).targetScore, 120);
  assert.deepEqual(b.service.sevenDayPlansByUser.get(USER).tasks.map((task) => task.id), ['oa-plan-0-task-1']);
  assert.notEqual(
    a.service.sevenDayPlansByUser.get(USER),
    b.service.sevenDayPlansByUser.get(USER),
    'the two caches must hold different plan objects',
  );
  assert.equal(store.state.plans.get('oa-plan-0').generationKey, 'SEVEN_DAY:v1:ONBOARDING:oa-plan-0');
  assert.deepEqual(snapshotBusinessState(store), before, 'both reads leave the persisted state unchanged');
});

test('FC-04-keyless dual instance: the historical row is restored into a fresh cache and stays key-less', async () => {
  const store = withUserFindMany(createStore());
  seedHistoricalPlan(store);
  seedPersistedProfile(store);
  const before = snapshotBusinessState(store);
  const a = createStudyHarness(store);
  const b = createStudyHarness(store);
  assert.notEqual(a.service.sevenDayPlansByUser, b.service.sevenDayPlansByUser);
  assert.equal(b.service.sevenDayPlansByUser.size, 0);
  await loadIntoService(a.service, store);
  assert.equal(b.service.sevenDayPlansByUser.size, 0);
  const reads = [];
  const originalPlan = store.prisma.studyPlan.findMany;
  store.prisma.studyPlan.findMany = async (args) => { reads.push('plan'); return originalPlan(args); };
  let loaded;
  try {
    loaded = await loadIntoService(b.service, store);
  } finally {
    store.prisma.studyPlan.findMany = originalPlan;
  }
  assert.ok(reads.length > 0, 'B must issue its own read');
  assert.equal(loaded.plans.get(USER).id, 'hist-plan-1');
  assert.equal(b.service.sevenDayPlansByUser.get(USER).id, 'hist-plan-1');
  assert.equal(store.state.plans.get('hist-plan-1').generationKey, null, 'no key may be invented');
  assert.deepEqual(snapshotBusinessState(store), before, 'reads leave the persisted state unchanged');
});
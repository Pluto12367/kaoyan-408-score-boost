import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = process.env.TS_NODE_PROJECT || 'apps/api/tsconfig.json';
require('ts-node/register');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://exam-guard-t0-memory-only';

const {
  BadRequestException, ConflictException, ForbiddenException, HttpException,
} = require('@nestjs/common');
const { ExamReviewPlanRepository } = require('../apps/api/src/study/exam-review-plan.repository.ts');
const { OnboardingPlanRepository } = require('../apps/api/src/study/onboarding-plan.repository.ts');
const { LearningProfileRepository } = require('../apps/api/src/study/learning-profile.repository.ts');
const { StudyService } = require('../apps/api/src/study/study.service.ts');
const { todayKey } = require('../apps/api/src/study/study-date.ts');

const USER = 'ex-u1';
const OTHER = 'ex-u2';

function dateKey(offset) {
  const base = new Date(`${todayKey()}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + offset);
  return base.toISOString().slice(0, 10);
}

const postExamTaskId = (sessionId, dayIndex) => `exam-review-${sessionId}-day-${dayIndex}`;
const reviewKey = (kind, planId) => `SEVEN_DAY:v1:${kind}:${planId}`;

function makeTask(id, planId, overrides = {}) {
  return {
    id, planId, knowledgePointId: 'ds-tree', subject: '数据结构', chapter: '树与二叉树', title: '任务',
    mode: '练习', minutes: 20, questionCount: 5, scheduledDate: dateKey(0), priority: '中',
    reason: '', nextAction: '', status: 'pending', postponeCount: 0, completed: false,
    startedAt: null, nextAvailableAt: null, completedAt: null, ...overrides,
  };
}

function makeReviewTask(sessionId, dayIndex, date, overrides = {}) {
  return {
    id: postExamTaskId(sessionId, dayIndex), knowledgePointId: 'ds-tree', subject: '数据结构',
    chapter: '树与二叉树', title: `考后复盘：第${dayIndex}天`, mode: '考后复盘', minutes: 90,
    questionCount: 15, scheduledDate: date ?? dateKey(dayIndex), priority: '高', reason: '复盘',
    nextAction: '复盘', status: 'pending', postponeCount: 0, completed: false,
    startedAt: null, nextAvailableAt: null, completedAt: null, ...overrides,
  };
}

function makeDays(sessionId, overrides = {}) {
  return [1, 2, 3].map((i) => ({
    dayIndex: i, date: dateKey(i), taskId: postExamTaskId(sessionId, i), knowledgePointId: 'ds-tree',
    focus: `焦点${i}`, subject: '数据结构', questionCount: 15, minutes: 90, tasks: [`任务${i}`],
    ...overrides,
  }));
}

function makeReviewPlan(sessionId, userId = USER, overrides = {}) {
  return {
    userId, examSessionId: sessionId, generatedAt: new Date().toISOString(), examAccuracyRate: 50,
    weakPointTitles: ['树'], days: makeDays(sessionId), recommendation: '建议', ...overrides,
  };
}

function makeReviewInput(sessionId, userId = USER, overrides = {}) {
  const days = overrides.days ?? makeDays(sessionId);
  const tasks = overrides.reviewTasks ?? days.map((day) => makeReviewTask(sessionId, day.dayIndex, day.date));
  return {
    reviewPlan: makeReviewPlan(sessionId, userId, { days, ...(overrides.reviewPlan ?? {}) }),
    reviewTasks: tasks,
    fallbackPlan: overrides.fallbackPlan ?? makeFallbackPlan(`fp-${sessionId}`, userId),
  };
}

function makeFallbackPlan(id, userId = USER, overrides = {}) {
  const tasks = [];
  for (let day = 0; day < 7; day += 1) {
    for (let k = 1; k <= 3; k += 1) {
      tasks.push(makeTask(`fb-${id}-${day + 1}-${k}`, id, { scheduledDate: dateKey(day) }));
    }
  }
  return {
    id, userId, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c',
    startDate: dateKey(0), tasks, ...overrides,
  };
}

function snapshotState(store) {
  return {
    plans: structuredClone(store.state.plans),
    tasks: structuredClone(store.state.tasks),
    users: structuredClone(store.state.users),
    reviews: structuredClone(store.state.reviews),
    sessions: structuredClone(store.state.sessions),
  };
}

function createExamStore() {
  const state = {
    users: new Map(), plans: new Map(), tasks: new Map(), reviews: new Map(), sessions: new Map(), actions: new Map(),
  };
  const baseUser = {
    id: USER, examYear: 2027, onboardingCompletedAt: new Date('2026-01-01T00:00:00.000Z'),
    targetScore: 120, currentScore: 80, remainingDays: 100, dailyHours: 4, weakestSubject: '数据结构',
    studyStage: '强化', trialStatus: 'ACTIVE',
  };
  state.users.set(USER, { ...baseUser });
  state.users.set(OTHER, { ...baseUser, id: OTHER });

  const trace = [];
  let txSeq = 0;
  let seq = 0;
  const txStack = [];
  const currentTx = () => (txStack.length ? txStack[txStack.length - 1] : 'root');
  let clientOverride = null;
  const record = (model, method, args) => trace.push({
    client: clientOverride ? clientOverride.client : (txStack.length ? 'tx' : 'root'),
    txId: clientOverride ? clientOverride.txId : (txStack.length ? txStack[txStack.length - 1] : null),
    tx: currentTx(), model, method, args: structuredClone(args ?? null),
  });

  const planView = (plan) => ({
    ...plan,
    tasks: [...state.tasks.values()]
      .filter((task) => task.planId === plan.id)
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id.localeCompare(b.id)),
  });
  const planMatches = (plan, where = {}) => {
    if (where.id !== undefined && plan.id !== where.id) return false;
    if (where.userId !== undefined && plan.userId !== where.userId) return false;
    if (where.status !== undefined && plan.status !== where.status) return false;
    if (where.source !== undefined && plan.source !== where.source) return false;
    if (where.generationKey !== undefined && plan.generationKey !== where.generationKey) return false;
    return true;
  };
  const sortedPlans = (where) => [...state.plans.values()]
    .filter((plan) => planMatches(plan, where))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const taskMatches = (task, where = {}) => {
    if (where.id !== undefined) {
      if (typeof where.id === 'string') {
        if (task.id !== where.id) return false;
      } else if (Array.isArray(where.id.in) && !where.id.in.includes(task.id)) return false;
    }
    if (where.planId !== undefined && task.planId !== where.planId) return false;
    if (where.scheduledDate !== undefined && task.scheduledDate !== where.scheduledDate) return false;
    if (where.mode !== undefined && task.mode !== where.mode) return false;
    if (where.status !== undefined) {
      const condition = where.status;
      if (typeof condition === 'string') {
        if (task.status !== condition) return false;
      } else if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
        if (Array.isArray(condition.in) && !condition.in.includes(task.status)) return false;
        if (condition.not !== undefined && task.status === condition.not) return false;
      } else {
        return false;
      }
    }
    if (where.plan !== undefined) {
      const plan = state.plans.get(task.planId);
      if (!plan) return false;
      if (where.plan.userId !== undefined && plan.userId !== where.plan.userId) return false;
      if (where.plan.status !== undefined && plan.status !== where.plan.status) return false;
      if (where.plan.source !== undefined && plan.source !== where.plan.source) return false;
    }
    return true;
  };
  const attach = (task, include) => {
    if (include && include.plan) {
      const plan = state.plans.get(task.planId);
      return {
        ...task,
        plan: plan
          ? { id: plan.id, userId: plan.userId, status: plan.status, source: plan.source, generationKey: plan.generationKey }
          : null,
      };
    }
    return { ...task };
  };
  const uniqueError = (field, value) => Object.assign(
    new Error(`Unique constraint failed on the fields: (${field}=${value})`), { code: 'P2002' },
  );

  const delegates = {
    user: {
      async findUnique({ where } = {}) { record('user', 'findUnique', { where }); const row = state.users.get(where.id); return row ? { ...row } : null; },
      async findMany(args = {}) {
        record('user', 'findMany', args);
        const where = args.where ?? {};
        return [...state.users.values()].filter((row) => {
          if (where.onboardingCompletedAt?.not === null && (row.onboardingCompletedAt === null || row.onboardingCompletedAt === undefined)) return false;
          for (const field of ['targetScore', 'currentScore', 'dailyHours', 'remainingDays', 'studyStage', 'weakestSubject']) {
            if (where[field]?.not === null && (row[field] === null || row[field] === undefined)) return false;
          }
          return true;
        }).map((row) => ({ ...row }));
      },
      async update({ where, data }) { record('user', 'update', { where, data }); const row = state.users.get(where.id); if (!row) throw new Error('user missing'); Object.assign(row, data); return { ...row }; },
      async updateMany({ where, data }) {
        record('user', 'updateMany', { where, data });
        let count = 0;
        for (const row of state.users.values()) {
          if (where.id !== undefined && row.id !== where.id) continue;
          if (where.trialStatus !== undefined && row.trialStatus !== where.trialStatus) continue;
          Object.assign(row, data); count += 1;
        }
        return { count };
      },
    },
    studyPlan: {
      async findMany(args = {}) { record('studyPlan', 'findMany', args); return sortedPlans(args.where).map(planView); },
      async findFirst(args = {}) { record('studyPlan', 'findFirst', args); const row = sortedPlans(args.where)[0]; return row ? planView(row) : null; },
      async findUnique(args) { record('studyPlan', 'findUnique', args); const row = state.plans.get(args.where.id); return row ? (args.include ? planView(row) : { ...row }) : null; },
      async findUniqueOrThrow(args) {
        record('studyPlan', 'findUniqueOrThrow', args);
        const row = state.plans.get(args.where.id);
        if (!row) throw new Error(`plan ${args.where.id} not found`);
        return planView(row);
      },
      async create(args) {
        record('studyPlan', 'create', args);
        const { tasks: nested, ...rest } = args.data;
        if (state.plans.has(rest.id)) throw uniqueError('id', rest.id);
        const plan = {
          id: rest.id, userId: rest.userId, phase: rest.phase, targetScore: rest.targetScore,
          remainingDays: rest.remainingDays, dailyHours: rest.dailyHours, checkpoint: rest.checkpoint,
          generationKey: rest.generationKey === undefined ? null : rest.generationKey,
          source: rest.source === undefined ? null : rest.source,
          status: 'ACTIVE', createdAt: rest.createdAt ?? new Date(), ...rest,
        };
        state.plans.set(plan.id, plan);
        for (const task of nested?.create ?? []) {
          if (state.tasks.has(task.id)) throw uniqueError('id', task.id);
          state.tasks.set(task.id, makeTask(task.id, plan.id, { ...task, planId: plan.id }));
        }
        return { id: plan.id };
      },
      async updateMany({ where, data }) {
        record('studyPlan', 'updateMany', { where, data });
        let count = 0;
        for (const plan of state.plans.values()) {
          if (!planMatches(plan, where)) continue;
          Object.assign(plan, data); count += 1;
        }
        return { count };
      },
      async update({ where, data }) {
        record('studyPlan', 'update', { where, data });
        const row = state.plans.get(where.id); if (!row) throw new Error('plan missing');
        Object.assign(row, data); return { ...row };
      },
    },
    studyTask: {
      async findFirst(args = {}) {
        record('studyTask', 'findFirst', args);
        const hit = [...state.tasks.values()].filter((task) => taskMatches(task, args.where)).sort((a, b) => a.id.localeCompare(b.id))[0];
        return hit ? attach(hit, args.include) : null;
      },
      async findMany(args = {}) {
        record('studyTask', 'findMany', args);
        return [...state.tasks.values()].filter((task) => taskMatches(task, args.where)).map((task) => attach(task, args.include));
      },
      async findUnique(args) {
        record('studyTask', 'findUnique', args);
        const row = state.tasks.get(args.where.id);
        return row ? (args.include ? attach(row, args.include) : { ...row }) : null;
      },
      async create(args) {
        record('studyTask', 'create', args);
        if (state.tasks.has(args.data.id)) throw uniqueError('id', args.data.id);
        const row = makeTask(args.data.id, args.data.planId, { ...args.data, planId: args.data.planId });
        state.tasks.set(row.id, row);
        return { ...row };
      },
      async update({ where, data }) {
        record('studyTask', 'update', { where, data });
        const row = [...state.tasks.values()].find((task) => taskMatches(task, where));
        if (!row) throw new Error('task not found for the given conditional where');
        Object.assign(row, data); return { ...row };
      },
      async updateMany({ where, data }) {
        record('studyTask', 'updateMany', { where, data });
        let count = 0;
        for (const row of state.tasks.values()) {
          if (!taskMatches(row, where)) continue;
          Object.assign(row, data); count += 1;
        }
        return { count };
      },
    },
    examReviewPlan: {
      async findUnique(args) {
        record('examReviewPlan', 'findUnique', args);
        const row = [...state.reviews.values()].find((item) => item.sessionId === args.where.sessionId);
        return row ? { ...row } : null;
      },
      async findMany(args = {}) { record('examReviewPlan', 'findMany', args); return [...state.reviews.values()].map((row) => ({ ...row })); },
      async upsert(args) {
        record('examReviewPlan', 'upsert', args);
        const existing = [...state.reviews.values()].find((item) => item.sessionId === args.where.sessionId);
        if (existing) { Object.assign(existing, args.update); return { ...existing }; }
        const row = {
          id: `rv-${++seq}`, sessionId: args.where.sessionId, ...args.create,
          createdAt: args.create.createdAt ?? new Date(),
        };
        state.reviews.set(row.id, row);
        return { ...row };
      },
      async update({ where, data }) {
        record('examReviewPlan', 'update', { where, data });
        const row = state.reviews.get(where.id); if (!row) throw new Error('review missing');
        Object.assign(row, data); return { ...row };
      },
      async create(args) {
        record('examReviewPlan', 'create', args);
        const row = { id: `rv-${++seq}`, ...args.data, createdAt: args.data.createdAt ?? new Date() };
        state.reviews.set(row.id, row);
        return { ...row };
      },
    },
    learningSession: {
      async findFirst(args = {}) {
        record('learningSession', 'findFirst', args);
        const row = state.sessions.get(args.where?.id);
        if (!row) return null;
        if (args.where.userId !== undefined && row.userId !== args.where.userId) return null;
        if (args.where.type !== undefined && row.type !== args.where.type) return null;
        if (args.where.completed !== undefined && row.completed !== args.where.completed) return null;
        return args.select ? { id: row.id } : { ...row };
      },
      async findUnique(args) { record('learningSession', 'findUnique', args); const row = state.sessions.get(args.where.id); return row ? { ...row } : null; },
    },
    recommendationAction: {
      async findMany(args = {}) {
        record('recommendationAction', 'findMany', args);
        const wanted = args.where?.studyTaskId?.in ?? [];
        return [...state.actions.values()].filter((action) => wanted.includes(action.studyTaskId)).map((action) => ({ ...action }));
      },
    },
  };

  const executeRaw = async (strings, ...values) => {
    const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
    trace.push({
      client: clientOverride ? clientOverride.client : (txStack.length ? 'tx' : 'root'),
      txId: clientOverride ? clientOverride.txId : null,
      tx: currentTx(), model: '$executeRaw', method: 'executeRaw', args: { sql, values },
    });
    return 1;
  };

  const restore = (saved) => {
    state.users = saved.users; state.plans = saved.plans; state.tasks = saved.tasks;
    state.reviews = saved.reviews; state.sessions = saved.sessions; state.actions = saved.actions;
  };

  // ER-10: explicit client tagging. Root and tx clients are distinct objects; the
  // trace records which client issued each call (not inferred from txStack).
  const hook = { fn: null, after: null };
  let activeOutside = null;
  const wrapClient = (describe) => {
    const out = {};
    for (const [model, delegate] of Object.entries(delegates)) {
      out[model] = {};
      for (const [method, fn] of Object.entries(delegate)) {
        out[model][method] = async (...args) => {
          const previous = clientOverride;
          const info = describe();
          clientOverride = info;
          const OUTSIDE_WRITES = {
            studyPlan: ['create', 'update', 'updateMany'],
            studyTask: ['create', 'update', 'updateMany'],
            examReviewPlan: ['upsert', 'create', 'update'],
            user: ['update', 'updateMany'],
          };
          if (info.client === 'root' && activeOutside && (OUTSIDE_WRITES[model] ?? []).includes(method)) {
            activeOutside.push({ model, method, args: structuredClone(args ?? null) });
          }
          try {
            if (typeof hook.fn === 'function') {
              const result = await hook.fn({ ...info, model, method, args: structuredClone(args ?? null) });
              if (result && result.__override === true) return result.value;
            }
            const output = await fn(...args);
            if (typeof hook.after === 'function') {
              await hook.after({ ...info, model, method, args: structuredClone(args ?? null), result: structuredClone(output ?? null) });
            }
            return output;
          } finally {
            clientOverride = previous;
          }
        };
      }
    }
    return out;
  };
  const rootClient = wrapClient(() => ({ client: 'root', txId: null }));

  const prisma = {
    ...rootClient,
    async $transaction(callback) {
      const id = ++txSeq;
      const saved = structuredClone(state);
      const outside = [];
      activeOutside = outside;
      const view = wrapClient(() => ({ client: 'tx', txId: id }));
      view.$executeRaw = async (...args) => {
        const previous = clientOverride;
        clientOverride = { client: 'tx', txId: id };
        try {
          return await runtime.executeRaw(...args);
        } finally {
          clientOverride = previous;
        }
      };
      txStack.push(id);
      trace.push({ client: 'tx', txId: id, tx: id, model: '$transaction', method: 'begin', args: null });
      try {
        const result = await callback(view);
        trace.push({ client: 'tx', txId: id, tx: id, model: '$transaction', method: 'commit', args: null });
        return result;
      } catch (error) {
        restore(saved);
        // Replay only ROOT-client writes so a rollback never hides an outside write.
        for (const entry of outside) {
          const raw = delegates[entry.model]?.[entry.method];
          if (typeof raw !== 'function') continue;
          const previousClient = clientOverride;
          clientOverride = { client: 'root', txId: null };
          try {
            await raw(...entry.args);
          } finally {
            clientOverride = previousClient;
          }
        }
        activeOutside = null;
        trace.push({ client: 'tx', txId: id, tx: id, model: '$transaction', method: 'rollback', args: null });
        throw error;
      } finally {
        activeOutside = null;
        txStack.pop();
      }
    },
  };

  const runtime = { executeRaw };
  return { state, prisma, trace, runtime, hook };
}

function seedPlan(store, { id, userId = USER, source = null, generationKey = null, status = 'ACTIVE', tasks = [], createdAt = new Date('2026-01-01T00:00:00.000Z') }) {
  store.state.plans.set(id, {
    id, userId, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c',
    generationKey, source, status, createdAt,
  });
  for (const task of tasks) store.state.tasks.set(task.id, { ...task, planId: id });
  return id;
}

function seedReview(store, sessionId, userId = USER, overrides = {}) {
  store.state.reviews.set(`rv-${sessionId}`, {
    id: `rv-${sessionId}`, sessionId, userId, generatedAt: new Date().toISOString(),
    examAccuracyRate: 50, weakPointTitles: ['树'], recommendation: '建议',
    days: makeDays(sessionId), createdAt: new Date('2026-01-02T00:00:00.000Z'), ...overrides,
  });
}

function seedPaperSession(store, { id = 's1', userId = USER, type = 'paper', completed = true, wrongSecond = true } = {}) {
  const questions = [
    { id: `${id}-q1`, knowledgePointIds: ['ds-tree'], type: '单选题', stem: '题1', options: [], answer: 'A', subject: '数据结构' },
    { id: `${id}-q2`, knowledgePointIds: ['co-cache'], type: '单选题', stem: '题2', options: [], answer: 'B', subject: '计算机组成原理' },
  ];
  const session = {
    id, userId, type, questionIds: questions.map((q) => q.id), questionSnapshot: questions,
    answers: {
      [`${id}-q1`]: { selectedAnswer: 'A', timeSpentSec: 30 },
      [`${id}-q2`]: { selectedAnswer: wrongSecond ? 'C' : 'B', timeSpentSec: 30 },
    },
    markedQuestions: [], currentIndex: 0, revision: 0,
    startedAt: '2026-12-01T00:00:00.000Z', lastActiveAt: '2026-12-01T00:30:00.000Z', totalActiveMs: 600000,
    completed, submittedAt: completed ? '2026-12-01T00:30:00.000Z' : null,
  };
  store.state.sessions.set(id, session);
  return { session, questions };
}

function createExamHarness(store) {
  const erp = new ExamReviewPlanRepository(store.prisma);
  const onboarding = new OnboardingPlanRepository(store.prisma);
  const lp = new LearningProfileRepository(store.prisma);
  const args = new Array(32).fill(undefined);
  for (const index of [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 13, 15, 16, 17, 18]) args[index] = {};
  args[3] = { enabled: false };
  args[5] = lp;
  args[11] = erp;
  args[12] = onboarding;
  args[14] = { get: () => undefined };
  args[20] = store.prisma;
  const service = new StudyService(...args);
  return { service, erp, onboarding };
}

function attachPaperToService(service, store, { id = 's1', userId = USER, wrongSecond = true } = {}) {
  const { session, questions } = seedPaperSession(store, { id, userId, wrongSecond });
  service.practiceSessions.set(id, session);
  for (const question of questions) {
    service.records.push({
      id: `rec-${id}-${question.id}`, userId, sessionId: id, questionId: question.id,
      knowledgePointId: question.knowledgePointIds[0], correct: question.id === `${id}-q1` || !wrongSecond,
      timeSpentSec: 30, expectedTimeSec: 60, mistakeReason: null, submittedAt: '2026-12-01T00:30:00.000Z',
    });
  }
  return session;
}

function callsOf(store, model, method) {
  return store.trace.filter((entry) => entry.model === model && entry.method === method);
}

const WRITE_METHODS = {
  studyPlan: ['create', 'update', 'updateMany'],
  studyTask: ['create', 'update', 'updateMany'],
  examReviewPlan: ['upsert', 'create', 'update'],
  user: ['update', 'updateMany'],
};
function writeCalls(store) {
  return store.trace.filter((entry) => (WRITE_METHODS[entry.model] ?? []).includes(entry.method));
}

// PF-01: ordinary trace entries carry ONE args object; hook callbacks carry the rest-args ARRAY.
// Never rewrite the global trace format to fit a wrong consumer.
function traceWhere(entry) {
  const args = entry && entry.args;
  return (args && typeof args === 'object' && !Array.isArray(args) ? args.where : undefined) ?? {};
}
function hookWhere(entry) {
  const first = Array.isArray(entry?.args) ? entry.args[0] : undefined;
  return (first && typeof first === 'object' ? first.where : undefined) ?? {};
}

// PF-01/02: attach the REAL returned values to the trace entry produced by the same call.
// No synthetic records are injected into the business trace.
function attachCallResults(store) {
  const previous = store.hook.after;
  const events = [];
  store.hook.after = async (info) => {
    if (typeof previous === 'function') await previous(info);
    const callArgs = Array.isArray(info.args) ? info.args[0] : undefined;
    let index = -1;
    for (let i = store.trace.length - 1; i >= 0; i -= 1) {
      const entry = store.trace[i];
      if (entry.model !== info.model || entry.method !== info.method) continue;
      if (JSON.stringify(entry.args) !== JSON.stringify(callArgs ?? null)) continue;
      index = i;
      entry.result = structuredClone(info.result ?? null);
      break;
    }
    events.push({
      model: info.model, method: info.method, client: info.client, txId: info.txId,
      index, args: structuredClone(callArgs ?? null), result: structuredClone(info.result ?? null),
    });
  };
  return { events, stop() { store.hook.after = previous; } };
}

// PF-03: approved incomplete-task guard. `in` must be a non-empty subset of the three
// incomplete statuses that contains the target's real status; `not` must exclude a known
// status other than the target status; contradictory combinations are unsafe.
const INCOMPLETE_STATUSES = ['pending', 'in_progress', 'postponed'];
const KNOWN_STATUSES = [...INCOMPLETE_STATUSES, 'completed'];
function isSafeIncompleteStatusGuard(guard, actualStatus) {
  if (typeof guard === 'string') return INCOMPLETE_STATUSES.includes(guard) && guard === actualStatus;
  if (!guard || typeof guard !== 'object' || Array.isArray(guard)) return false;
  const keys = Object.keys(guard);
  if (keys.length === 0 || keys.some((key) => !['in', 'not'].includes(key))) return false;
  let accepted = false;
  if ('in' in guard) {
    const list = guard.in;
    if (!Array.isArray(list) || list.length === 0) return false;
    if (!list.every((value) => INCOMPLETE_STATUSES.includes(value))) return false;
    if (!list.includes(actualStatus)) return false;
    accepted = true;
  }
  if ('not' in guard) {
    // Only excluding `completed` protects an incomplete task; dangling references such as
    // `{not:'in_progress'}` or `{not:'postponed'}` would still migrate an already completed row.
    if (guard.not !== 'completed') return false;
    if ('in' in guard && guard.in.includes(guard.not)) return false; // contradictory
    accepted = true;
  }
  return accepted;
}

// PF-02: a final read must be a real read in the SAME transaction, AFTER the last relevant
// business write and BEFORE its commit, and must prove BOTH the target plan identity and the
// complete three-task set (single query returning plan+tasks, or constrained split reads).
function analyzeFinalTargetRead(store, { traceStart = 0, planId, userId, expectedTaskIds, client = 'tx' }) {
  const trace = store.trace;
  const segment = trace.slice(traceStart).map((entry, offset) => ({ ...entry, index: traceStart + offset }));
  const begins = segment.filter((entry) => entry.model === '$transaction' && entry.method === 'begin');
  if (begins.length === 0) return { complete: false, reason: 'no transaction begin', candidates: [], planEvidence: [], taskEvidence: [] };
  const txId = begins[0].txId;
  const commitIndex = segment.findIndex((entry) => entry.model === '$transaction' && entry.method === 'commit' && entry.txId === txId);
  if (commitIndex < 0) return { complete: false, reason: 'no commit for the operation transaction', txId, candidates: [], planEvidence: [], taskEvidence: [] };
  let lastWriteIndex = -1;
  segment.forEach((entry, index) => {
    if (index < commitIndex && entry.client === client && entry.txId === txId && (WRITE_METHODS[entry.model] ?? []).includes(entry.method)) lastWriteIndex = index;
  });
  // PF-R2-01: without a real business write in this transaction there is no "final" re-read to prove.
  if (lastWriteIndex < 0) {
    return {
      complete: false, reason: 'no business write in the operation transaction', txId, lastWriteIndex, commitIndex,
      lastWriteMethod: null, collectedTaskIds: [], planEvidence: [], taskEvidence: [], candidates: [], tail: [],
    };
  }
  const expected = new Set(expectedTaskIds);
  const planRowOf = (entry) => {
    const value = entry.result;
    if (!value) return null;
    if (Array.isArray(value)) return value.find((row) => row && row.id === planId) ?? null;
    if (value.id === planId) return value;
    return null;
  };
  const taskRowsOf = (entry) => {
    const value = entry.result;
    if (!value) return null;
    if (Array.isArray(value)) return value;
    if (Array.isArray(value.tasks)) return value.tasks;
    if (value.id !== undefined) return [value]; // findFirst / findUnique returning a single row
    return null;
  };
  const sameScope = (entry) => entry.client === client && entry.txId === txId;
  // Only an EXACT plan-on read can prove ownership; userId/ACTIVE-only or broad queries cannot.
  const exactPlanRead = (entry) => entry.model === 'studyPlan' && traceWhere(entry).id === planId;
  // A task read contributes only when it is constrained to the target plan; any named task id
  // must be one of the expected ids (a mixed or unrelated id set proves nothing).
  const scopedTaskRead = (entry) => {
    if (entry.model !== 'studyTask') return false;
    const where = traceWhere(entry);
    if (where.planId !== planId) return false;
    if (where.id !== undefined) {
      const ids = typeof where.id === 'string' ? [where.id] : (Array.isArray(where.id?.in) ? where.id.in : null);
      if (!ids || ids.length === 0 || !ids.every((id) => expected.has(id))) return false;
    }
    return true;
  };
  const provesPlanIdentity = (entry) => {
    if (!sameScope(entry) || !exactPlanRead(entry)) return false;
    const row = planRowOf(entry);
    return Boolean(row && row.userId === userId);
  };
  const provesTaskSet = (entry) => {
    if (!sameScope(entry) || !scopedTaskRead(entry)) return false;
    const rows = taskRowsOf(entry);
    if (!rows) return false;
    return [...expected].every((id) => rows.some((task) => task && task.id === id && task.planId === planId));
  };
  const candidates = segment.slice(lastWriteIndex + 1, commitIndex);
  const planEvidence = candidates.filter(provesPlanIdentity);
  const taskEvidence = candidates.filter(provesTaskSet);
  // Aggregate covered target tasks across every scoped read (single query or constrained splits),
  // de-duplicated by real task id. Duplicates or unrelated rows can never fill a missing day.
  const collected = new Map();
  for (const entry of candidates) {
    if (!sameScope(entry)) continue;
    if (exactPlanRead(entry)) {
      const row = planRowOf(entry);
      if (row && Array.isArray(row.tasks)) {
        for (const task of row.tasks) if (task && task.planId === planId && expected.has(task.id)) collected.set(task.id, task);
      }
    }
    if (scopedTaskRead(entry)) {
      const rows = taskRowsOf(entry);
      if (rows) for (const task of rows) if (task && task.planId === planId && expected.has(task.id)) collected.set(task.id, task);
    }
  }
  const complete = planEvidence.length > 0 && collected.size === expected.size;
  return {
    complete, txId, lastWriteIndex, commitIndex, lastWriteMethod: lastWriteIndex >= 0 ? `${segment[lastWriteIndex].model}.${segment[lastWriteIndex].method}` : null,
    collectedTaskIds: [...collected.keys()].sort(),
    planEvidence: planEvidence.map((entry) => `${entry.client}:${entry.model}.${entry.method}@${entry.index}`),
    taskEvidence: taskEvidence.map((entry) => `${entry.client}:${entry.model}.${entry.method}@${entry.index}`),
    candidates: candidates.map((entry) => `${entry.client}:${entry.model}.${entry.method}@${entry.index}`),
    tail: segment.slice(lastWriteIndex + 1, commitIndex).map((entry) => `${entry.client}:${entry.model}.${entry.method}${entry.result === undefined ? '' : '(result)'}`),
  };
}

// PF-R2-02: write-presence must be asserted as a boolean, never compared to a message string.
function businessWritesBefore(store, position) {
  return store.trace.slice(0, position).filter((entry) => (WRITE_METHODS[entry.model] ?? []).includes(entry.method)).length;
}
function hasBusinessWriteBefore(store, position) {
  return businessWritesBefore(store, position) > 0;
}

// PF-R1-02: scope used by the ET-34c/d injection hooks. It must match ONLY the exact final
// target read (same operation/tx, after the summary write), never a mere userId/ACTIVE/partial read.
function isExactTargetRead(entry, { planId, userId, requireTxId }) {
  if (!entry || entry.client !== 'tx' || !Number.isInteger(entry.txId)) return false;
  if (requireTxId !== undefined && entry.txId !== requireTxId) return false; // PF-R2-03: same tx only
  // Only an exact target-plan read (single id, inside the transaction) may trigger injection:
  // userId-only, ACTIVE-only, unrelated-plan, mixed-id and isolated single-task reads never do.
  if (entry.model !== 'studyPlan') return false;
  const where = hookWhere(entry);
  if (where.id !== planId) return false;
  if (where.userId !== undefined && where.userId !== userId) return false;
  return true;
}
test('ET-01 first review with no container creates exactly one fallback and three real target tasks', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  const result = await service.generatePostExamReviewTasks('s1', USER);
  const plans = [...store.state.plans.values()];
  assert.equal(plans.length, 1, 'exactly one container is created');
  const plan = plans[0];
  assert.equal(plan.userId, USER);
  assert.equal(plan.status, 'ACTIVE');
  const reviewRows = [...store.state.tasks.values()].filter((task) => task.mode === '考后复盘').sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(reviewRows.map((task) => task.id), [postExamTaskId('s1', 1), postExamTaskId('s1', 2), postExamTaskId('s1', 3)]);
  assert.equal(reviewRows.every((task) => task.planId === plan.id), true);
  assert.equal(store.state.reviews.size, 1);
  assert.equal(result.userId, USER);
  assert.equal(result.days.length, 3);
});

test('ET-02 the created container persists the full EXAM_FALLBACK key bound to its real id', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  await service.generatePostExamReviewTasks('s1', USER);
  const plan = [...store.state.plans.values()][0];
  const creates = callsOf(store, 'studyPlan', 'create');
  assert.equal(creates.length, 1);
  const data = creates[0].args.data;
  assert.equal(data.generationKey, `SEVEN_DAY:v1:EXAM_FALLBACK:${plan.id}`);
  assert.equal(data.generationKey, `SEVEN_DAY:v1:EXAM_FALLBACK:${data.id}`);
  assert.equal(plan.generationKey, `SEVEN_DAY:v1:EXAM_FALLBACK:${plan.id}`);
});

test('ET-03 the created container keeps source strictly null on the persisted row', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  await service.generatePostExamReviewTasks('s1', USER);
  const plan = [...store.state.plans.values()][0];
  assert.equal(plan.source, null);
  assert.equal(Object.prototype.hasOwnProperty.call(plan, 'source'), true);
});

test('ET-04 generating twice for the same exam keeps one summary, no duplicate tasks and stable ownership', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  await service.generatePostExamReviewTasks('s1', USER);
  const firstPlanId = [...store.state.plans.values()][0].id;
  const firstTaskIds = [...store.state.tasks.values()].map((task) => task.id).sort();
  await service.generatePostExamReviewTasks('s1', USER);
  assert.equal([...store.state.plans.values()].length, 1);
  assert.equal([...store.state.plans.values()][0].id, firstPlanId);
  assert.deepEqual([...store.state.tasks.values()].map((task) => task.id).sort(), firstTaskIds);
  assert.equal(store.state.reviews.size, 1);
  const summary = [...store.state.reviews.values()][0];
  assert.equal(summary.sessionId, 's1');
  assert.equal(summary.days.length, 3);
  const reviewRows = [...store.state.tasks.values()].filter((task) => task.mode === '考后复盘');
  assert.equal(reviewRows.length, 3);
  assert.equal(reviewRows.every((task) => task.planId === firstPlanId), true);
});

test('ET-05 reusing a legal ONBOARDING container creates no new plan and keeps its key', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const repo = new ExamReviewPlanRepository(store.prisma);
  const before = store.state.plans.get('plan-on').generationKey;
  const result = await repo.saveActionablePlan(makeReviewInput('s1', USER, { fallbackPlan: makeFallbackPlan('fp-unused', USER) }));
  assert.equal([...store.state.plans.values()].length, 1);
  assert.equal(store.state.plans.get('plan-on').generationKey, before);
  assert.equal(result.studyPlan.id, 'plan-on');
  const reviewRows = [...store.state.tasks.values()].filter((task) => task.mode === '考后复盘');
  assert.equal(reviewRows.length, 3);
  assert.equal(reviewRows.every((task) => task.planId === 'plan-on'), true);
});

test('ET-06 reusing a legal ROLLOVER container keeps its original identity', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-ro', generationKey: reviewKey('ROLLOVER', 'plan-ro'), tasks: makeFallbackPlan('plan-ro').tasks });
  seedPaperSession(store, { id: 's1' });
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));
  assert.equal([...store.state.plans.values()].length, 1);
  assert.equal(store.state.plans.get('plan-ro').generationKey, reviewKey('ROLLOVER', 'plan-ro'));
  assert.equal(store.state.plans.get('plan-ro').status, 'ACTIVE');
  assert.equal([...store.state.tasks.values()].filter((task) => task.mode === '考后复盘').every((task) => task.planId === 'plan-ro'), true);
});

test('ET-07 reusing a legal EXAM_FALLBACK container does not rebuild it', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-fb', generationKey: reviewKey('EXAM_FALLBACK', 'plan-fb'), tasks: makeFallbackPlan('plan-fb').tasks });
  seedPaperSession(store, { id: 's1' });
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));
  assert.equal([...store.state.plans.values()].length, 1);
  assert.equal(store.state.plans.get('plan-fb').generationKey, reviewKey('EXAM_FALLBACK', 'plan-fb'));
  assert.equal(callsOf(store, 'studyPlan', 'create').length, 0);
});

test('ET-08 two exams in the same container keep separate summaries and three tasks each', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  seedPaperSession(store, { id: 's2' });
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));
  const s1Summary = structuredClone([...store.state.reviews.values()].find((row) => row.sessionId === 's1'));
  await repo.saveActionablePlan(makeReviewInput('s2'));
  assert.equal([...store.state.plans.values()].length, 1);
  assert.equal(store.state.reviews.size, 2);
  const s1After = [...store.state.reviews.values()].find((row) => row.sessionId === 's1');
  assert.deepEqual(s1After.days, s1Summary.days, 'the first exam summary must not be overwritten');
  for (const sessionId of ['s1', 's2']) {
    const rows = [...store.state.tasks.values()].filter((task) => task.id.startsWith(`exam-review-${sessionId}-day-`));
    assert.equal(rows.length, 3, sessionId);
    assert.equal(rows.every((task) => task.planId === 'plan-on'), true);
  }
});

test('ET-09 T1: a new instance re-reads the real container and summary from persistence, not from A caches, and A persists the full key', async () => {
  const store = createExamStore();
  const a = createExamHarness(store);
  attachPaperToService(a.service, store, { id: 's1' });
  await a.service.generatePostExamReviewTasks('s1', USER);
  const taskIdsAfterA = [...store.state.tasks.values()].map((task) => task.id).sort();
  const container = [...store.state.plans.values()][0];
  assert.equal(container.generationKey, `SEVEN_DAY:v1:EXAM_FALLBACK:${container.id}`, 'A must persist the full EXAM_FALLBACK key on the real container');

  const b = createExamHarness(store);
  attachPaperToService(b.service, store, { id: 's1' });
  assert.equal(b.service.examReviewPlans.size, 0, 'B starts with an empty review cache');
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'B starts with an empty plan cache');
  const loadedSummaries = await new ExamReviewPlanRepository(store.prisma).loadAll();
  for (const [sessionId, plan] of loadedSummaries) b.service.examReviewPlans.set(sessionId, plan);
  const loadedOnboarding = await new OnboardingPlanRepository(store.prisma).load();
  for (const [userId, plan] of loadedOnboarding.plans) b.service.sevenDayPlansByUser.set(userId, plan);
  assert.equal(b.service.examReviewPlans.get('s1').days.length, 3);
  assert.notEqual(a.service.examReviewPlans, b.service.examReviewPlans);

  await b.service.generatePostExamReviewTasks('s1', USER);
  assert.equal([...store.state.plans.values()].length, 1);
  assert.deepEqual([...store.state.tasks.values()].map((task) => task.id).sort(), taskIdsAfterA);
  assert.equal(store.state.reviews.size, 1);
  assert.equal(b.service.examReviewPlans.get('s1').days.length, 3);
});

test('ET-09b dual instances restore a pre-seeded legal container and its key without depending on A cache', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-fb', generationKey: reviewKey('EXAM_FALLBACK', 'plan-fb'), tasks: makeFallbackPlan('plan-fb').tasks });
  seedReview(store, 's1', USER);
  seedPaperSession(store, { id: 's1' });
  const a = createExamHarness(store);
  const b = createExamHarness(store);
  assert.notEqual(a.service, b.service);
  assert.notEqual(a.service.sevenDayPlansByUser, b.service.sevenDayPlansByUser);
  assert.equal(b.service.sevenDayPlansByUser.size, 0);
  const loadedForA = await new OnboardingPlanRepository(store.prisma).load();
  for (const [userId, plan] of loadedForA.plans) a.service.sevenDayPlansByUser.set(userId, plan);
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'loading A must not populate B');
  assert.equal(a.service.sevenDayPlansByUser.get(USER).id, 'plan-fb');
  assert.equal(store.state.plans.get('plan-fb').generationKey, reviewKey('EXAM_FALLBACK', 'plan-fb'));
  const loadedForB = await new OnboardingPlanRepository(store.prisma).load();
  for (const [userId, plan] of loadedForB.plans) b.service.sevenDayPlansByUser.set(userId, plan);
  assert.equal(b.service.sevenDayPlansByUser.get(USER).id, 'plan-fb');
  assert.notEqual(a.service.sevenDayPlansByUser.get(USER), b.service.sevenDayPlansByUser.get(USER));
});

test('ET-10 non-database branch keeps the in-memory merge with zero database calls', async () => {
  const store = createExamStore();
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  let result;
  try {
    const repo = new ExamReviewPlanRepository(store.prisma);
    assert.equal(repo.enabled, false);
    result = await repo.saveActionablePlan(makeReviewInput('s1'));
  } finally {
    if (previous !== undefined) process.env.DATABASE_URL = previous;
  }
  assert.equal(store.trace.length, 0, 'the non-database branch must not call any delegate');
  assert.equal(result.reviewPlan.userId, USER);
  assert.equal(result.reviewPlan.days.length, 3);
  const reviewIds = new Set(result.reviewPlan.days.map((day) => day.taskId));
  assert.equal(result.studyPlan.tasks.filter((task) => reviewIds.has(task.id)).length, 3);
  for (const day of result.reviewPlan.days) {
    const row = result.studyPlan.tasks.find((task) => task.id === day.taskId);
    assert.equal(row.scheduledDate, day.date, 'the in-memory result keeps task date and summary date consistent');
  }
});

test('ET-11 a historical key-less ACTIVE container is never written to or replaced', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'hist', generationKey: null, tasks: makeFallbackPlan('hist').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof ConflictException, `expected a conflict, actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before, 'no write may happen');
  assert.equal(writeCalls(store).length, 0);
  assert.equal(store.state.plans.get('hist').generationKey, null);
});

test('ET-12 complete review evidence cannot authorize a key-less container', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'hist', generationKey: null, tasks: makeFallbackPlan('hist').tasks });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof ConflictException, `expected a conflict, actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
  assert.equal(store.state.plans.get('hist').generationKey, null);
});

test('ET-13 a container whose key names a different plan id is refused', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-x', generationKey: reviewKey('EXAM_FALLBACK', 'plan-OTHER'), tasks: makeFallbackPlan('plan-x').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => error instanceof ConflictException);
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
});

for (const [suffix, key] of [
  ['a', 'SEVEN_DAY:v2:EXAM_FALLBACK:plan-x'],
  ['b', 'OTHER:v1:EXAM_FALLBACK:plan-x'],
  ['c', 'SEVEN_DAY:v1:EXAM_FALLBACK:plan-x:extra'],
  ['d', 'SEVEN_DAY:v1:EXAM_FALLBACK:plan-x '],
  ['e', 'seven_day:v1:EXAM_FALLBACK:plan-x'],
]) {
  test(`ET-14${suffix} invalid generation identity is refused: ${key}`, async () => {
    const store = createExamStore();
    seedPlan(store, { id: 'plan-x', generationKey: key, tasks: makeFallbackPlan('plan-x').tasks });
    seedPaperSession(store, { id: 's1' });
    const before = snapshotState(store);
    const repo = new ExamReviewPlanRepository(store.prisma);
    await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => error instanceof ConflictException, key);
    assert.deepEqual(snapshotState(store), before, key);
    assert.equal(writeCalls(store).length, 0, key);
  });
}

test('ET-15 two writable candidates are refused instead of guessing the newest createdAt', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-old', generationKey: reviewKey('ONBOARDING', 'plan-old'), tasks: makeFallbackPlan('plan-old').tasks, createdAt: new Date('2026-01-01T00:00:00.000Z') });
  seedPlan(store, { id: 'plan-new', generationKey: reviewKey('EXAM_FALLBACK', 'plan-new'), tasks: makeFallbackPlan('plan-new').tasks, createdAt: new Date('2026-02-01T00:00:00.000Z') });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => error instanceof ConflictException);
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-16 an unknown historical container is not bypassed. No second container may be created', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'hist', generationKey: null, tasks: makeFallbackPlan('hist').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => error instanceof ConflictException);
  assert.deepEqual(snapshotState(store), before);
  assert.equal([...store.state.plans.values()].filter((plan) => plan.userId === USER).length, 1);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-17 a cache pointing at an archived plan id must not revive, recreate or write the archived row', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'archived-x', generationKey: reviewKey('ONBOARDING', 'archived-x'), status: 'ARCHIVED', tasks: makeFallbackPlan('archived-x').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1', USER, { fallbackPlan: makeFallbackPlan('archived-x') })), (error) => {
    assert.ok(error instanceof ConflictException, `expected a conflict, actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before, 'the archived row and all rows stay exactly as they were');
  assert.equal(store.state.plans.get('archived-x').status, 'ARCHIVED');
  assert.equal(writeCalls(store).length, 0);
});

test('ET-18a T1: a stale cache cannot override a persisted ownership change. The call is refused as a conflict', async () => {
  const store = createExamStore();
  const a = createExamHarness(store);
  attachPaperToService(a.service, store, { id: 's1' });
  // ---- preparation: A really generates once and holds the old cache ----
  await a.service.generatePostExamReviewTasks('s1', USER);
  const containerId = [...store.state.plans.values()][0].id;
  assert.equal(store.state.reviews.size, 1, 'preparation created the review summary');
  assert.equal([...store.state.tasks.values()].filter((task) => task.mode === '考后复盘').length, 3, 'preparation created the three review tasks');
  assert.equal([...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE').length, 1, 'preparation created the target container');
  const prepWrites = writeCalls(store).length;
  assert.ok(prepWrites > 0, 'preparation must contain real business writes');
  // B: independent Service + Repository + cache containers over the same persistent substitute.
  const b = createExamHarness(store);
  assert.notEqual(a.service, b.service, 'A and B must be different service instances');
  assert.notEqual(a.erp, b.erp, 'A and B must use different repository instances');
  assert.notEqual(a.service.sevenDayPlansByUser, b.service.sevenDayPlansByUser, 'plan caches must be different containers');
  assert.notEqual(a.service.examReviewPlans, b.service.examReviewPlans, 'review caches must be different containers');
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'B starts with an empty plan cache');
  assert.equal(b.service.examReviewPlans.size, 0, 'B starts with an empty review cache');
  // B reads the persisted target by itself through a real repository instance.
  const bLoadStart = store.trace.length;
  const bOnboarding = await new OnboardingPlanRepository(store.prisma).load();
  for (const [userId, plan] of bOnboarding.plans) b.service.sevenDayPlansByUser.set(userId, plan);
  const bReviews = await new ExamReviewPlanRepository(store.prisma).loadAll();
  for (const [sessionId, plan] of bReviews) b.service.examReviewPlans.set(sessionId, plan);
  const bReads = store.trace.slice(bLoadStart);
  assert.ok(bReads.some((e) => e.model === 'studyPlan' && e.method === 'findMany' && e.client === 'root'), 'B must read the plan persistence itself');
  assert.ok(bReads.some((e) => e.model === 'examReviewPlan' && e.method === 'findMany' && e.client === 'root'), 'B must read the summary persistence itself');
  assert.equal(b.service.sevenDayPlansByUser.get(USER).id, containerId);
  const persistedSummary = [...store.state.reviews.values()].find((row) => row.sessionId === 's1');
  assert.ok(persistedSummary, 'the persisted summary must exist');
  assert.deepEqual(b.service.examReviewPlans.get('s1').days, persistedSummary.days);
  assert.equal(a.service.sevenDayPlansByUser.get(USER).userId, USER, 'A cache still says USER owns the plan');
  assert.notEqual(a.service.sevenDayPlansByUser.get(USER), b.service.sevenDayPlansByUser.get(USER));
  // Controlled committed ownership change: ONLY the persistent substitute row changes
  // (no production ownership transfer is claimed; B did not perform it).
  store.state.plans.get(containerId).userId = OTHER;
  assert.notEqual(a.service.sevenDayPlansByUser.get(USER).userId, store.state.plans.get(containerId).userId, 'the stale cache and the real row now differ');
  assert.equal(b.service.sevenDayPlansByUser.get(USER).userId, USER, 'B cache also stays stale; it is not auto-synced');
  // ---- boundary: everything above is preparation; the second request starts here ----
  const before = snapshotState(store);
  const traceStart = store.trace.length;
  const writeBase = writeCalls(store).length;
  const cacheBefore = structuredClone({
    plans: [...a.service.sevenDayPlansByUser.entries()], reviews: [...a.service.examReviewPlans.entries()],
  });
  let outcome = 'resolved';
  try { await a.service.generatePostExamReviewTasks('s1', USER); } catch (error) { outcome = error; }
  const slice = store.trace.slice(traceStart);
  const newWrites = slice.filter((entry) => (WRITE_METHODS[entry.model] ?? []).includes(entry.method));
  const sessionReads = slice.filter((entry) => entry.model === 'learningSession' && entry.method === 'findFirst');
  const planReads = slice.filter((entry) => entry.model === 'studyPlan' && !['create', 'update', 'updateMany'].includes(entry.method));
  const lockCalls = slice.filter((entry) => entry.model === '$executeRaw' && /pg_advisory_xact_lock/.test(entry.args.sql));
  assert.ok(slice.length > 0, 'the second request must produce its own trace slice');
  assert.ok(sessionReads.length > 0 && sessionReads.every((e) => e.args.where.id === 's1' && e.client === 'tx'), 'the second request reads the target session inside its transaction');
  assert.ok(planReads.length > 0 && planReads.every((e) => e.client === 'tx'), 'the second request reads candidate plans inside its transaction');
  assert.ok(lockCalls.length > 0, 'the second request takes the user lock');
  assert.deepEqual(snapshotState(store), before, 'the other owner plan is untouched and no new plan appears');
  assert.equal(store.state.plans.get(containerId).userId, OTHER);
  assert.deepEqual(structuredClone({
    plans: [...a.service.sevenDayPlansByUser.entries()], reviews: [...a.service.examReviewPlans.entries()],
  }), cacheBefore, 'failure must not publish a new cache');
  assert.ok(outcome instanceof ConflictException, `expected a conflict, actual=${outcome === 'resolved' ? outcome : `${outcome?.constructor?.name}:${outcome?.message}`}; sliceReads=${sessionReads.length + planReads.length}; sliceWriteAttempts=${JSON.stringify(newWrites.map((e) => `${e.client}:${e.model}.${e.method}`))}; baseWrites=${writeBase}`);
  assert.equal(newWrites.length, 0, `the failing second request must attempt no business write; actual=${JSON.stringify(newWrites.map((e) => `${e.client}:${e.model}.${e.method}`))}`);
  assert.equal(writeCalls(store).length, writeBase, 'the cumulative write count must not grow (no reset, no filtering)');
  assert.equal(newWrites.every((entry) => entry.client === 'tx' || entry.client === 'root'), true);
});
test('ET-18b T1: a stale cache claiming another user\'s plan as this user\'s fallback is refused', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', userId: OTHER, generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on', OTHER).tasks });
  seedPaperSession(store, { id: 's1' });
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  service.sevenDayPlansByUser.set(USER, makeFallbackPlan('plan-on', USER));
  const before = snapshotState(store);
  await assert.rejects(service.generatePostExamReviewTasks('s1', USER), (error) => {
    assert.ok(error instanceof ConflictException, `expected a conflict, actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.plans.get('plan-on').userId, OTHER);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-19 another user exam is refused with the real permission error and zero writes', async () => {
  const store = createExamStore();
  seedPaperSession(store, { id: 's1', userId: OTHER });
  const { service } = createExamHarness(store);
  const otherSession = store.state.sessions.get('s1');
  service.practiceSessions.set('s1', otherSession);
  const before = snapshotState(store);
  await assert.rejects(service.generatePostExamReviewTasks('s1', USER), (error) => {
    assert.ok(error instanceof ForbiddenException, `expected 403 Forbidden, actual=${error?.constructor?.name}:${error?.message}`);
    assert.equal(error.getStatus(), 403);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-20a an uncompleted paper session never generates review tasks', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  const { session, questions } = seedPaperSession(store, { id: 's1', completed: false });
  service.practiceSessions.set('s1', session);
  for (const question of questions) {
    service.records.push({ id: `r-${question.id}`, userId: USER, sessionId: 's1', questionId: question.id, knowledgePointId: question.knowledgePointIds[0], correct: true, timeSpentSec: 30, expectedTimeSec: 60 });
  }
  const before = snapshotState(store);
  await assert.rejects(service.generatePostExamReviewTasks('s1', USER), (error) => {
    assert.ok(error instanceof BadRequestException, `actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-20b a non-paper session never generates review tasks', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  const { session, questions } = seedPaperSession(store, { id: 's1', type: 'practice_set' });
  service.practiceSessions.set('s1', session);
  for (const question of questions) {
    service.records.push({ id: `r-${question.id}`, userId: USER, sessionId: 's1', questionId: question.id, knowledgePointId: question.knowledgePointIds[0], correct: true, timeSpentSec: 30, expectedTimeSec: 60 });
  }
  const before = snapshotState(store);
  await assert.rejects(service.generatePostExamReviewTasks('s1', USER), (error) => {
    assert.ok(error instanceof BadRequestException, `actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-21 an existing summary owned by another user is never overwritten, even when its tasks are missing', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', OTHER);
  const otherSummary = structuredClone(store.state.reviews.get('rv-s1'));
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1', USER)), (error) => {
    assert.ok(error instanceof ConflictException, `expected a conflict, actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.deepEqual(store.state.reviews.get('rv-s1'), otherSummary);
  assert.equal(store.state.reviews.get('rv-s1').userId, OTHER);
  assert.equal(writeCalls(store).length, 0);
});
test('ET-22 an unrelated study task whose ID equals a review task ID keeps the original 400 and leaves no residue', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-arch', generationKey: null, status: 'ARCHIVED', tasks: [makeTask('exam-review-s1-day-1', 'plan-arch', { mode: '练习' })] });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof BadRequestException, `actual=${error?.constructor?.name}:${error?.message}`);
    assert.equal(error.getStatus(), 400);
    assert.match(error.message, /Post-exam review task ID belongs to another study plan/);
    return true;
  });
  assert.deepEqual(snapshotState(store), before, 'no partial writes may remain');
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-arch');
  assert.equal(store.state.reviews.size, 0);
});

test('ET-23 another user task collision keeps the original task, summary and ownership', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-other', userId: OTHER, status: 'ARCHIVED', tasks: [makeReviewTask('s1', 1)] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof BadRequestException, `actual=${error?.constructor?.name}:${error?.message}`);
    assert.match(error.message, /Post-exam review task ID belongs to another study plan/);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-other');
  assert.equal(store.state.plans.get('plan-other').userId, OTHER);
});

test('ET-24 a score-center plan holding a review task never causes cross-source reschedule, creation, migration or cache pollution', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-sc', source: 'score-center', generationKey: null, tasks: [makeReviewTask('s1', 1), makeTask('sc-task', 'plan-sc', { scheduledDate: dateKey(1) })] });
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof ConflictException, `actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before, 'score-center tasks and the legal plan stay untouched');
  assert.equal(writeCalls(store).length, 0);
});

for (const source of ['study-agent', 'transfer-probe']) {
  const suffix = source === 'study-agent' ? 'a' : 'b';
  test(`ET-25${suffix} a ${source} container never gains write authority`, async () => {
    const store = createExamStore();
    seedPlan(store, { id: 'plan-x', source, generationKey: reviewKey('EXAM_FALLBACK', 'plan-x'), tasks: makeFallbackPlan('plan-x').tasks });
    seedPaperSession(store, { id: 's1' });
    const before = snapshotState(store);
    const repo = new ExamReviewPlanRepository(store.prisma);
    await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
      assert.ok(error instanceof ConflictException, `${source} actual=${error?.constructor?.name}:${error?.message}`);
      return true;
    });
    assert.deepEqual(snapshotState(store), before, source);
    assert.equal([...store.state.plans.values()].length, 1, `${source}: no second container`);
    assert.equal(writeCalls(store).length, 0, source);
  });
}

test('ET-26 an Action-bound review task in an authorizable archived container is never migrated; the Action query is verified', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-old', status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-old'), tasks: [makeReviewTask('s1', 1)] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  store.state.actions.set('act-1', { id: 'act-1', studyTaskId: 'exam-review-s1-day-1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  let outcome = 'resolved';
  try { await repo.saveActionablePlan(makeReviewInput('s1')); } catch (error) { outcome = error; }
  const actionQueries = callsOf(store, 'recommendationAction', 'findMany');
  assert.equal(actionQueries.length, 1, 'the Action binding query must really run once');
  assert.deepEqual(actionQueries[0].args.where, { studyTaskId: { in: ['exam-review-s1-day-1', 'exam-review-s1-day-2', 'exam-review-s1-day-3'] } });
  assert.ok(outcome instanceof ConflictException, `an Action-bound task must be refused with a conflict; actual=${outcome === 'resolved' ? outcome : `${outcome?.constructor?.name}:${outcome?.message}`}`);
  assert.match(outcome.message, /Action/i);
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-old');
});

const draftMalformedCases = [
  ['a', 'dayIndex 0', (days) => days.map((day, i) => (i === 0 ? { ...day, dayIndex: 0 } : day)), /dayIndex/i],
  ['b', 'duplicate dayIndex', (days) => [days[0], days[0], days[2]], /duplicate|重复|dayIndex/i],
  ['c', 'duplicated taskId', (days) => [days[0], { ...days[1], taskId: days[0].taskId }, days[2]], /duplicate|重复|taskId|task id/i],
  ['d', 'days not an array', () => 'not-an-array', /days/i],
  ['e', 'days entry null', (days) => [null, days[1], days[2]], /day|entry|条目/i],
];
for (const [suffix, label, mutate, pattern] of draftMalformedCases) {
  test(`ET-27${suffix} draft with malformed days is refused explicitly, never a TypeError (${label})`, async () => {
    const store = createExamStore();
    seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
    seedPaperSession(store, { id: 's1' });
    const before = snapshotState(store);
    const repo = new ExamReviewPlanRepository(store.prisma);
    const input = makeReviewInput('s1');
    const malformed = mutate(input.reviewPlan.days);
    input.reviewPlan = { ...input.reviewPlan, days: malformed };
    let caught = null;
    try { await repo.saveActionablePlan(input); } catch (error) { caught = error; }
    assert.ok(caught !== null, `${label}: must be rejected`);
    assert.equal(caught instanceof TypeError, false, `${label}: a TypeError is not a business rejection (${caught?.message})`);
    assert.ok(caught instanceof ConflictException || caught instanceof BadRequestException, `${label}: actual=${caught?.constructor?.name}:${caught?.message}`);
    assert.match(caught.message, pattern, label);
    assert.deepEqual(snapshotState(store), before, label);
    assert.equal(writeCalls(store).length, 0, label);
  });
}

const persistedAbnormalCases = [
  ['a', 'persisted dayIndex 0', (days) => days.map((day, i) => (i === 0 ? { ...day, dayIndex: 0 } : day)), /dayIndex|day index|索引/i],
  ['b', 'persisted duplicate dayIndex', (days) => [days[0], { ...days[1], dayIndex: 1 }, days[2]], /duplicate|重复|dayIndex|索引/i],
  ['c', 'persisted duplicate taskId', (days) => [days[0], { ...days[1], taskId: days[0].taskId }, days[2]], /duplicate|重复|taskId|task id/i],
  ['d', 'persisted days not an array', () => 'not-an-array', /days|数组|摘要|summary/i],
  ['e', 'persisted null day entry', (days) => [null, days[1], days[2]], /day|entry|条目|摘要|summary/i],
  ['f', 'persisted summary binds the wrong deterministic task id', (days) => days.map((day) => ({ ...day, taskId: day.taskId.replace('-day-1', '-day-9').replace('-day-2', '-day-8').replace('-day-3', '-day-7') })), /taskId|task id|deterministic|确定性/i],
];
for (const [suffix, label, mutate, pattern] of persistedAbnormalCases) {
  test(`ET-27p${suffix} persisted abnormal summary is refused with a legal draft: ${label}`, async () => {
    const store = createExamStore();
    seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
    seedPaperSession(store, { id: 's1' });
    seedReview(store, 's1', USER, { days: mutate(makeDays('s1')) });
    const persistedBefore = structuredClone(store.state.reviews.get('rv-s1'));
    const before = snapshotState(store);
    const repo = new ExamReviewPlanRepository(store.prisma);
    const input = makeReviewInput('s1'); // draft is fully legal; only the persisted summary is abnormal
    // EF-06: capture what the transaction really read and the copy it received.
    const reads = [];
    const returnedRows = [];
    const matchesTarget = (args) => ((args ?? [])[0]?.where ?? {}).sessionId === 's1';
    store.hook.fn = async ({ client, model, method, args }) => {
      if (client === 'tx' && model === 'examReviewPlan' && method === 'findUnique' && matchesTarget(args)) {
        reads.push(structuredClone((args ?? [])[0]));
      }
    };
    store.hook.after = async ({ client, model, method, args, result }) => {
      if (client === 'tx' && model === 'examReviewPlan' && method === 'findUnique' && matchesTarget(args)) {
        returnedRows.push(structuredClone(result));
      }
    };
    let caught = null;
    try { await repo.saveActionablePlan(input); } catch (error) { caught = error; } finally { store.hook.fn = null; store.hook.after = null; }
    assert.ok(reads.length >= 1, `${label}: the transaction must read the persisted summary for sessionId=s1; actual reads=${reads.length}`);
    assert.equal(reads[0].where.sessionId, 's1', `${label}: target sessionId read`);
    assert.ok(returnedRows.length >= 1, `${label}: the read must return a row copy`);
    const observedRow = returnedRows[0];
    assert.ok(observedRow, `${label}: observed row must be non-null`);
    assert.equal(observedRow.userId, USER, `${label}: the observed row carries the real owner`);
    assert.deepEqual(observedRow.days, persistedBefore.days, `${label}: the observed days equal the pre-write abnormal fixture`);
    assert.ok(caught !== null, `${label}: must be rejected`);
    assert.equal(caught instanceof TypeError, false, `${label}: TypeError is not a business rejection (${caught?.message})`);
    assert.ok(caught instanceof ConflictException || caught instanceof BadRequestException, `${label}: actual=${caught?.constructor?.name}:${caught?.message}`);
    assert.match(caught.message, pattern, label);
    assert.deepEqual(store.state.reviews.get('rv-s1'), persistedBefore, `${label}: the abnormal summary is not overwritten`);
    assert.deepEqual(snapshotState(store), before, label);
    assert.equal(writeCalls(store).length, 0, label);
    assert.equal(store.state.plans.get('plan-on').generationKey, reviewKey('ONBOARDING', 'plan-on'));
  });
}

test('ET-28a a forged deterministic id in the draft cannot authorize a review write', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  const input = makeReviewInput('s1');
  input.reviewPlan = { ...input.reviewPlan, days: input.reviewPlan.days.map((day, i) => (i === 0 ? { ...day, taskId: 'exam-review-s1-day-9' } : day)) };
  input.reviewTasks = input.reviewPlan.days.map((day) => makeReviewTask('s1', day.dayIndex, day.date));
  input.reviewTasks[0] = { ...input.reviewTasks[0], id: 'exam-review-s1-day-9' };
  await assert.rejects(repo.saveActionablePlan(input), (error) => {
    assert.ok(error instanceof ConflictException, `forged id actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(writeCalls(store).length, 0);
});

test('ET-28b a draft whose day date differs from the task date cannot authorize a review write', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  const input = makeReviewInput('s1');
  input.reviewPlan = { ...input.reviewPlan, days: input.reviewPlan.days.map((day, i) => (i === 0 ? { ...day, date: '2030-01-01' } : day)) };
  input.reviewTasks[0] = { ...input.reviewTasks[0], scheduledDate: dateKey(1) };
  await assert.rejects(repo.saveActionablePlan(input), (error) => {
    assert.ok(error instanceof ConflictException || error instanceof BadRequestException, `date mismatch actual=${error?.constructor?.name}:${error?.message}`);
    assert.match(error.message, /date|日期/i);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
});

test('ET-29 an archived completed review task keeps its id, planId, status, timestamps and date', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, {
    id: 'plan-old', status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-old'),
    tasks: [makeReviewTask('s1', 1, dateKey(1), { status: 'completed', completed: true, completedAt: new Date('2026-02-01T00:00:00.000Z'), startedAt: new Date('2026-02-01T00:00:00.000Z'), postponeCount: 2 })],
  });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const archivedBefore = structuredClone(store.state.tasks.get('exam-review-s1-day-1'));
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));
  const after = store.state.tasks.get('exam-review-s1-day-1');
  assert.deepEqual(after, archivedBefore, 'a completed historical review task must stay exactly as it was');
  assert.equal(after.planId, 'plan-old');
  assert.equal(after.status, 'completed');
  assert.equal([...store.state.tasks.values()].filter((task) => task.id === 'exam-review-s1-day-1').length, 1);
});

test('ET-30 an authorized pending review task in a legal archived container migrates conditionally with its original id and status', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-old', status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-old'), tasks: [makeReviewTask('s1', 1, dateKey(1), { status: 'pending', postponeCount: 1 })] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const repo = new ExamReviewPlanRepository(store.prisma);
  const before = snapshotState(store);
  const result = await repo.saveActionablePlan(makeReviewInput('s1'));
  const row = store.state.tasks.get('exam-review-s1-day-1');
  assert.equal(row.id, 'exam-review-s1-day-1');
  assert.equal(row.planId, 'plan-on');
  assert.equal(row.status, 'pending');
  assert.equal(row.postponeCount, 1);
  assert.equal([...store.state.tasks.values()].filter((task) => task.id === 'exam-review-s1-day-1').length, 1, 'no duplicate row');
  const summaryDay = [...store.state.reviews.values()].find((item) => item.sessionId === 's1').days.find((day) => day.taskId === 'exam-review-s1-day-1');
  assert.equal(summaryDay.date, row.scheduledDate);
  assert.equal(result.reviewPlan.days.find((day) => day.dayIndex === 1).date, row.scheduledDate);
  // ER-01: state correctness alone is not proof of a safe conditional migration.
  const taskWrites = store.trace.filter((entry) => entry.model === 'studyTask' && ['update', 'updateMany'].includes(entry.method));
  const hit = taskWrites.find((entry) => {
    const where = entry.args.where ?? {};
    const ids = typeof where.id === 'string' ? [where.id] : (where.id?.in ?? []);
    return ids.includes('exam-review-s1-day-1') && where.planId === 'plan-old';
  });
  assert.ok(hit, `the migration write must name the original planId and target task; actual writes=${JSON.stringify(taskWrites.map((entry) => entry.args.where))}`);
  assert.ok(hit.args.where.status !== undefined, 'the migration where must also carry the task status guard');
  assert.equal(hit.args.data.planId, 'plan-on');
  assert.ok(before.tasks.has('exam-review-s1-day-1'));
});

test('ET-31a legal identity but no persisted summary cannot migrate on task name alone', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-old', status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-old'), tasks: [makeReviewTask('s1', 1)] });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  let caught = null;
  try { await repo.saveActionablePlan(makeReviewInput('s1')); } catch (error) { caught = error; }
  assert.ok(caught instanceof ConflictException || caught instanceof BadRequestException, `must be refused, actual=${caught?.constructor?.name}:${caught?.message}`);
  assert.match(caught.message, /summary|摘要|evidence|missing|persisted/i, 'the reason must name the missing persisted summary evidence');
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-old');
});

test('ET-31b legal identity but another user\'s archived container cannot migrate across users (409)', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-other', userId: OTHER, status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-other'), tasks: [makeReviewTask('s1', 1)] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  let caught = null;
  try { await repo.saveActionablePlan(makeReviewInput('s1')); } catch (error) { caught = error; }
  assert.ok(caught instanceof ConflictException, `ownership safety conflict must be a 409 conflict, actual=${caught?.constructor?.name}:${caught?.message}`);
  assert.match(caught.message, /owner|another user|其他用户|归属/i);
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-other');
});

test('ET-31c a key-less archived container with complete evidence is still refused and never back-filled', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-old', status: 'ARCHIVED', generationKey: null, tasks: [makeReviewTask('s1', 1)] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof ConflictException, `key-less evidence must conflict, actual=${error?.constructor?.name}:${error?.message}`);
    assert.match(error.message, /identity|key|键|身份/i);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-old');
  assert.equal(store.state.plans.get('plan-old').generationKey, null);
});

test('ET-31d an archived container whose key is bound to another id is refused as an identity mismatch', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-old', status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-OTHER'), tasks: [makeReviewTask('s1', 1)] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  const before = snapshotState(store);
  const repo = new ExamReviewPlanRepository(store.prisma);
  await assert.rejects(repo.saveActionablePlan(makeReviewInput('s1')), (error) => {
    assert.ok(error instanceof ConflictException, `identity mismatch must conflict, actual=${error?.constructor?.name}:${error?.message}`);
    assert.match(error.message, /identity|key|mismatch|身份/i);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.tasks.get('exam-review-s1-day-1').planId, 'plan-old');
});

test('ET-32 a full target date protects completed tasks and reschedules within the shared daily capacity', async () => {
  const store = createExamStore();
  const locked = [1, 2, 3].map((k) => makeTask(`done-${k}`, 'plan-on', { scheduledDate: dateKey(1), status: 'completed', completed: true, completedAt: new Date('2026-01-05T00:00:00.000Z') }));
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: [...makeFallbackPlan('plan-on').tasks, ...locked] });
  seedPaperSession(store, { id: 's1' });
  const lockedBefore = structuredClone(locked.map((task) => store.state.tasks.get(task.id)));
  const repo = new ExamReviewPlanRepository(store.prisma);
  const result = await repo.saveActionablePlan(makeReviewInput('s1'));
  assert.deepEqual(locked.map((task) => store.state.tasks.get(task.id)), lockedBefore, 'completed tasks are immovable');
  const dayOneTask = store.state.tasks.get('exam-review-s1-day-1');
  assert.notEqual(dayOneTask.scheduledDate, dateKey(1), 'the review task must move off the full date');
  assert.equal(result.reviewPlan.days.find((day) => day.dayIndex === 1).date, dayOneTask.scheduledDate);
  const perDate = new Map();
  for (const task of store.state.tasks.values()) perDate.set(task.scheduledDate, (perDate.get(task.scheduledDate) ?? 0) + 1);
  for (const [date, count] of perDate) {
    assert.ok(count <= 3 || date === dateKey(1), `date ${date} holds ${count} tasks`);
  }
  assert.equal(perDate.get(dateKey(1)), 3, 'the full date keeps exactly its three completed tasks');
});

test('ET-33 an ordinary reschedule only touches the authorized tasks through precise conditional writes; other plans keep their snapshots', async () => {
  const store = createExamStore();
  const ordinary = makeTask('fb-move-1', 'plan-on', { scheduledDate: dateKey(1), status: 'pending', completed: false });
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: [...makeFallbackPlan('plan-on').tasks, ordinary] });
  seedPlan(store, { id: 'plan-other', userId: OTHER, status: 'ARCHIVED', tasks: [makeTask('other-task', 'plan-other', { scheduledDate: dateKey(1) })] });
  seedPaperSession(store, { id: 's1' });
  const othersBefore = { plans: structuredClone(store.state.plans.get('plan-other')), tasks: structuredClone([...store.state.tasks.values()].filter((task) => task.planId === 'plan-other')) };
  // Deep copy of every pre-write task, keyed by id.
  const tasksBefore = structuredClone(new Map(store.state.tasks));
  const beforeIds = [...tasksBefore.keys()];
  const authorizedBefore = [...tasksBefore.values()].filter((task) => task.planId === 'plan-on');
  const protectedBefore = structuredClone(authorizedBefore.filter((task) => task.status === 'completed'));
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));

  // ---- state grouping FIRST, so a later write-condition failure cannot mask it ----
  for (const id of beforeIds) {
    assert.ok(store.state.tasks.has(id), `a pre-write task disappeared: ${id}`);
  }
  const afterIds = [...store.state.tasks.keys()];
  assert.equal(new Set(afterIds).size, afterIds.length, 'no duplicate task rows');
  const addedIds = afterIds.filter((id) => !tasksBefore.has(id)).sort();
  const expectedNewIds = [postExamTaskId('s1', 1), postExamTaskId('s1', 2), postExamTaskId('s1', 3)].sort();
  assert.deepEqual(addedIds, expectedNewIds, 'the new rows are exactly the three deterministic review tasks of this exam');
  for (const id of expectedNewIds) {
    const row = store.state.tasks.get(id);
    assert.equal(row.planId, 'plan-on', 'new review task must belong to the authorized plan');
    assert.equal(row.mode, '考后复盘');
    assert.equal(row.status, 'pending');
  }
  // only pre-existing ordinary tasks of the authorized plan participate in the date comparison
  const movedOrdinary = authorizedBefore
    .filter((task) => task.mode !== '考后复盘')
    .filter((task) => tasksBefore.get(task.id).scheduledDate !== store.state.tasks.get(task.id).scheduledDate);
  assert.ok(movedOrdinary.length > 0, 'at least one pre-existing ordinary task really moved');
  for (const task of protectedBefore) {
    assert.deepEqual(store.state.tasks.get(task.id), task, `a protected completed task changed: ${task.id}`);
  }
  assert.deepEqual(store.state.plans.get('plan-other'), othersBefore.plans);
  assert.deepEqual([...store.state.tasks.values()].filter((task) => task.planId === 'plan-other'), othersBefore.tasks);
  const perDate = new Map();
  for (const task of store.state.tasks.values()) {
    if (task.planId !== 'plan-on') continue; // other user's archived plan is a different calendar
    perDate.set(task.scheduledDate, (perDate.get(task.scheduledDate) ?? 0) + 1);
  }
  for (const [date, count] of perDate) {
    assert.ok(count <= 3, `date ${date} holds ${count} tasks in the authorized plan (daily capacity is 3)`);
  }
  // ---- conditional write contract ----
  const writes = store.trace.filter((entry) => entry.model === 'studyTask' && ['update', 'updateMany'].includes(entry.method));
  assert.ok(writes.length > 0, 'the capacity conflict must produce real reschedule writes');
  const namedIds = new Set();
  for (const entry of writes) {
    const where = entry.args.where ?? {};
    const ids = typeof where.id === 'string' ? [where.id] : (where.id?.in ?? []);
    assert.ok(ids.length > 0, 'a reschedule write must identify its tasks');
    for (const id of ids) {
      const original = tasksBefore.get(id);
      assert.ok(original, `write names an unknown task ${id}`);
      assert.equal(original.planId, 'plan-on', `update touched a task outside the authorized plan: ${id}`);
      assert.equal(where.planId, original.planId, `where.planId must pin the authorized plan for ${id}`);
      assert.equal(where.status, original.status, `where.status must pin the original task state for ${id}`);
      assert.equal(where.scheduledDate, original.scheduledDate, `where.scheduledDate must pin the original date for ${id}`);
      assert.notEqual(entry.args.data?.scheduledDate, undefined, `a reschedule write must carry the new date for ${id}`);
      assert.equal(store.state.tasks.get(id).scheduledDate, entry.args.data.scheduledDate, `the persisted date must equal the written new date for ${id}`);
      namedIds.add(id);
    }
  }
  const movedIds = new Set([...tasksBefore.keys()].filter((id) => tasksBefore.get(id).planId === 'plan-on'
    && tasksBefore.get(id).scheduledDate !== store.state.tasks.get(id).scheduledDate));
  assert.deepEqual([...namedIds].sort(), [...movedIds].sort(), 'the rows named by the writes must equal the rows that actually moved');
  assert.deepEqual([...movedIds].sort(), movedOrdinary.map((task) => task.id).sort());
});
test('ET-34 after rescheduling the response dates, the real task rows and the persisted summary agree', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const repo = new ExamReviewPlanRepository(store.prisma);
  const result = await repo.saveActionablePlan(makeReviewInput('s1'));
  const persisted = [...store.state.reviews.values()].find((row) => row.sessionId === 's1');
  assert.ok(persisted, 'the summary must be persisted');
  for (const day of result.reviewPlan.days) {
    const row = store.state.tasks.get(day.taskId);
    assert.ok(row, `task row missing for ${day.taskId}`);
    assert.equal(day.date, row.scheduledDate, 'response date equals the real row date');
    const saved = persisted.days.find((item) => item.taskId === day.taskId);
    assert.equal(saved.date, row.scheduledDate, 'persisted summary date equals the real row date');
  }
  const reread = await new ExamReviewPlanRepository(store.prisma).loadAll();
  assert.deepEqual(reread.get('s1').days, result.reviewPlan.days, 'the returned summary matches what a re-read finds');
});

test('ET-34b the transaction ends with a final target plan/task re-read proving plan identity and the complete three-task set after the last business write', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  const traceStart = store.trace.length;
  const capture = attachCallResults(store);
  try {
    await service.generatePostExamReviewTasks('s1', USER);
  } finally {
    capture.stop();
  }
  // PF-01: ordinary trace entries carry one args object; read entry.args.where (never args[0]).
  const planReads = store.trace.slice(traceStart).filter((entry) => entry.model === 'studyPlan' && !(WRITE_METHODS.studyPlan ?? []).includes(entry.method));
  assert.ok(planReads.length > 0, 'the run must contain real plan reads');
  assert.equal(planReads.every((entry) => typeof traceWhere(entry) === 'object'), true, 'traceWhere must read the object-shaped trace args');
  assert.ok(planReads.some((entry) => traceWhere(entry).userId === USER || traceWhere(entry).id === 'plan-on' || traceWhere(entry).status === 'ACTIVE'), 'traceWhere must expose the real where clause of the target plan read');
  const expectedTaskIds = [1, 2, 3].map((day) => postExamTaskId('s1', day));
  const analysis = analyzeFinalTargetRead(store, { traceStart, planId: 'plan-on', userId: USER, expectedTaskIds });
  assert.equal(analysis.complete, true, `a final re-read inside the transaction must prove the target plan and the complete three-task set; diagnostics=${JSON.stringify(analysis)}`);
});
test('ET-34c only the located final target read point is injected: writes existed, hit once, error propagates, rollback restores snapshot and caches', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  const before = snapshotState(store);
  const injected = new Error('injected final re-read failure');
  const expectedTaskIds = [1, 2, 3].map((day) => postExamTaskId('s1', day));
  let writesSeen = 0;
  let summaryWritten = false;
  let summaryWriteTxId = null;
  const hits = [];
  store.hook.fn = async (entry) => {
    if (entry.client !== 'tx') return;
    const where = hookWhere(entry);
    if ((WRITE_METHODS[entry.model] ?? []).includes(entry.method)) {
      writesSeen += 1;
      if (entry.model === 'examReviewPlan') { summaryWritten = true; summaryWriteTxId = entry.txId; }
      return;
    }
    if (!summaryWritten || writesSeen === 0 || summaryWriteTxId === null) return;
    if (!isExactTargetRead(entry, { planId: 'plan-on', userId: USER, expectedTaskIds, requireTxId: summaryWriteTxId })) return;
    hits.push({ position: store.trace.length, model: entry.model, method: entry.method, where: structuredClone(where), txId: entry.txId, writesBefore: writesSeen });
    if (hits.length === 1) throw injected;
  };
  let failure = null;
  try {
    await service.generatePostExamReviewTasks('s1', USER);
  } catch (error) { failure = error; } finally { store.hook.fn = null; }
  assert.equal(writesSeen > 0, true, 'business writes must have been attempted before the final read');
  assert.equal(hits.length, 1, `the located final target read point must be hit exactly once; actual=${JSON.stringify(hits)}; writesSeen=${writesSeen}`);
  const hit = hits[0];
  assert.equal(hit.position > 0, true);
  assert.equal(hit.writesBefore > 0, true, 'the target read must happen after real business writes');
  assert.equal(hasBusinessWriteBefore(store, hit.position), true, 'a real business write must precede the injected target read');
  assert.equal(failure, injected, 'the original injected error must propagate');
  const commitsAfterHit = store.trace.slice(hit.position).filter((entry) => entry.model === '$transaction' && entry.method === 'commit');
  assert.equal(commitsAfterHit.length, 0, 'no commit may follow the injected failure');
  assert.deepEqual(snapshotState(store), before, 'the whole transaction rolls back');
  assert.equal(service.examReviewPlans.size, 0);
  assert.equal(service.sevenDayPlansByUser.size, 0);
});

test('ET-34d (EF-04) a controlled persisted checkpoint change at the final re-read is surfaced by the returned summary/cache', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  assert.equal(store.state.plans.get('plan-on').checkpoint, 'c', 'old persisted checkpoint');
  const traceStart = store.trace.length;
  const capture = attachCallResults(store);
  let summaryWritten = false;
  let summaryWriteTxId = null;
  let patched = false;
  const patchEvents = [];
  store.hook.fn = async (entry) => {
    if (entry.client !== 'tx') return;
    if ((WRITE_METHODS[entry.model] ?? []).includes(entry.method)) {
      if (entry.model === 'examReviewPlan') { summaryWritten = true; summaryWriteTxId = entry.txId; }
      return;
    }
    if (!summaryWritten || patched || summaryWriteTxId === null) return;
    if (!isExactTargetRead(entry, { planId: 'plan-on', userId: USER, requireTxId: summaryWriteTxId })) return;
    if (entry.model !== 'studyPlan') return;
    patched = true;
    // ONLY the target plan row is changed, right before its final read returns it.
    store.state.plans.get('plan-on').checkpoint = 'c-final-read';
    patchEvents.push({ model: entry.model, method: entry.method, where: structuredClone(hookWhere(entry)), position: store.trace.length, oldValue: 'c', newValue: 'c-final-read' });
  };
  let result = null;
  let failure = null;
  try {
    result = await service.generatePostExamReviewTasks('s1', USER);
  } catch (error) { failure = error; } finally { store.hook.fn = null; capture.stop(); }
  assert.equal(failure, null, `the approved contract must expose the final re-read fact without rollback; actual=${failure?.constructor?.name}:${failure?.message}`);
  assert.equal(patched, true, `the final target read after the summary write must be reached; patchEvents=${JSON.stringify(patchEvents)}`);
  assert.equal(patchEvents.length, 1);
  assert.equal(patchEvents[0].oldValue, 'c');
  assert.equal(patchEvents[0].newValue, 'c-final-read');
  const expectedTaskIds = [1, 2, 3].map((day) => postExamTaskId('s1', day));
  const analysis = analyzeFinalTargetRead(store, { traceStart, planId: 'plan-on', userId: USER, expectedTaskIds });
  assert.equal(analysis.complete, true, `the final re-read must prove the plan and the complete task set; diagnostics=${JSON.stringify(analysis)}`);
  const cachedPlan = service.sevenDayPlansByUser.get(USER);
  assert.ok(cachedPlan, 'the plan cache must be published after commit');
  assert.equal(cachedPlan.id, 'plan-on');
  assert.equal(cachedPlan.checkpoint, 'c-final-read', 'the cached plan must reflect the final persisted checkpoint re-read inside the transaction');
  assert.equal(store.state.plans.get('plan-on').checkpoint, 'c-final-read', 'the persisted target row carries the new fact');
  assert.ok(result && result.days.length === 3);
  for (const day of result.days) {
    assert.equal(day.date, store.state.tasks.get(day.taskId).scheduledDate, 'returned summary days still match real task dates');
  }
});
function onboardingInput() {
  return { examYear: 2027, targetScore: 120, currentScore: 80, remainingDays: 100, dailyHours: 4, weakestSubject: '数据结构' };
}

async function warmServiceFromStore(store) {
  const { service, onboarding, erp } = createExamHarness(store);
  const loadedOnboarding = await new OnboardingPlanRepository(store.prisma).load();
  for (const [userId, profile] of loadedOnboarding.profiles) service.onboardingProfiles.set(userId, profile);
  for (const [userId, plan] of loadedOnboarding.plans) service.sevenDayPlansByUser.set(userId, plan);
  const loadedReviews = await new ExamReviewPlanRepository(store.prisma).loadAll();
  for (const [sessionId, plan] of loadedReviews) service.examReviewPlans.set(sessionId, plan);
  return { service, onboarding, erp };
}

function seedFallbackTakeoverFixture(store, { reviewTaskOverrides = {}, completedFirst = false, extraTasks = [] } = {}) {
  store.state.users.get(USER).onboardingCompletedAt = null; // not yet formally onboarded
  const reviewIds = [1, 2, 3].map((i) => postExamTaskId('s1', i));
  const reviewTasks = reviewIds.map((id, i) => makeReviewTask('s1', i + 1, dateKey(i + 1), {
    ...(i === 0 && completedFirst ? { status: 'completed', completed: true, completedAt: new Date('2026-02-01T00:00:00.000Z') } : {}),
    ...(reviewTaskOverrides[i] ?? {}),
  }));
  seedPlan(store, {
    id: 'plan-fb', generationKey: reviewKey('EXAM_FALLBACK', 'plan-fb'),
    tasks: [...makeFallbackPlan('plan-fb').tasks.filter((task) => !reviewIds.includes(task.id)), ...reviewTasks, ...extraTasks],
  });
  seedReview(store, 's1', USER);
  seedPaperSession(store, { id: 's1' });
  return { reviewIds };
}

test('ET-35 a zero-row conditional migration is hit and rolls back (legal archive source, no Action conflict)', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-old', status: 'ARCHIVED', generationKey: reviewKey('EXAM_FALLBACK', 'plan-old'), tasks: [makeReviewTask('s1', 1, dateKey(1), { status: 'pending' })] });
  seedPaperSession(store, { id: 's1' });
  seedReview(store, 's1', USER);
  // Independent expectations written before the call (from the fixture and the scheduling contract).
  const TARGET_TASK_ID = 'exam-review-s1-day-1';
  const OLD_PLAN = 'plan-old';
  const NEW_PLAN = 'plan-on';
  const EXPECTED_MIGRATION_DATE = dateKey(1);
  assert.equal(store.state.tasks.get(TARGET_TASK_ID).scheduledDate, EXPECTED_MIGRATION_DATE);
  const before = snapshotState(store);
  const hits = [];
  const misses = [];
  store.hook.fn = async ({ client, txId, model, method, args }) => {
    const a = (args ?? [])[0] ?? {};
    const where = a.where ?? {};
    const rawId = where.id;
    const ids = typeof rawId === 'string' ? [rawId] : (Array.isArray(rawId?.in) ? rawId.in : []);
    const record = (reason) => misses.push(`${method}:${reason}`);
    if (model !== 'studyTask') return undefined;
    if (!['update', 'updateMany'].includes(method)) return undefined;
    if (method === 'update') { record('plain update is not the conditional migration'); return undefined; }
    if (client !== 'tx') { record('root client, not the target transaction'); return undefined; }
    if (!(rawId === TARGET_TASK_ID || (Array.isArray(rawId?.in) && rawId.in.length === 1 && rawId.in[0] === TARGET_TASK_ID))) {
      record(`id set is not exactly the target task: ${JSON.stringify(rawId)}`);
      return undefined;
    }
    if (where.planId !== OLD_PLAN) { record(`where.planId is ${String(where.planId)}, not ${OLD_PLAN}`); return undefined; }
    if (!isSafeIncompleteStatusGuard(where.status, store.state.tasks.get(TARGET_TASK_ID).status)) {
      record(`where.status is ${JSON.stringify(where.status)}, not a safe incomplete-task guard for ${TARGET_TASK_ID}`);
      return undefined;
    }
    if (a.data?.planId !== NEW_PLAN) { record(`data.planId is ${String(a.data?.planId)}, not ${NEW_PLAN}`); return undefined; }
    if (a.data?.scheduledDate !== EXPECTED_MIGRATION_DATE) { record(`data.scheduledDate is ${String(a.data?.scheduledDate)}, expected ${EXPECTED_MIGRATION_DATE}`); return undefined; }
    if (where.scheduledDate !== undefined && where.scheduledDate !== EXPECTED_MIGRATION_DATE) { record('concurrent date guard does not match the expected original date'); return undefined; }
    hits.push({ args: structuredClone(a), txId });
    return { __override: true, value: { count: 0 } };
  };
  let outcome = 'resolved';
  const commitsBefore = store.trace.filter((entry) => entry.model === '$transaction' && entry.method === 'commit').length;
  try {
    const repo = new ExamReviewPlanRepository(store.prisma);
    await repo.saveActionablePlan(makeReviewInput('s1'));
  } catch (error) { outcome = error; } finally { store.hook.fn = null; }
  const beginEvents = store.trace.filter((entry) => entry.model === '$transaction' && entry.method === 'begin');
  const commitsAfter = store.trace.filter((entry) => entry.model === '$transaction' && entry.method === 'commit');
  const relevantCalls = store.trace.filter((entry) => entry.model === 'studyTask' && ['update', 'updateMany'].includes(entry.method)).map((entry) => `${entry.client}:${entry.method}`);
  const facts = {
    hits: hits.length, misses, relevantCalls,
    outcome: outcome === 'resolved' ? 'resolved(no error)' : `${outcome?.constructor?.name}:${outcome?.message}`,
    begins: beginEvents.length, commits: commitsAfter.length,
  };
  assert.equal(hits.length, 1, `the precise conditional migration must be hit exactly once; actual=${JSON.stringify(facts)}`);
  assert.equal(hits[0].args.where.planId, OLD_PLAN);
  assert.equal(hits[0].args.data.planId, NEW_PLAN);
  assert.equal(hits[0].args.data.scheduledDate, EXPECTED_MIGRATION_DATE);
  assert.equal(typeof hits[0].txId, 'number', 'the hit must come from a real transaction context');
  assert.ok(outcome instanceof ConflictException, `a zero-row conditional migration must be a conflict; actual=${JSON.stringify(facts)}`);
  assert.equal(commitsAfter.length, commitsBefore, 'no commit may be recorded after the injected zero-row failure');
  assert.deepEqual(snapshotState(store), before, 'the whole transaction must roll back');
  assert.equal(store.state.tasks.get(TARGET_TASK_ID).planId, OLD_PLAN);
});
test('ET-36 a mid-way summary write failure restores every row and publishes no cache', async () => {
  const store = createExamStore();
  const { service } = createExamHarness(store);
  attachPaperToService(service, store, { id: 's1' });
  const before = snapshotState(store);
  let attempts = 0;
  store.hook.fn = async ({ model, method }) => {
    if (model === 'examReviewPlan' && method === 'upsert') {
      attempts += 1;
      throw new Error('summary write failed');
    }
  };
  let failure = null;
  try {
    await service.generatePostExamReviewTasks('s1', USER);
  } catch (error) {
    failure = error;
  } finally {
    store.hook.fn = null;
  }
  assert.ok(attempts >= 1, 'the failing summary write must really be attempted');
  assert.ok(failure instanceof Error, 'the failure must propagate');
  assert.deepEqual(snapshotState(store), before, 'plans, tasks and summaries are fully restored');
  assert.equal(service.examReviewPlans.size, 0, 'the review cache is not published');
  assert.equal(service.sevenDayPlansByUser.size, 0, 'the plan cache is not published');
});

test('ET-37 first onboarding takes over a legal fallback: one five-field archive and a new formal ONBOARDING identity', async () => {
  const store = createExamStore();
  seedFallbackTakeoverFixture(store);
  const { service } = await warmServiceFromStore(store);
  await service.completeOnboarding(USER, onboardingInput());
  const plans = [...store.state.plans.values()];
  const oldPlan = store.state.plans.get('plan-fb');
  assert.equal(oldPlan.status, 'ARCHIVED');
  assert.equal(oldPlan.generationKey, reviewKey('EXAM_FALLBACK', 'plan-fb'), 'the old key is never rewritten');
  const active = plans.filter((plan) => plan.status === 'ACTIVE');
  assert.equal(active.length, 1);
  assert.equal(active[0].generationKey, reviewKey('ONBOARDING', active[0].id));
  assert.notEqual(active[0].id, 'plan-fb');
  const archives = callsOf(store, 'studyPlan', 'updateMany').filter((call) => call.args.where?.id === 'plan-fb');
  assert.equal(archives.length, 1, 'exactly one archive attempt');
  assert.deepEqual(archives[0].args.where, {
    id: 'plan-fb', userId: USER, status: 'ACTIVE', source: null, generationKey: 'SEVEN_DAY:v1:EXAM_FALLBACK:plan-fb',
  });
  assert.equal(archives[0].args.data.status, 'ARCHIVED');
});

test('ET-38 takeover migrates pending review tasks with their ids, progress and actual dates kept consistent', async () => {
  const store = createExamStore();
  const { reviewIds } = seedFallbackTakeoverFixture(store, { reviewTaskOverrides: { 1: { postponeCount: 2 } } });
  const { service } = await warmServiceFromStore(store);
  await service.completeOnboarding(USER, onboardingInput());
  const active = [...store.state.plans.values()].find((plan) => plan.status === 'ACTIVE');
  const summary = store.state.reviews.get('rv-s1');
  for (const id of reviewIds) {
    const row = store.state.tasks.get(id);
    assert.ok(row, `review task ${id} must still exist`);
    assert.equal(row.planId, active.id, `${id} must be migrated to the new plan`);
    assert.equal(row.status, 'pending');
    if (id === reviewIds[1]) assert.equal(row.postponeCount, 2, 'progress metadata is preserved');
  }
  for (const day of summary.days) {
    assert.equal(day.date, store.state.tasks.get(day.taskId).scheduledDate, `summary date for ${day.taskId}`);
  }
});

test('ET-39 takeover keeps completed tasks in the archived plan without copying or reviving them', async () => {
  const store = createExamStore();
  const { reviewIds } = seedFallbackTakeoverFixture(store, { completedFirst: true });
  const doneBefore = structuredClone(store.state.tasks.get(reviewIds[0]));
  const { service } = await warmServiceFromStore(store);
  await service.completeOnboarding(USER, onboardingInput());
  const doneAfter = store.state.tasks.get(reviewIds[0]);
  assert.deepEqual(doneAfter, doneBefore, 'the completed task row is untouched');
  assert.equal(doneAfter.planId, 'plan-fb');
  assert.equal(doneAfter.status, 'completed');
  assert.equal([...store.state.tasks.values()].filter((task) => task.id === reviewIds[0]).length, 1);
  const active = [...store.state.plans.values()].find((plan) => plan.status === 'ACTIVE');
  assert.equal(store.state.tasks.get(reviewIds[2]).planId, active.id, 'pending tasks still migrate');
});

test('ET-40 a legal fallback never participates in an ordinary rollover, even when every other condition holds', async () => {
  const store = createExamStore();
  const past = dateKey(-30);
  seedPlan(store, {
    id: 'plan-fb', generationKey: reviewKey('EXAM_FALLBACK', 'plan-fb'),
    tasks: [makeTask('old-task', 'plan-fb', { scheduledDate: past })],
  });
  const onboardingRepo = new OnboardingPlanRepository(store.prisma);
  const expectedTasks = [...store.state.tasks.values()].map((task) => ({ ...task }));
  const before = snapshotState(store);
  const fresh = { ...makeFallbackPlan('plan-new'), userId: USER };
  await assert.rejects(onboardingRepo.rolloverSevenDayPlan(USER, {
    expectedPlanId: 'plan-fb', asOfDate: todayKey(), plan: fresh, expectedTasks, expectedReviewTaskIds: [],
  }), (error) => {
    assert.ok(error instanceof ConflictException, `actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.plans.get('plan-fb').status, 'ACTIVE');
  assert.equal(store.state.plans.get('plan-fb').generationKey, reviewKey('EXAM_FALLBACK', 'plan-fb'));
});

test('ET-41 an already onboarded user can never use the first-onboarding takeover exception', async () => {
  const store = createExamStore();
  seedFallbackTakeoverFixture(store);
  store.state.users.get(USER).onboardingCompletedAt = new Date('2026-01-01T00:00:00.000Z'); // formally onboarded
  const { service } = await warmServiceFromStore(store);
  const before = snapshotState(store);
  await assert.rejects(service.completeOnboarding(USER, onboardingInput()), (error) => {
    assert.ok(error instanceof ConflictException, `actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.plans.get('plan-fb').status, 'ACTIVE');
  assert.equal(store.state.plans.get('plan-fb').generationKey, reviewKey('EXAM_FALLBACK', 'plan-fb'));
});

test('ET-42a T1: A generates a real fallback container, then B with a cold cache attempts the first takeover', async () => {
  const store = createExamStore();
  const a = createExamHarness(store);
  attachPaperToService(a.service, store, { id: 's1' });
  await a.service.generatePostExamReviewTasks('s1', USER);
  const container = [...store.state.plans.values()][0];
  assert.equal(container.generationKey, `SEVEN_DAY:v1:EXAM_FALLBACK:${container.id}`, 'upstream: A must persist the full EXAM_FALLBACK key on the created container');
  store.state.users.get(USER).onboardingCompletedAt = null; // the same user has not been formally onboarded yet
  const b = createExamHarness(store);
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'B has a cold cache');
  await b.service.completeOnboarding(USER, onboardingInput());
  const active = [...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE');
  assert.equal(active.length, 1);
  assert.equal(active[0].generationKey, reviewKey('ONBOARDING', active[0].id));
  assert.equal(store.state.plans.get(container.id).status, 'ARCHIVED');
});

test('ET-42b an explicit wrong target on a cold cache is refused, never silently re-targeted', async () => {
  const store = createExamStore();
  seedFallbackTakeoverFixture(store);
  const { service } = createExamHarness(store);
  service.sevenDayPlansByUser.set(USER, makeFallbackPlan('plan-ghost', USER));
  const before = snapshotState(store);
  await assert.rejects(service.completeOnboarding(USER, onboardingInput()), (error) => {
    assert.ok(error instanceof ConflictException, `actual=${error?.constructor?.name}:${error?.message}`);
    return true;
  });
  assert.deepEqual(snapshotState(store), before);
  assert.equal(store.state.plans.get('plan-fb').status, 'ACTIVE');
});

test('ET-42c cold-cache first onboarding takes over a pre-seeded legal EXAM_FALLBACK container', async () => {
  const store = createExamStore();
  seedFallbackTakeoverFixture(store);
  const b = createExamHarness(store);
  assert.equal(b.service.sevenDayPlansByUser.size, 0, 'cold cache: no known target');
  await b.service.completeOnboarding(USER, onboardingInput());
  const active = [...store.state.plans.values()].filter((plan) => plan.status === 'ACTIVE');
  assert.equal(active.length, 1);
  assert.equal(active[0].generationKey, reviewKey('ONBOARDING', active[0].id));
  assert.equal(store.state.plans.get('plan-fb').status, 'ARCHIVED');
  assert.equal(store.state.plans.get('plan-fb').generationKey, reviewKey('EXAM_FALLBACK', 'plan-fb'));
});

test('ET-43a the advisory lock sequence: local lock_timeout 3000ms first, then pg_advisory_xact_lock(hashtext(userId))', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));
  const sqlCalls = store.trace.filter((entry) => entry.model === '$executeRaw');
  assert.ok(sqlCalls.length >= 2, `setting lock_timeout and taking the advisory lock are two separate SQL calls; actual=${JSON.stringify(sqlCalls.map((entry) => entry.args))}`);
  assert.match(sqlCalls[0].args.sql, /set_config\('lock_timeout'/);
  assert.equal(sqlCalls[0].args.values.includes('3000ms'), true, 'the local lock timeout is 3000ms');
  assert.equal(sqlCalls[0].args.values.includes(true), true, 'lock_timeout is transaction-local (true)');
  assert.match(sqlCalls[1].args.sql, /pg_advisory_xact_lock\(hashtext\(/);
  assert.deepEqual(sqlCalls[1].args.values, [USER]);
});

test('ET-43b a 55P03 only on the advisory-lock statement maps to 503 with no business write, no further read, no commit and no state change', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const before = snapshotState(store);
  const original = store.runtime.executeRaw;
  let injected = 0;
  store.runtime.executeRaw = async (strings, ...values) => {
    const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
    if (/pg_advisory_xact_lock/.test(sql)) {
      injected += 1;
      await original(strings, ...values);
      throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    }
    return original(strings, ...values);
  };
  const traceStart = store.trace.length;
  let failure = null;
  try {
    const repo = new ExamReviewPlanRepository(store.prisma);
    await repo.saveActionablePlan(makeReviewInput('s1'));
  } catch (error) { failure = error; } finally { store.runtime.executeRaw = original; }
  assert.equal(injected, 1, 'the advisory lock statement must be the injection point');
  assert.ok(failure && typeof failure.getStatus === 'function' && failure.getStatus() === 503,
    `lock contention must map to 503; actual=${failure?.constructor?.name}:${failure?.message}`);
  const segment = store.trace.slice(traceStart);
  const PROTECTED = ['user', 'learningSession', 'studyPlan', 'studyTask', 'examReviewPlan', 'recommendationAction'];
  const lockFailIndex = segment.findIndex((entry) => entry.model === '$executeRaw' && /pg_advisory_xact_lock/.test(entry.args.sql));
  assert.ok(lockFailIndex >= 0, 'the failing lock statement must be in this call segment');
  const afterLock = segment.slice(lockFailIndex + 1);
  const protectedAfter = afterLock.filter((entry) => PROTECTED.includes(entry.model));
  assert.deepEqual(protectedAfter.map((entry) => `${entry.client}:${entry.model}.${entry.method}`), [], 'a lock failure must not be followed by any business read or write');
  assert.equal(segment.filter((entry) => entry.model === '$transaction' && entry.method === 'commit').length, 0, 'a lock failure must not commit');
  assert.equal(writeCalls(store).length, 0);
  assert.deepEqual(snapshotState(store), before);
});
test('ET-43c an ordinary P1017 at the same call is passed through unchanged, never converted to 503', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const original = store.runtime.executeRaw;
  const ordinary = Object.assign(new Error('connection reset'), { code: 'P1017' });
  store.runtime.executeRaw = async () => { throw ordinary; };
  let failure = null;
  try {
    const repo = new ExamReviewPlanRepository(store.prisma);
    await repo.saveActionablePlan(makeReviewInput('s1'));
  } catch (error) { failure = error; } finally { store.runtime.executeRaw = original; }
  assert.equal(failure, ordinary, 'the original error object must propagate untouched');
  assert.equal(failure?.getStatus?.(), undefined, 'an ordinary database error is not lock contention');
});

test('ET-43d ordered operation trace: one tx, lock before every protected read/write, no root business access and no nested tx', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPaperSession(store, { id: 's1' });
  const traceStart = store.trace.length; // only this operation's segment, preparation excluded
  const repo = new ExamReviewPlanRepository(store.prisma);
  await repo.saveActionablePlan(makeReviewInput('s1'));
  const segment = store.trace.slice(traceStart);
  const PROTECTED = ['user', 'learningSession', 'studyPlan', 'studyTask', 'examReviewPlan', 'recommendationAction'];
  const begins = segment.filter((entry) => entry.model === '$transaction' && entry.method === 'begin');
  const commits = segment.filter((entry) => entry.model === '$transaction' && entry.method === 'commit');
  const rollbacks = segment.filter((entry) => entry.model === '$transaction' && entry.method === 'rollback');
  assert.equal(begins.length, 1, `exactly one transaction must be opened (no nested transaction); actual=${begins.length}`);
  assert.equal(commits.length, 1, 'the transaction must commit on the success path');
  assert.equal(rollbacks.length, 0, 'the success path must not roll back');
  const txId = begins[0].txId;
  assert.equal(begins[0].client, 'tx');
  assert.equal(commits[0].txId, txId, 'the commit belongs to the same transaction');
  const lockIndex = segment.findIndex((entry) => entry.model === '$executeRaw' && /pg_advisory_xact_lock/.test(entry.args.sql));
  assert.ok(lockIndex >= 0, 'the successful advisory-lock statement must be observed');
  assert.equal(segment[lockIndex].client, 'tx');
  assert.equal(segment[lockIndex].txId, txId);
  assert.equal(segment[lockIndex].args.values.includes(USER), true);
  const businessCalls = segment.map((entry, index) => ({ entry, index })).filter(({ entry }) => PROTECTED.includes(entry.model));
  const reads = businessCalls.filter(({ entry }) => !(WRITE_METHODS[entry.model] ?? []).includes(entry.method));
  const writes = businessCalls.filter(({ entry }) => (WRITE_METHODS[entry.model] ?? []).includes(entry.method));
  assert.ok(reads.length > 0, 'the protected read set must be non-empty');
  assert.ok(writes.length > 0, 'the protected write set must be non-empty');
  const foreignCalls = businessCalls.filter(({ entry }) => entry.client !== 'tx' || entry.txId !== txId);
  assert.deepEqual(foreignCalls.map(({ entry }) => `${entry.client}:${entry.model}.${entry.method}`), [], 'protected business access must come from the single target transaction (no root client)');
  assert.ok(lockIndex < reads[0].index, 'the lock must precede the first protected read');
  assert.ok(lockIndex < writes[0].index, 'the lock must precede the first protected write');
  const commitIndex = segment.indexOf(commits[0]);
  assert.ok(commitIndex > writes[writes.length - 1].index, 'the commit must follow the last protected write');
  const usedModels = [...new Set(businessCalls.map(({ entry }) => entry.model))];
  assert.ok(usedModels.every((model) => PROTECTED.includes(model)));
});
test('ER-10 trace self-check: tx and root clients are tagged explicitly; a root write inside a failing tx is not rolled back', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'probe-plan', generationKey: null, tasks: [makeTask('probe-task', 'probe-plan', { scheduledDate: dateKey(0), status: 'pending' })] });
  const before = snapshotState(store);
  let thrown = null;
  try {
    await store.prisma.$transaction(async (tx) => {
      await tx.user.findUnique({ where: { id: USER } });
      await store.prisma.user.findUnique({ where: { id: USER } }); // deliberate root misuse inside the callback
      await tx.studyPlan.create({ data: { id: 'tx-plan', userId: USER, phase: '强化', targetScore: 120, remainingDays: 100, dailyHours: 4, checkpoint: 'c' } });
      await store.prisma.user.update({ where: { id: USER }, data: { examYear: 2031 } }); // root write, outside tx
      throw new Error('boom');
    });
  } catch (error) { thrown = error; }
  assert.ok(thrown instanceof Error && thrown.message === 'boom');
  const txIdEntries = store.trace.filter((entry) => entry.model === 'user' && entry.method === 'findUnique');
  assert.equal(txIdEntries.length, 2);
  assert.equal(txIdEntries[0].client, 'tx');
  assert.equal(txIdEntries[1].client, 'root', 'a root-client call inside the callback must still be tagged root');
  assert.equal(txIdEntries[0].txId, txIdEntries[0].tx);
  assert.equal(txIdEntries[1].txId, null);
  assert.equal(store.state.plans.has('tx-plan'), false, 'the tx write is rolled back');
  assert.equal(store.state.users.get(USER).examYear, 2031, 'the root write is NOT rolled back by the tx rollback');
  assert.equal(before.plans.has('tx-plan'), false);
  // The conditional update honours the original date: a wrong original date matches nothing.
  const task = store.state.tasks.get('probe-task');
  assert.ok(task, 'the probe task must exist');
  await assert.rejects(store.prisma.studyTask.update({ where: { id: task.id, scheduledDate: '1999-01-01' }, data: { status: 'pending' } }), 'a wrong original date must match nothing');
  await store.prisma.studyTask.update({ where: { id: task.id, planId: 'probe-plan', status: 'pending', scheduledDate: dateKey(0) }, data: { scheduledDate: dateKey(1) } });
  assert.equal(store.state.tasks.get('probe-task').scheduledDate, dateKey(1), 'the full conditional where must match and update the intended row');
});
test('PF-01 recognizer self-check: trace entries expose one args object, hook entries expose rest args; real queries are recognized', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  // Pure shape checks.
  assert.equal(traceWhere({ args: { where: { id: 'plan-on' } } }).id, 'plan-on', 'trace args are an object');
  assert.equal(hookWhere({ args: [{ where: { id: 'plan-on' } }] }).id, 'plan-on', 'hook args are a rest-args array');
  // Positive control: a REAL substitute query, not a synthetic trace record.
  const capture = attachCallResults(store);
  let row = null;
  try {
    row = await store.prisma.studyPlan.findUnique({ where: { id: 'plan-on' } });
  } finally { capture.stop(); }
  assert.ok(row && row.id === 'plan-on', 'the real query returned the plan');
  const entry = store.trace[store.trace.length - 1];
  assert.equal(entry.model, 'studyPlan');
  assert.equal(entry.method, 'findUnique');
  assert.equal(traceWhere(entry).id, 'plan-on', 'the real trace entry is read through entry.args.where');
  assert.equal(entry.result && entry.result.id, 'plan-on', 'the real returned value is attached to the same entry');
  // Negative control: the hook-shaped consumer must NOT read a trace entry successfully.
  assert.equal(((entry.args ?? [])[0] ?? {}).where, undefined, 'hook-shaped consumption of a trace entry yields no where');
  assert.notEqual(((entry.args ?? [])[0] ?? {}).where?.id, 'plan-on');
  // Negative control: a call without where is not a target read.
  await store.prisma.studyPlan.findFirst({});
  const noWhere = store.trace[store.trace.length - 1];
  assert.deepEqual(traceWhere(noWhere), {});
  // Negative control: an unrelated query does not match either.
  await store.prisma.studyTask.findMany({ where: { id: 'no-such-task' } });
  const unrelated = store.trace[store.trace.length - 1];
  assert.equal(traceWhere(unrelated).id, 'no-such-task');
  assert.notEqual(traceWhere(unrelated).id, 'plan-on');
});

test('PF-02 final-read recognizer self-check: every partial read is rejected; a real write then plan+task reads is accepted', async () => {
  const expected = [1, 2, 3].map((day) => postExamTaskId('s1', day));
  // --- negative store: only partial evidence, all read through the real substitute ---
  const negativeStore = createExamStore();
  seedPlan(negativeStore, {
    id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'),
    tasks: [...makeFallbackPlan('plan-on').tasks, ...[1, 2, 3].map((day) => makeReviewTask('s1', day))],
  });
  seedPlan(negativeStore, { id: 'plan-other', userId: OTHER, generationKey: null, tasks: [makeTask('other-task', 'plan-other')] });
  const negativeCapture = attachCallResults(negativeStore);
  try {
    await negativeStore.prisma.$transaction(async (tx) => {
      await tx.studyPlan.findUnique({ where: { id: 'plan-on' } }); // pre-write read
      await tx.studyTask.create({ data: makeTask('marker-pf02', 'plan-on', { scheduledDate: dateKey(6) }) });
      await tx.studyPlan.findMany({ where: { userId: USER } }); // only userId
      await tx.studyPlan.findMany({ where: { status: 'ACTIVE' } }); // only ACTIVE
      await tx.studyPlan.findUnique({ where: { id: 'plan-other' } }); // other plan
      await tx.studyTask.findFirst({ where: { id: expected[0] } }); // a single task
      await tx.studyTask.findMany({ where: { id: { in: [expected[0]] } } }); // only one target id
    });
    await negativeStore.prisma.studyTask.findMany({ where: { planId: 'plan-on' } }); // root client
  } finally { negativeCapture.stop(); }
  const negative = analyzeFinalTargetRead(negativeStore, { traceStart: 0, planId: 'plan-on', userId: USER, expectedTaskIds: expected });
  assert.equal(negative.complete, false, `partial evidence must not prove a complete final read; diagnostics=${JSON.stringify(negative)}`);
  // --- positive store: real write followed by target plan and complete task set reads ---
  const positiveStore = createExamStore();
  seedPlan(positiveStore, {
    id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'),
    tasks: [...makeFallbackPlan('plan-on').tasks, ...[1, 2, 3].map((day) => makeReviewTask('s1', day))],
  });
  const positiveCapture = attachCallResults(positiveStore);
  try {
    await positiveStore.prisma.$transaction(async (tx) => {
      await tx.studyTask.create({ data: makeTask('marker-pf02b', 'plan-on', { scheduledDate: dateKey(6) }) });
      await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
      await tx.studyTask.findMany({ where: { planId: 'plan-on' } });
    });
  } finally { positiveCapture.stop(); }
  const positive = analyzeFinalTargetRead(positiveStore, { traceStart: 0, planId: 'plan-on', userId: USER, expectedTaskIds: expected });
  assert.equal(positive.complete, true, `a real post-write plan+task read must be accepted; diagnostics=${JSON.stringify(positive)}`);
  assert.ok(positive.planEvidence.length > 0 && positive.taskEvidence.length > 0);
  const buildStore = (owner = USER) => {
    const store = createExamStore();
    seedPlan(store, {
      id: 'plan-on', userId: owner, generationKey: reviewKey('ONBOARDING', 'plan-on'),
      tasks: [...makeFallbackPlan('plan-on').tasks, ...[1, 2, 3].map((day) => makeReviewTask('s1', day))],
    });
    return store;
  };
  const analyzeInTx = async (store, read) => {
    const capture = attachCallResults(store);
    try {
      await store.prisma.$transaction(async (tx) => {
        await tx.studyTask.create({ data: makeTask(`marker-${Math.random().toString(16).slice(2)}`, 'plan-on', { scheduledDate: dateKey(6) }) });
        await read(tx);
      });
    } finally { capture.stop(); }
    return analyzeFinalTargetRead(store, { traceStart: 0, planId: 'plan-on', userId: USER, expectedTaskIds: expected });
  };
  // PF-R1-01 counterexample 1: an UNCONSTRAINED task query returning exactly the three target rows is not proof.
  const broadStore = buildStore();
  const broad = await analyzeInTx(broadStore, async (tx) => { await tx.studyTask.findMany({}); });
  assert.equal(broad.complete, false, `an unconstrained query that happens to return the target rows must not prove a final read; diagnostics=${JSON.stringify(broad)}`);
  // PF-R1-01 counterexample 2: exact plan read + three constrained per-task reads must be accepted.
  const splitStore = buildStore();
  const split = await analyzeInTx(splitStore, async (tx) => {
    await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
    for (const id of expected) await tx.studyTask.findFirst({ where: { planId: 'plan-on', id } });
  });
  assert.equal(split.complete, true, `an exact plan read plus three constrained task reads must be accepted; diagnostics=${JSON.stringify(split)}`);
  // PF-R1-01 counterexample 3: repeating the same task read cannot cover three days.
  const duplicateStore = buildStore();
  const duplicate = await analyzeInTx(duplicateStore, async (tx) => {
    await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
    for (let i = 0; i < 3; i += 1) await tx.studyTask.findFirst({ where: { planId: 'plan-on', id: expected[0] } });
  });
  assert.equal(duplicate.complete, false, `repeated reads of one task must not cover the three-day set; diagnostics=${JSON.stringify(duplicate)}`);
  // PF-R1-01 counterexample 4: a missing day is not a complete set.
  const missingStore = buildStore();
  const missing = await analyzeInTx(missingStore, async (tx) => {
    await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
    await tx.studyTask.findMany({ where: { planId: 'plan-on', id: { in: [expected[0], expected[1]] } } });
  });
  assert.equal(missing.complete, false, `a missing day must not prove the complete set; diagnostics=${JSON.stringify(missing)}`);
  // PF-R1-01 counterexample 5: correct rows but wrong owner is not proof of the target plan.
  const wrongOwnerStore = buildStore(OTHER);
  const wrongOwner = await analyzeInTx(wrongOwnerStore, async (tx) => {
    await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
    await tx.studyTask.findMany({ where: { planId: 'plan-on' } });
  });
  assert.equal(wrongOwner.complete, false, `a plan owned by another user must not prove the target read; diagnostics=${JSON.stringify(wrongOwner)}`);
});

test('PF-03 status guard self-check: legal incomplete guards accepted, dangerous combos rejected, substitute filtering real', async () => {
  // positive controls (legal single value, exclude completed, legal two- and three-item sets)
  assert.equal(isSafeIncompleteStatusGuard('pending', 'pending'), true);
  assert.equal(isSafeIncompleteStatusGuard({ not: 'completed' }, 'pending'), true);
  assert.equal(isSafeIncompleteStatusGuard({ in: ['pending', 'in_progress'] }, 'pending'), true);
  assert.equal(isSafeIncompleteStatusGuard({ in: ['pending', 'in_progress', 'postponed'] }, 'postponed'), true);
  // negative controls
  assert.equal(isSafeIncompleteStatusGuard('pending', 'in_progress'), false, 'a single value must equal the target status');
  assert.equal(isSafeIncompleteStatusGuard('completed', 'pending'), false);
  assert.equal(isSafeIncompleteStatusGuard({ in: ['pending', 'completed'] }, 'pending'), false, 'completed is not an incomplete status');
  assert.equal(isSafeIncompleteStatusGuard({ in: [] }, 'pending'), false);
  assert.equal(isSafeIncompleteStatusGuard({ in: ['in_progress'] }, 'pending'), false, 'the set must contain the target status');
  assert.equal(isSafeIncompleteStatusGuard({ in: 'pending' }, 'pending'), false);
  assert.equal(isSafeIncompleteStatusGuard({ not: 'pending' }, 'pending'), false);
  assert.equal(isSafeIncompleteStatusGuard({ not: 'unknown' }, 'pending'), false);
  assert.equal(isSafeIncompleteStatusGuard({ not: 'in_progress' }, 'pending'), false, 'only excluding completed protects an incomplete task');
  assert.equal(isSafeIncompleteStatusGuard({ not: 'postponed' }, 'pending'), false, 'only excluding completed protects an incomplete task');
  assert.equal(isSafeIncompleteStatusGuard({ in: ['pending'], not: 'pending' }, 'pending'), false, 'contradictory combination');
  assert.equal(isSafeIncompleteStatusGuard(null, 'pending'), false);
  assert.equal(isSafeIncompleteStatusGuard({ eq: 'pending' }, 'pending'), false);
  // substitute taskMatches must really execute the same filtering.
  const store = createExamStore();
  seedPlan(store, {
    id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'),
    tasks: [
      makeTask('t-pending', 'plan-on', { status: 'pending', scheduledDate: dateKey(0) }),
      makeTask('t-progress', 'plan-on', { status: 'in_progress', scheduledDate: dateKey(1) }),
      makeTask('t-postponed', 'plan-on', { status: 'postponed', scheduledDate: dateKey(2) }),
      makeTask('t-done', 'plan-on', { status: 'completed', completed: true, scheduledDate: dateKey(3) }),
    ],
  });
  const included = await store.prisma.studyTask.updateMany({ where: { status: { in: ['pending', 'in_progress'] } }, data: { postponeCount: 7 } });
  assert.equal(included.count, 2, 'only the two included statuses match');
  assert.equal(store.state.tasks.get('t-pending').postponeCount, 7);
  assert.equal(store.state.tasks.get('t-progress').postponeCount, 7);
  assert.equal(store.state.tasks.get('t-postponed').postponeCount, 0, 'an excluded task is not updated');
  assert.equal(store.state.tasks.get('t-done').postponeCount, 0, 'completed is not updated');
  const excluded = await store.prisma.studyTask.updateMany({ where: { status: { not: 'completed' } }, data: { postponeCount: 9 } });
  assert.equal(excluded.count, 3, 'the `not` semantics still hold');
  assert.equal(store.state.tasks.get('t-pending').postponeCount, 9);
  assert.equal(store.state.tasks.get('t-postponed').postponeCount, 9);
  assert.equal(store.state.tasks.get('t-done').postponeCount, 0, 'completed keeps its value');
  const single = await store.prisma.studyTask.updateMany({ where: { status: 'pending' }, data: { postponeCount: 11 } });
  assert.equal(single.count, 1);
  assert.equal(store.state.tasks.get('t-pending').postponeCount, 11);
  assert.equal(store.state.tasks.get('t-progress').postponeCount, 9, 'a string guard matches only the exact status');
});
test('PF-R1-02 injection-scope self-check: only the exact target read matches, partial reads never trigger', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  seedPlan(store, { id: 'plan-other', userId: OTHER, generationKey: null, tasks: [makeTask('other-task', 'plan-other')] });
  const expectedTaskIds = [1, 2, 3].map((day) => postExamTaskId('s1', day));
  const matches = [];
  store.hook.fn = async (entry) => {
    if ((WRITE_METHODS[entry.model] ?? []).includes(entry.method)) return;
    if (!isExactTargetRead(entry, { planId: 'plan-on', userId: USER, expectedTaskIds })) return;
    matches.push({ model: entry.model, method: entry.method, where: structuredClone(hookWhere(entry)), position: store.trace.length });
  };
  try {
    await store.prisma.$transaction(async (tx) => {
      await tx.studyPlan.findMany({ where: { userId: USER } }); // only user
      await tx.studyPlan.findMany({ where: { status: 'ACTIVE' } }); // only ACTIVE
      await tx.studyPlan.findUnique({ where: { id: 'plan-other' } }); // unrelated plan
      await tx.studyTask.findMany({ where: { id: { in: ['other-task', expectedTaskIds[0]] } } }); // mixed ids
      await tx.studyTask.findFirst({ where: { id: expectedTaskIds[1] } }); // isolated single task
      await tx.studyPlan.findUnique({ where: { id: 'plan-on' } }); // exact target
      await tx.studyTask.findMany({ where: { planId: 'plan-on' } });
    });
  } finally { store.hook.fn = null; }
  assert.equal(matches.length, 1, `only the exact target plan read may match; actual=${JSON.stringify(matches)}`);
  assert.equal(matches[0].model, 'studyPlan');
  assert.equal(matches[0].where.id, 'plan-on');
  assert.equal(matches[0].position > 0, true);
});
test('PF-R2-01 no-write self-check: a complete-looking final read without a business write must be rejected', async () => {
  const store = createExamStore();
  seedPlan(store, {
    id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'),
    tasks: [...makeFallbackPlan('plan-on').tasks, ...[1, 2, 3].map((day) => makeReviewTask('s1', day))],
  });
  const expectedTaskIds = [1, 2, 3].map((day) => postExamTaskId('s1', day));
  const capture = attachCallResults(store);
  try {
    await store.prisma.$transaction(async (tx) => {
      await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
      await tx.studyTask.findMany({ where: { planId: 'plan-on' } });
    });
  } finally { capture.stop(); }
  const analysis = analyzeFinalTargetRead(store, { traceStart: 0, planId: 'plan-on', userId: USER, expectedTaskIds });
  assert.equal(analysis.complete, false, `a transaction with no business write must not prove a final read; diagnostics=${JSON.stringify(analysis)}`);
});

test('PF-R2-02 write-presence assertion self-check: boolean comparison passes with a write and rejects without one', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  await store.prisma.$transaction(async (tx) => {
    await tx.studyTask.create({ data: makeTask('marker-pf-r2-02', 'plan-on', { scheduledDate: dateKey(6) }) });
  });
  const writes = businessWritesBefore(store, store.trace.length);
  // OLD ET-34c pattern: a string was passed as the expected value of a boolean comparison.
  assert.equal(writes > 0, true, 'a real business write must precede the injected target read');
  assert.equal(hasBusinessWriteBefore(store, store.trace.length), true, 'a real write must be recognized');
  const emptyStore = createExamStore();
  seedPlan(emptyStore, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  await emptyStore.prisma.$transaction(async (tx) => {
    await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
  });
  assert.equal(hasBusinessWriteBefore(emptyStore, emptyStore.trace.length), false, 'a transaction without business writes must be rejected');
});

test('PF-R2-03 tx-binding self-check: a target read in another transaction must not trigger; same-transaction target read triggers once', async () => {
  const store = createExamStore();
  seedPlan(store, { id: 'plan-on', generationKey: reviewKey('ONBOARDING', 'plan-on'), tasks: makeFallbackPlan('plan-on').tasks });
  const matches = [];
  let summaryWriteTxId = null;
  store.hook.fn = async (entry) => {
    if (entry.client !== 'tx') return;
    if ((WRITE_METHODS[entry.model] ?? []).includes(entry.method)) {
      if (entry.model === 'examReviewPlan') summaryWriteTxId = entry.txId;
      return;
    }
    if (summaryWriteTxId === null) return;
    if (!isExactTargetRead(entry, { planId: 'plan-on', userId: USER, requireTxId: summaryWriteTxId })) return;
    matches.push({ txId: entry.txId, summaryWriteTxId, where: structuredClone(hookWhere(entry)) });
  };
  try {
    // tx1: the summary write (no target read)
    await store.prisma.$transaction(async (tx) => {
      await tx.examReviewPlan.upsert({ where: { sessionId: 's1' }, create: { sessionId: 's1', userId: USER, days: makeDays('s1') }, update: { userId: USER } });
    });
    // tx2: exact target read in a DIFFERENT transaction -> must not trigger
    await store.prisma.$transaction(async (tx) => {
      await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
    });
    assert.equal(matches.length, 0, `a cross-transaction target read must not trigger the hook; actual=${JSON.stringify(matches)}`);
    // tx3: summary write + exact target read in the SAME transaction -> triggers once
    await store.prisma.$transaction(async (tx) => {
      await tx.examReviewPlan.upsert({ where: { sessionId: 's2' }, create: { sessionId: 's2', userId: USER, days: makeDays('s2') }, update: { userId: USER } });
      await tx.studyPlan.findUnique({ where: { id: 'plan-on' } });
    });
    assert.equal(matches.length, 1, `the same-transaction target read must trigger exactly once; actual=${JSON.stringify(matches)}`);
    assert.equal(matches[0].txId, matches[0].summaryWriteTxId, 'the target read must belong to the summary-write transaction');
  } finally { store.hook.fn = null; }
});
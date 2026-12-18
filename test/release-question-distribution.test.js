/**
 * P0-01 Batch A — question distribution release authorization.
 *
 * Exercises the real QuestionsService / StudyService / controller code paths.
 * In-memory cases cover the release decision; the small Prisma-shaped review
 * store below exercises the real serialized read-merge-write path, persistence
 * failure and cross-instance cache behaviour without requiring PostgreSQL.
 * Real PostgreSQL + HTTP evidence is recorded by the integration scripts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register/transpile-only');

const { QuestionsService, isQuestionReleasedByEvidence } = require('../apps/api/src/questions/questions.service.ts');
const { toStudentQuestion } = require('../apps/api/src/questions/question-view.ts');
const { StudyService } = require('../apps/api/src/study/study.service.ts');
const { StudyController } = require('../apps/api/src/study/study.controller.ts');

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;

function resetQuestions() {
  delete process.env.DATABASE_URL;
  const service = new QuestionsService();
  service.questions.splice(0, service.questions.length);
  service.reviewItems.splice(0, service.reviewItems.length);
  return service;
}

function restoreEnv() {
  if (ORIGINAL_NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  if (ORIGINAL_DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = ORIGINAL_DATABASE_URL;
}

function input(overrides = {}) {
  return {
    stem: 'P0-01 unit question stem',
    options: ['A', 'B', 'C', 'D'],
    answer: 'A',
    analysis: 'secret analysis text',
    knowledgePointIds: ['co-cache'],
    difficulty: '中等',
    type: '选择题',
    source: 'unit-fixture',
    year: 2026,
    expectedTimeSec: 100,
    ...overrides,
  };
}

function reviewItem(questionId, overrides = {}) {
  return {
    id: `review-question-${questionId}`,
    contentType: 'question',
    relatedId: questionId,
    title: 'unit question',
    summary: 'unit',
    status: 'pending',
    riskLevel: 'medium',
    reviewReason: 'unit',
    suggestedAction: 'unit',
    createdAt: new Date('2026-12-16T00:00:00.000Z').toISOString(),
    ...overrides,
  };
}

/** Serialized Prisma-shaped review store (RuntimeState questionReviewItems only). */
function createReviewStore(initialItems = []) {
  let value = structuredClone(initialItems);
  let queue = Promise.resolve();
  const state = { failNextUpsert: false, upsertCount: 0 };
  const runtimeState = {
    async findUnique({ where }) {
      if (where.key !== 'questionReviewItems') return null;
      return value == null ? null : { key: 'questionReviewItems', value: structuredClone(value) };
    },
    async upsert({ where, create, update }) {
      if (where.key !== 'questionReviewItems') throw new Error('unexpected runtime key');
      if (state.failNextUpsert) {
        state.failNextUpsert = false;
        throw new Error('injected RuntimeState review persistence failure');
      }
      state.upsertCount += 1;
      value = structuredClone(update?.value ?? create?.value ?? []);
      return { key: where.key, value: structuredClone(value) };
    },
  };
  const fake = {
    runtimeState,
    question: {
      async findMany() { return []; },
      async create({ data }) { return { ...data }; },
      async findUnique() { return null; },
      async updateMany() { return { count: 1 }; },
    },
    async $transaction(callback) {
      let release;
      const previous = queue;
      queue = new Promise((resolve) => { release = resolve; });
      await previous;
      const snapshot = structuredClone(value);
      const tx = {
        runtimeState,
        async $queryRaw() { return [{ locked: true }]; },
      };
      try {
        return await callback(tx);
      } catch (error) {
        value = snapshot;
        throw error;
      } finally {
        release();
      }
    },
  };
  return { fake, state, read: () => structuredClone(value), write: (next) => { value = structuredClone(next); } };
}

function questionFrom(id, overrides = {}) {
  return {
    id,
    stem: `stem ${id}`,
    options: ['A', 'B', 'C', 'D'],
    answer: 'A',
    analysis: 'secret analysis',
    knowledgePointIds: ['co-cache'],
    difficulty: '中等',
    type: '选择题',
    source: 'unit-fixture',
    year: 2026,
    expectedTimeSec: 100,
    ...overrides,
  };
}

const validApproval = (questionId, reviewerId = 'admin-authenticated', reviewedAt = new Date().toISOString()) =>
  reviewItem(questionId, { status: 'approved', reviewerId, reviewedAt });

// ---------------------------------------------------------------------------
// QA-01 .. QA-11
// ---------------------------------------------------------------------------

test('QA-01: a named, valid approval makes an actual question version distributable', async () => {
  try {
    const service = resetQuestions();
    delete process.env.NODE_ENV;
    const question = await service.createQuestion(input());
    assert.equal((await service.listReleasedQuestions()).length, 0, 'new question starts pending');
    const approved = await service.approveReviewItem(`review-question-${question.id}`, 'teacher-reviewer');
    assert.equal(approved.status, 'approved');
    assert.equal(approved.reviewerId, 'teacher-reviewer');
    assert.ok(Number.isFinite(Date.parse(approved.reviewedAt)), 'server review timestamp is set');
    assert.equal((await service.listReleasedQuestions())[0]?.id, question.id);
    assert.equal((await service.findQuestionById(question.id))?.id, question.id);
  } finally {
    restoreEnv();
  }
});

test('QA-02: public deployment refuses a question with no review evidence; DEV boundary is preserved', async () => {
  try {
    const service = resetQuestions();
    await service.createQuestion(input());
    service.reviewItems.splice(0, service.reviewItems.length);
    delete process.env.DATABASE_URL;
    delete process.env.NODE_ENV;
    assert.equal((await service.listReleasedQuestions()).length, 1, 'DEV legacy missing-review boundary retained');
    process.env.NODE_ENV = 'production';
    assert.equal((await service.listReleasedQuestions()).length, 0, 'public missing review must deny');
    assert.equal(await service.findQuestionById('q-001'), null);
  } finally {
    restoreEnv();
  }
});

test('QA-03/04: pending and needs_recheck never enter the released question list', async () => {
  try {
    const service = resetQuestions();
    delete process.env.NODE_ENV;
    const question = await service.createQuestion(input());
    assert.equal((await service.listReleasedQuestions()).length, 0);
    await service.approveReviewItem(`review-question-${question.id}`, 'admin-1');
    assert.equal((await service.listReleasedQuestions()).length, 1);
    await service.markReviewItemNeedsRecheck(`review-question-${question.id}`, 'admin-1');
    assert.equal((await service.listReleasedQuestions()).length, 0);
    assert.equal(service.listQuestions().length, 0);
    assert.equal(await service.findQuestionById(question.id), null);
  } finally {
    restoreEnv();
  }
});

test('QA-05/06: approved without a named reviewer or with missing/invalid reviewedAt is not released', async () => {
  try {
    const service = resetQuestions();
    delete process.env.NODE_ENV;
    const question = await service.createQuestion(input());
    const base = {
      id: `review-question-${question.id}`, contentType: 'question', relatedId: question.id,
      title: 'x', summary: 'x', riskLevel: 'medium', reviewReason: 'x', suggestedAction: 'x',
      createdAt: new Date().toISOString(), status: 'approved',
    };
    const invalid = [
      { ...base, reviewedAt: new Date().toISOString() },
      { ...base, reviewerId: '   ', reviewedAt: new Date().toISOString() },
      { ...base, reviewerId: 'admin-1' },
      { ...base, reviewerId: 'admin-1', reviewedAt: '' },
      { ...base, reviewerId: 'admin-1', reviewedAt: 'not-a-date' },
    ];
    for (const item of invalid) {
      service.reviewItems.splice(0, service.reviewItems.length, item);
      assert.equal((await service.listReleasedQuestions()).length, 0, JSON.stringify(item));
      assert.equal(service.listQuestions().length, 0);
    }
    service.reviewItems.splice(0, service.reviewItems.length, {
      ...base, reviewerId: 'admin-1', reviewedAt: new Date().toISOString(),
    });
    assert.equal((await service.listReleasedQuestions()).length, 1);
  } finally {
    restoreEnv();
  }
});

test('QA-07: an old version approval never approves the new version id', async () => {
  try {
    const service = resetQuestions();
    delete process.env.NODE_ENV;
    const oldQuestion = await service.createQuestion(input());
    await service.approveReviewItem(`review-question-${oldQuestion.id}`, 'admin-1');
    const newQuestion = { ...oldQuestion, id: 'q-900', stem: 'updated stem' };
    service.questions.splice(0, service.questions.length, newQuestion);
    service.reviewItems.push(reviewItem('q-900'));
    assert.equal((await service.listReleasedQuestions()).some((q) => q.id === 'q-900'), false);
    assert.equal((await service.listReleasedQuestions()).some((q) => q.id === oldQuestion.id), false);
    const oldReview = service.reviewItems.find((item) => item.relatedId === oldQuestion.id);
    assert.equal(oldReview.status, 'approved', 'old version history stays recorded');
    assert.equal(await service.findQuestionById('q-900'), null);
  } finally {
    restoreEnv();
  }
});

test('QA-10: student projection strips answers, solutions, traps and essay scoring material', () => {
  for (const type of ['选择题', '综合题']) {
    const projected = toStudentQuestion({
      id: 'q-secret', stem: '题干', type, difficulty: '中等', source: 'unit', expectedTimeSec: 60,
      options: ['A', 'B'], knowledgePointIds: ['co-cache'], answer: 'SECRET_ANSWER',
      analysis: 'SECRET_SOLUTION_AND_RUBRIC', optionAnalyses: { A: 'SECRET_TRAP' },
    });
    assert.equal(projected.answer, '');
    assert.equal(projected.analysis, '');
    assert.equal(projected.optionAnalyses, undefined);
    const serialized = JSON.stringify(projected);
    assert.equal(serialized.includes('SECRET_ANSWER'), false);
    assert.equal(serialized.includes('SECRET_SOLUTION_AND_RUBRIC'), false);
    assert.equal(serialized.includes('SECRET_TRAP'), false);
  }
});

test('QA-11: teacher/admin pending review access remains available', async () => {
  try {
    const service = resetQuestions();
    const question = await service.createQuestion(input());
    assert.equal(service.listQuestions({}, false).some((q) => q.id === question.id), false);
    assert.equal(service.listQuestions({}, true).some((q) => q.id === question.id), true);
    const queue = await service.listReviewItemsFresh();
    assert.ok(queue.some((item) => item.relatedId === question.id && item.status === 'pending'));
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// QA-16 / QA-17 controller trust boundary
// ---------------------------------------------------------------------------

test('QA-16: approve/recheck take the authenticated admin id and ignore a forged body reviewerId', async () => {
  const calls = [];
  const controller = Object.create(StudyController.prototype);
  controller.studyService = {
    async approveReviewItem(reviewItemId, reviewerId) {
      calls.push({ action: 'approve', reviewItemId, reviewerId });
      return { id: reviewItemId, status: 'approved', reviewerId };
    },
    async markReviewItemNeedsRecheck(reviewItemId, reviewerId) {
      calls.push({ action: 'recheck', reviewItemId, reviewerId });
      return { id: reviewItemId, status: 'needs_recheck', reviewerId };
    },
  };
  const user = { id: 'real-admin-user', role: 'admin', name: 'Admin' };
  await controller.approveReviewItem(user, 'item-1', { reviewerId: 'forged-admin-001' });
  await controller.markReviewItemNeedsRecheck(user, 'item-1', { reviewerId: 'forged-admin-001' });
  assert.deepEqual(calls, [
    { action: 'approve', reviewItemId: 'item-1', reviewerId: 'real-admin-user' },
    { action: 'recheck', reviewItemId: 'item-1', reviewerId: 'real-admin-user' },
  ]);
});

test('QA-17: StudyService no longer defaults a missing reviewer to admin-001', async () => {
  const stub = { async approveReviewItem() { throw new Error('must validate reviewer before mutation'); } };
  const ctx = { questionsService: stub };
  await assert.rejects(
    StudyService.prototype.approveReviewItem.call(ctx, 'review-question-q-x'),
    (error) => error.getStatus?.() === 400,
  );
  await assert.rejects(
    StudyService.prototype.markReviewItemNeedsRecheck.call(ctx, 'review-question-q-x', '   '),
    (error) => error.getStatus?.() === 400,
  );
});

// ---------------------------------------------------------------------------
// QA-18 .. QA-21 persistent read-merge-write / cache / multi-instance
// ---------------------------------------------------------------------------

test('QA-18: a fresh service instance reads the committed approval from RuntimeState', async () => {
  try {
    const question = questionFrom('q-18');
    const serviceBefore = resetQuestions();
    serviceBefore.questions.push(question);
    const store = createReviewStore([validApproval('q-18', 'admin-1')]);
    process.env.DATABASE_URL = 'postgresql://unit-review-store';
    delete process.env.NODE_ENV;
    const restarted = new QuestionsService(store.fake);
    assert.equal((await restarted.listReleasedQuestions()).some((q) => q.id === 'q-18'), true);
  } finally {
    restoreEnv();
  }
});

test('QA-19: adding a pending question review never overwrites another approved review', async () => {
  try {
    const old = questionFrom('q-001', { stem: 'existing approved' });
    const service = resetQuestions();
    service.questions.push(old);
    const store = createReviewStore([validApproval('q-001', 'admin-existing')]);
    process.env.DATABASE_URL = 'postgresql://unit-review-store';
    delete process.env.NODE_ENV;
    const persisted = new QuestionsService(store.fake);
    const created = await persisted.createQuestion(input({ stem: 'new pending question' }));
    const items = store.read();
    assert.equal(items.length, 2);
    assert.equal(items.find((item) => item.relatedId === 'q-001').status, 'approved');
    assert.equal(items.find((item) => item.relatedId === 'q-001').reviewerId, 'admin-existing');
    assert.equal(items.find((item) => item.relatedId === created.id).status, 'pending');
    assert.equal(items.find((item) => item.relatedId === created.id).reviewerId, undefined);
    assert.equal((await persisted.listReleasedQuestions()).some((q) => q.id === 'q-001'), true);
    assert.equal((await persisted.listReleasedQuestions()).some((q) => q.id === created.id), false);
  } finally {
    restoreEnv();
  }
});

test('QA-20: a review persistence failure leaves the DB and in-memory distribution state pending (never approved)', async () => {
  try {
    const question = questionFrom('q-20');
    const service = resetQuestions();
    service.questions.push(question);
    const store = createReviewStore([reviewItem('q-20')]);
    process.env.DATABASE_URL = 'postgresql://unit-review-store';
    delete process.env.NODE_ENV;
    const persisted = new QuestionsService(store.fake);
    await persisted.listReviewItemsFresh();
    store.state.failNextUpsert = true;
    await assert.rejects(
      persisted.approveReviewItem('review-question-q-20', 'admin-1'),
      /injected RuntimeState review persistence failure/,
    );
    assert.equal(store.read()[0].status, 'pending');
    assert.equal(service.reviewItems.find((item) => item.relatedId === 'q-20').status, 'pending');
    assert.equal(service.listQuestions().some((q) => q.id === 'q-20'), false);
    assert.equal((await persisted.listReleasedQuestions()).some((q) => q.id === 'q-20'), false);
  } finally {
    restoreEnv();
  }
});

test('QA-21: after revocation, another instance reading the shared store stops distributing the question', async () => {
  try {
    const question = questionFrom('q-21');
    const service = resetQuestions();
    service.questions.push(question);
    const store = createReviewStore([reviewItem('q-21')]);
    process.env.DATABASE_URL = 'postgresql://unit-review-store';
    delete process.env.NODE_ENV;
    const adminInstance = new QuestionsService(store.fake);
    const studentInstance = new QuestionsService(store.fake);
    await adminInstance.approveReviewItem('review-question-q-21', 'admin-real');
    assert.equal((await studentInstance.listReleasedQuestions()).some((q) => q.id === 'q-21'), true);
    await adminInstance.markReviewItemNeedsRecheck('review-question-q-21', 'admin-real');
    assert.equal((await studentInstance.listReleasedQuestions()).some((q) => q.id === 'q-21'), false);
    assert.equal(await studentInstance.findQuestionById('q-21'), null);
    assert.equal(await studentInstance.filterReleasedQuestions([question]).then((rows) => rows.length), 0);
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// QA-08 annual real-exam release gate
// ---------------------------------------------------------------------------

function yearRows(year = 2026) {
  return Array.from({ length: 47 }, (_, index) => {
    const examNo = index + 1;
    const comprehensive = examNo > 40;
    return {
      id: `year-q-${year}-${examNo}`,
      stem: `year ${year} no ${examNo}`,
      options: comprehensive ? [] : ['A', 'B', 'C', 'D'],
      answer: 'A',
      analysis: 'secret',
      knowledgePoints: [{ knowledgePointId: 'co-cache' }],
      difficulty: 'MEDIUM',
      type: comprehensive ? 'COMPREHENSIVE' : 'SINGLE_CHOICE',
      source: 'year-fixture',
      year,
      expectedTimeSec: 60,
      examNo,
      maxScore: comprehensive ? 10 : 2,
      questionSubtype: null,
    };
  });
}

function studyHarness(questionsService, prisma) {
  const ctx = Object.create(StudyService.prototype);
  ctx.questionsService = questionsService;
  ctx.prisma = prisma;
  ctx.papers = [];
  ctx.paperRepository = { saved: [], async save(paper) { this.saved.push(paper); } };
  ctx.knowledgePoints = [{ id: 'co-cache', subject: '计算机组成原理', title: 'Cache', chapter: '存储' }];
  return ctx;
}

test('QA-08: annual real-exam composition refuses to bypass missing/unapproved per-version review', async () => {
  try {
    const service = resetQuestions();
    delete process.env.NODE_ENV;
    const rows = yearRows();
    for (const row of rows) service.reviewItems.push(validApproval(row.id, 'real-admin'));
    // One actual version is not approved yet.
    const withheld = rows[6];
    const idx = service.reviewItems.findIndex((item) => item.relatedId === withheld.id);
    service.reviewItems[idx] = reviewItem(withheld.id);
    const prisma = { question: { async findMany() { return rows; } } };
    const ctx = studyHarness(service, prisma);

    await assert.rejects(
      ctx.prepareExamPaper('student-1', { paperType: '模拟卷', year: 2026, questionCount: 47 }),
      (error) => error.getStatus?.() === 400 && /未通过审核|库存|审核/.test(error.message),
    );
    assert.equal(ctx.papers.length, 0);
    assert.equal(ctx.paperRepository.saved.length, 0);

    service.reviewItems[idx] = validApproval(withheld.id, 'real-admin');
    const paper = await ctx.prepareExamPaper('student-1', { paperType: '模拟卷', year: 2026, questionCount: 47 });
    assert.equal(paper.questionCount, 47);
    assert.deepEqual(paper.questions.map((q) => q.examNo), Array.from({ length: 47 }, (_, i) => i + 1));
    assert.ok(paper.questions.slice(0, 40).every((q) => q.type === '选择题'));
    assert.ok(paper.questions.slice(40).every((q) => q.type === '综合题'));
    assert.ok(paper.questions.every((q) => q.answer === '' && q.analysis === ''));
    assert.equal(ctx.papers.length, 1);
  } finally {
    restoreEnv();
  }
});

test('isQuestionReleasedByEvidence fails closed on duplicate approval evidence with a non-approved copy', () => {
  const approved = validApproval('q-dupe');
  const pending = reviewItem('q-dupe');
  assert.equal(isQuestionReleasedByEvidence([approved, pending], 'q-dupe', true), false);
  assert.equal(isQuestionReleasedByEvidence([approved], 'q-dupe', true), true);
  assert.equal(isQuestionReleasedByEvidence([pending], 'q-dupe', false), false);
  assert.equal(isQuestionReleasedByEvidence([], 'q-none', true), false);
  assert.equal(isQuestionReleasedByEvidence([], 'q-none', false), true);
});

// ---------------------------------------------------------------------------
// P0-01 A-01 — new independent session must resolve CURRENT approved versions.
// The fake store below models a live PostgreSQL review + question table; the
// memory question array intentionally can lag behind the DB (other process
// replaced a version while this instance still holds the old snapshot).
// ---------------------------------------------------------------------------

function dbQuestionRow(id, overrides = {}) {
  return {
    ...questionFrom(id),
    difficulty: 'MEDIUM',
    type: 'SINGLE_CHOICE',
    knowledgePoints: [{ knowledgePointId: 'co-cache' }],
    ...overrides,
  };
}

function attachQuestionTable(store, rows) {
  const table = rows.map((row) => ({ ...row }));
  store.fake.question.findMany = async ({ where } = {}) => table.filter((row) => {
    const ids = where?.id?.in;
    if (Array.isArray(ids) && !ids.includes(row.id)) return false;
    if (typeof where?.id === 'string' && where.id !== row.id) return false;
    if (where?.isCurrent === true && row.isCurrent !== true) return false;
    return true;
  }).map((row) => ({ ...row, knowledgePoints: row.knowledgePoints.map((point) => ({ ...point })) }));
  store.fake.question.findUnique = async ({ where } = {}) => {
    const row = table.find((candidate) => candidate.id === where?.id) ?? null;
    return row ? { ...row, knowledgePoints: row.knowledgePoints.map((point) => ({ ...point })) } : null;
  };
}

function createSessionContext() {
  const ctx = Object.create(StudyService.prototype);
  ctx.practiceSessions = new Map();
  ctx.learningSessionRepository = {
    saved: [],
    async save(session) { this.saved.push(structuredClone(session)); },
  };
  return ctx;
}

function createPersistedSessionFixture({ memory = [], database = [], reviews = [] } = {}) {
  resetQuestions();
  delete process.env.NODE_ENV;
  const store = createReviewStore(reviews);
  attachQuestionTable(store, database);
  process.env.DATABASE_URL = 'postgresql://unit-held-question-store';
  const service = new QuestionsService(store.fake);
  service.questions.push(...memory.map((question) => structuredClone(question)));
  service.reviewItems.push(...structuredClone(reviews));
  const ctx = createSessionContext();
  ctx.questionsService = service;
  return { service, ctx, store };
}

function startIndependentSession(ctx, questionIds) {
  return StudyService.prototype.startPracticeSession.call(ctx, 'student-a', {
    type: 'practice_set',
    questionIds,
  });
}

test('A01-01: a CURRENT approved version can start a new independent session', async () => {
  try {
    const current = questionFrom('q-a01-current');
    const { ctx } = createPersistedSessionFixture({
      memory: [current],
      database: [dbQuestionRow(current.id, { isCurrent: true })],
      reviews: [validApproval(current.id)],
    });
    const session = await startIndependentSession(ctx, [current.id]);
    assert.equal(session.questionIds.includes(current.id), true);
    assert.equal(session.questions.length, 1);
    assert.equal(ctx.practiceSessions.size, 1);
    assert.equal(ctx.learningSessionRepository.saved.length, 1);
  } finally {
    restoreEnv();
  }
});

test('A01-02: a CURRENT version without valid approval is rejected and creates no session', async () => {
  try {
    const current = questionFrom('q-a01-pending');
    const { ctx } = createPersistedSessionFixture({
      memory: [current],
      database: [dbQuestionRow(current.id, { isCurrent: true })],
      reviews: [reviewItem(current.id, { status: 'pending' })],
    });
    await assert.rejects(startIndependentSession(ctx, [current.id]), (error) => error.getStatus?.() === 400);
    assert.equal(ctx.practiceSessions.size, 0);
    assert.equal(ctx.learningSessionRepository.saved.length, 0);
  } finally {
    restoreEnv();
  }
});

test('A01-03: an OLD version with historical approval cannot start a new independent session', async () => {
  try {
    const oldQuestion = questionFrom('q-a01-old');
    const { ctx } = createPersistedSessionFixture({
      memory: [oldQuestion],
      database: [dbQuestionRow(oldQuestion.id, { isCurrent: false })],
      reviews: [validApproval(oldQuestion.id)],
    });
    await assert.rejects(startIndependentSession(ctx, [oldQuestion.id]), (error) => error.getStatus?.() === 400);
    assert.equal(ctx.practiceSessions.size, 0);
    assert.equal(ctx.learningSessionRepository.saved.length, 0);
  } finally {
    restoreEnv();
  }
});

test('A01-04: mixing a current version with an old approved version rejects the whole batch', async () => {
  try {
    const oldQuestion = questionFrom('q-a01-mix-old');
    const current = questionFrom('q-a01-mix-current');
    const { ctx } = createPersistedSessionFixture({
      memory: [oldQuestion, current],
      database: [
        dbQuestionRow(oldQuestion.id, { isCurrent: false }),
        dbQuestionRow(current.id, { isCurrent: true }),
      ],
      reviews: [validApproval(oldQuestion.id), validApproval(current.id)],
    });
    await assert.rejects(
      startIndependentSession(ctx, [oldQuestion.id, current.id]),
      (error) => error.getStatus?.() === 400,
    );
    assert.equal(ctx.practiceSessions.size, 0);
    assert.equal(ctx.learningSessionRepository.saved.length, 0);
  } finally {
    restoreEnv();
  }
});

test('A01-05: new version pending + old version approved — neither can be distributed as current', async () => {
  try {
    const oldQuestion = questionFrom('q-a01-both-old');
    const current = questionFrom('q-a01-both-new');
    const { ctx } = createPersistedSessionFixture({
      memory: [oldQuestion, current],
      database: [
        dbQuestionRow(oldQuestion.id, { isCurrent: false }),
        dbQuestionRow(current.id, { isCurrent: true }),
      ],
      reviews: [validApproval(oldQuestion.id), reviewItem(current.id, { status: 'pending' })],
    });
    await assert.rejects(startIndependentSession(ctx, [current.id]), (error) => error.getStatus?.() === 400);
    await assert.rejects(startIndependentSession(ctx, [oldQuestion.id]), (error) => error.getStatus?.() === 400);
    assert.equal(ctx.practiceSessions.size, 0);
    assert.equal(ctx.learningSessionRepository.saved.length, 0);
  } finally {
    restoreEnv();
  }
});

test('A01-06: memory still holds an old version that PostgreSQL replaced — old ID is rejected as a new session', async () => {
  try {
    const oldQuestion = questionFrom('q-a01-stale-old');
    const replacement = questionFrom('q-a01-stale-new');
    // Memory only has the old version; the DB has the newer current version.
    const { ctx } = createPersistedSessionFixture({
      memory: [oldQuestion],
      database: [
        dbQuestionRow(oldQuestion.id, { isCurrent: false }),
        dbQuestionRow(replacement.id, { isCurrent: true }),
      ],
      reviews: [validApproval(oldQuestion.id), validApproval(replacement.id)],
    });
    await assert.rejects(startIndependentSession(ctx, [oldQuestion.id]), (error) => error.getStatus?.() === 400);
    assert.equal(ctx.practiceSessions.size, 0);
    assert.equal(ctx.learningSessionRepository.saved.length, 0);
  } finally {
    restoreEnv();
  }
});

test('A01-07: an existing legal historical snapshot referencing the old version remains readable', async () => {
  try {
    const oldQuestion = questionFrom('q-a01-history');
    const store = createReviewStore([validApproval(oldQuestion.id)]);
    process.env.DATABASE_URL = 'postgresql://unit-historical-review-store';
    delete process.env.NODE_ENV;
    const service = new QuestionsService(store.fake);
    service.questions.splice(0, service.questions.length, oldQuestion);
    service.reviewItems.splice(0, service.reviewItems.length, validApproval(oldQuestion.id));
    const ctx = createSessionContext();
    ctx.questionsService = service;
    const historicalSession = {
      id: 'historical-session', userId: 'student-a', type: 'paper', resourceId: 'historical-paper',
      questionIds: [oldQuestion.id], questionSnapshot: [{ ...oldQuestion }], answers: {}, markedQuestions: [],
      currentIndex: 0, revision: 2, startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z',
      totalActiveMs: 0, completed: true,
    };
    const completedView = await StudyService.prototype.sessionView.call(ctx, historicalSession);
    assert.equal(completedView.completed, true);
    assert.deepEqual(completedView.questionIds, [oldQuestion.id]);
    assert.equal(completedView.questions[0].id, oldQuestion.id);
    const snapshot = await StudyService.prototype.filterReleasedSnapshot.call(ctx, [oldQuestion]);
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].id, oldQuestion.id);
    // The explicit historical exact-id helper also stays compatible.
    assert.equal((await service.findQuestionById(oldQuestion.id))?.id, oldQuestion.id);
  } finally {
    restoreEnv();
  }
});

test('A01-08: rejection of old-version new session leaves persisted and in-memory state untouched', async () => {
  try {
    const oldQuestion = questionFrom('q-a01-rollback');
    const { ctx, service, store } = createPersistedSessionFixture({
      memory: [oldQuestion],
      database: [dbQuestionRow(oldQuestion.id, { isCurrent: false })],
      reviews: [validApproval(oldQuestion.id)],
    });
    const beforeQuestions = service.questions.map((question) => question.id);
    const beforeReviews = store.read();
    await assert.rejects(startIndependentSession(ctx, [oldQuestion.id]), (error) => error.getStatus?.() === 400);
    assert.equal(ctx.practiceSessions.size, 0);
    assert.equal(ctx.learningSessionRepository.saved.length, 0);
    assert.deepEqual(service.questions.map((question) => question.id), beforeQuestions);
    assert.deepEqual(store.read(), beforeReviews);
  } finally {
    restoreEnv();
  }
});

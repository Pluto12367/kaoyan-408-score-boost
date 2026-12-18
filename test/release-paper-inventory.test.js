/**
 * P0-01 Batch B — paper inventory and annual real-exam integrity.
 * Drives the real StudyService.prepareExamPaper / generatePaper methods with
 * the real QuestionsService release filter (memory-mode review evidence).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register/transpile-only');

const { QuestionsService } = require('../apps/api/src/questions/questions.service.ts');
const { StudyService } = require('../apps/api/src/study/study.service.ts');

const KB_POINTS = [
  { id: 'co-cache', subject: '计算机组成原理', title: 'Cache', chapter: '存储' },
  { id: 'ds-tree', subject: '数据结构', title: '树', chapter: '树' },
];

function approvedReview(id) {
  return {
    id: `review-question-${id}`, contentType: 'question', relatedId: id,
    title: id, summary: 'unit', status: 'approved', riskLevel: 'medium',
    reviewReason: 'unit', suggestedAction: 'unit', createdAt: new Date().toISOString(),
    reviewerId: 'unit-admin', reviewedAt: new Date().toISOString(),
  };
}

function pendingReview(id) {
  return {
    id: `review-question-${id}`, contentType: 'question', relatedId: id,
    title: id, summary: 'unit', status: 'pending', riskLevel: 'medium',
    reviewReason: 'unit', suggestedAction: 'unit', createdAt: new Date().toISOString(),
  };
}

function questionObject(id, overrides = {}) {
  return {
    id, stem: `stem ${id}`, options: ['A', 'B', 'C', 'D'], answer: 'A', analysis: 'secret',
    knowledgePointIds: ['co-cache'], difficulty: '中等', type: '选择题', source: 'unit-fixture',
    year: 2026, expectedTimeSec: 60, ...overrides,
  };
}

function createHarness({ approved = [], pending = [], prisma = null, questions = null } = {}) {
  delete process.env.DATABASE_URL;
  delete process.env.NODE_ENV;
  const service = new QuestionsService();
  service.questions.splice(0, service.questions.length);
  service.reviewItems.splice(0, service.reviewItems.length);
  const allIds = [...new Set([...approved, ...pending])];
  for (const id of approved) service.reviewItems.push(approvedReview(id));
  for (const id of pending) service.reviewItems.push(pendingReview(id));
  if (questions) service.questions.push(...questions);
  else service.questions.push(...allIds.map((id) => questionObject(id, { knowledgePointIds: [id.startsWith('q-ds-') ? 'ds-tree' : 'co-cache'] })));
  const ctx = Object.create(StudyService.prototype);
  ctx.questionsService = service;
  ctx.prisma = prisma;
  ctx.papers = [];
  ctx.paperRepository = { saved: [], async save(paper) { this.saved.push(paper); } };
  ctx.knowledgePoints = KB_POINTS;
  ctx.student = { id: 'student-1' };
  return { ctx, service };
}

function expect400(promise, pattern) {
  return assert.rejects(promise, (error) => error.getStatus?.() === 400 && (!pattern || pattern.test(error.message)));
}

function yearRows({ count = 47, mutate } = {}) {
  const rows = Array.from({ length: count }, (_, index) => {
    const examNo = index + 1;
    const comprehensive = examNo > 40;
    return {
      id: `year-q-${examNo}`,
      stem: `year no ${examNo}`,
      options: comprehensive ? [] : ['A', 'B', 'C', 'D'],
      answer: 'A',
      analysis: 'secret',
      knowledgePoints: [{ knowledgePointId: 'co-cache' }],
      difficulty: 'MEDIUM',
      type: comprehensive ? 'COMPREHENSIVE' : 'SINGLE_CHOICE',
      source: 'year-fixture',
      year: 2026,
      expectedTimeSec: 60,
      examNo,
      maxScore: comprehensive ? 10 : 2,
      questionSubtype: null,
    };
  });
  if (mutate) mutate(rows);
  return rows;
}

function annualHarness(rows, { pendingId = null } = {}) {
  const ids = rows.map((row) => row.id);
  const h = createHarness({ approved: ids.filter((id) => id !== pendingId), pending: pendingId ? [pendingId] : [], questions: [] });
  h.ctx.prisma = { question: { async findMany() { return rows; } } };
  return h;
}

test('QB-01: requesting 40 when 40 released questions exist succeeds with exactly 40', async () => {
  const approved = Array.from({ length: 40 }, (_, i) => `q-a-${i}`);
  const { ctx } = createHarness({ approved });
  const paper = await ctx.prepareExamPaper('u-1', { paperType: '模拟卷', questionCount: 40 });
  assert.equal(paper.questionCount, 40);
  assert.equal(paper.questions.length, 40);
  assert.equal(new Set(paper.questions.map((q) => q.id)).size, 40);
  assert.equal(ctx.papers.length, 1);
  assert.equal(ctx.paperRepository.saved.length, 1);
});

test('QB-02: requesting 40 with only 39 released questions returns 400 and writes zero papers', async () => {
  const approved = Array.from({ length: 39 }, (_, i) => `q-b-${i}`);
  const { ctx } = createHarness({ approved });
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', questionCount: 40 }), /库存不足/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-03: 15 requested with only 10 approved (plus pending) returns 400, zero writes', async () => {
  const approved = Array.from({ length: 10 }, (_, i) => `q-c-${i}`);
  const pending = Array.from({ length: 5 }, (_, i) => `q-c-p-${i}`);
  const { ctx } = createHarness({ approved, pending });
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', questionCount: 15 }), /库存不足/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-04: a subject paper never borrows other-subject questions to fill an inventory gap', async () => {
  const approvedCo = Array.from({ length: 10 }, (_, i) => `q-co-${i}`);
  const approvedDs = Array.from({ length: 30 }, (_, i) => `q-ds-${i}`);
  const { ctx } = createHarness({ approved: [...approvedCo, ...approvedDs] });
  await expect400(
    ctx.prepareExamPaper('u-1', { paperType: '专项卷', subject: '计算机组成原理', questionCount: 15 }),
    /库存不足/,
  );
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
  const paper = await ctx.prepareExamPaper('u-1', { paperType: '专项卷', subject: '计算机组成原理', questionCount: 10 });
  assert.equal(paper.questions.length, 10);
  assert.ok(paper.questions.every((q) => q.knowledgePointIds.includes('co-cache')));
});

test('QB-05: an empty bank retains an explicit 400 inventory rejection and writes nothing', async () => {
  const { ctx } = createHarness({ approved: [] });
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', questionCount: 1 }), /库存不足/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
  await expect400(ctx.generatePaper({ questionCount: 1 }), /库存不足/);
  assert.equal(ctx.papers.length, 0);
});

test('QB-06: a complete 47-question annual paper composes in examNo order with the exact type contract', async () => {
  const rows = yearRows();
  const { ctx } = annualHarness(rows);
  const paper = await ctx.prepareExamPaper('u-1', { paperType: '模拟卷', year: 2026, questionCount: 47 });
  assert.equal(paper.questionCount, 47);
  assert.equal(paper.questions.length, 47);
  assert.deepEqual(paper.questions.map((q) => q.examNo), Array.from({ length: 47 }, (_, i) => i + 1));
  assert.ok(paper.questions.slice(0, 40).every((q) => q.type === '选择题'));
  assert.ok(paper.questions.slice(40).every((q) => q.type === '综合题'));
  assert.deepEqual(paper.questions.map((q) => q.maxScore), rows.map((r) => r.maxScore));
  assert.ok(paper.questions.every((q) => q.answer === '' && q.analysis === ''));
  assert.equal(ctx.papers.length, 1);
  assert.equal(ctx.paperRepository.saved.length, 1);
});

test('QB-07: an annual year with only 46 questions is rejected with zero paper writes', async () => {
  const { ctx } = annualHarness(yearRows({ count: 46 }));
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', year: 2026, questionCount: 47 }), /47|库存/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-08: 47 rows with a duplicated examNo do not satisfy the annual contract', async () => {
  const rows = yearRows({ mutate: (list) => { list[1].examNo = 1; } });
  const { ctx } = annualHarness(rows);
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', year: 2026, questionCount: 47 }), /题号|重复|不完整/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-09: an annual row with a mismatched objective/comprehensive type is rejected', async () => {
  const rows = yearRows({ mutate: (list) => { list[46].type = 'SINGLE_CHOICE'; } });
  const { ctx } = annualHarness(rows);
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', year: 2026, questionCount: 47 }), /题型/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-10: an annual year containing one pending question cannot generate a formal paper', async () => {
  const rows = yearRows();
  const { ctx } = annualHarness(rows, { pendingId: rows[20].id });
  await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', year: 2026, questionCount: 47 }), /未通过审核|审核/);
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-11: invalid decimal, negative, zero and over-limit question counts remain rejected before writes', async () => {
  const approved = Array.from({ length: 50 }, (_, i) => `q-i-${i}`);
  const { ctx } = createHarness({ approved });
  for (const questionCount of [2.5, -1, 0, 51, Number.NaN]) {
    await expect400(ctx.prepareExamPaper('u-1', { paperType: '模拟卷', questionCount }));
    await expect400(ctx.generatePaper({ questionCount }));
  }
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
});

test('QB-extra: direct generatePaper also enforces inventory and writes nothing on a shortfall', async () => {
  const approved = ['q-only-approved'];
  const pending = ['q-only-pending'];
  const { ctx } = createHarness({ approved, pending });
  await expect400(
    ctx.generatePaper({ knowledgePointIds: ['co-cache'], questionCount: 2, createdBy: 'teacher-x' }),
    /库存不足/,
  );
  assert.equal(ctx.papers.length, 0);
  assert.equal(ctx.paperRepository.saved.length, 0);
  const ok = await ctx.generatePaper({ knowledgePointIds: ['co-cache'], questionCount: 1, createdBy: 'teacher-x' });
  assert.equal(ok.questionCount, 1);
  assert.equal(ok.questions[0].id, 'q-only-approved');
});

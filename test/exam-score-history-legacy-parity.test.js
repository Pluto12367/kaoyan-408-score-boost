import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const shared = require('../packages/shared/dist/learning.js');
const asOf = new Date('2026-08-24T08:00:00.000Z');

async function loadCommonJs(path, dependencies = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  Function('require', 'module', 'exports', output)((specifier) => {
    if (specifier.includes('@kaoyan408/shared')) return shared;
    const key = Object.keys(dependencies).find((candidate) => specifier.includes(candidate));
    if (key) return dependencies[key];
    throw new Error(`Unexpected dependency: ${specifier}`);
  }, module, module.exports);
  return module.exports;
}

function fixture() {
  return {
    sessions: [
      {
        id: 's-late', userId: 'u-1', type: 'paper', completed: true,
        questionIds: ['q-1', 'q-2', 'q-3'],
        questionSnapshot: [
          { id: 'q-1', type: '选择题' },
          { id: 'q-2', type: '选择题' },
          { id: 'q-3', type: '综合题' },
        ],
        lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 2100000,
      },
      {
        id: 's-early', userId: 'u-1', type: 'paper', completed: true,
        questionIds: ['q-4', 'q-5'],
        questionSnapshot: [
          { id: 'q-4', type: '选择题' },
          { id: 'q-5', type: '综合题' },
        ],
        lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 1800000,
      },
      {
        id: 's-other-user', userId: 'u-2', type: 'paper', completed: true,
        questionIds: ['q-6'], questionSnapshot: [{ id: 'q-6', type: '选择题' }],
        lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 1200000,
      },
      {
        id: 's-practice', userId: 'u-1', type: 'practice_set', completed: true,
        questionIds: ['q-7'], questionSnapshot: [{ id: 'q-7', type: '选择题' }],
        lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 600000,
      },
      {
        id: 's-open', userId: 'u-1', type: 'paper', completed: false,
        questionIds: ['q-8'], questionSnapshot: [{ id: 'q-8', type: '选择题' }],
        lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 600000,
      },
      {
        id: 's-future', userId: 'u-1', type: 'paper', completed: true,
        questionIds: ['q-9'], questionSnapshot: [{ id: 'q-9', type: '选择题' }],
        lastActiveAt: '2026-08-25T08:00:00.000Z', totalActiveMs: 600000,
      },
    ],
    records: [
      { sessionId: 's-early', userId: 'u-1', questionId: 'q-4', correct: true, gradingMode: 'objective' },
      { sessionId: 's-early', userId: 'u-1', questionId: 'q-5', correct: true, gradingMode: 'self_assessed' },
      { sessionId: 's-late', userId: 'u-1', questionId: 'q-1', correct: true, gradingMode: 'objective' },
      { sessionId: 's-late', userId: 'u-1', questionId: 'q-2', correct: false, gradingMode: 'objective' },
      { sessionId: 's-late', userId: 'u-1', questionId: 'q-3', correct: true, gradingMode: 'self_assessed' },
      { sessionId: 's-other-user', userId: 'u-2', questionId: 'q-6', correct: true, gradingMode: 'objective' },
      { sessionId: 's-practice', userId: 'u-1', questionId: 'q-7', correct: true, gradingMode: 'objective' },
    ],
    assessmentHistoryItems: [
      { id: 'a-1', userId: 'u-1', score: 99, accuracyRate: 99 },
    ],
  };
}

/**
 * Approved P0-04-R1 reference semantics: objective accuracy only, denominator
 * proven by a typed question snapshot, trend nullable with percentage-point
 * wording and no fabricated 0% / 持平.
 */
function approvedReference(data, userId, now = asOf) {
  const sessions = data.sessions.filter((session) => session.userId === userId && session.type === 'paper' && session.completed && new Date(session.lastActiveAt) <= now);
  const history = sessions.flatMap((session) => {
    const snapshot = session.questionSnapshot ?? [];
    if (snapshot.length === 0) return [];
    if (!snapshot.some((question) => typeof question?.type === 'string' && question.type.length > 0)) return [];
    const typeById = new Map(snapshot.filter((question) => typeof question?.id === 'string').map((question) => [question.id, question.type]));
    const objectiveIds = new Set(session.questionIds.filter((questionId) => shared.isObjectiveQuestionType(typeById.get(questionId))));
    if (objectiveIds.size === 0) return [];
    const records = data.records.filter((record) =>
      record.userId === userId
      && record.sessionId === session.id
      && typeof record.questionId === 'string'
      && objectiveIds.has(record.questionId)
      && (record.gradingMode == null || record.gradingMode === 'objective' || record.gradingMode === 'automatic'));
    const correctCount = records.filter((record) => record.correct).length;
    return [{
      sessionId: session.id,
      date: session.lastActiveAt.slice(0, 10),
      totalQuestions: objectiveIds.size,
      correctCount,
      accuracyRate: Math.round((correctCount / objectiveIds.size) * 100),
      totalTimeMin: Math.round(session.totalActiveMs / 60000),
    }];
  }).sort((left, right) => left.date.localeCompare(right.date) || left.sessionId.localeCompare(right.sessionId));

  const latest = history.at(-1);
  const previous = history.at(-2);
  const trend = latest && previous ? latest.accuracyRate - previous.accuracyRate : null;
  const hasValid = history.length > 0;
  let trendLabel = 'insufficient_data：暂无有效客观考试记录';
  if (hasValid) {
    if (trend === null) trendLabel = '暂无可比较历史';
    else if (trend > 0) trendLabel = `较上次提升 ${trend} 个百分点`;
    else if (trend < 0) trendLabel = `较上次下降 ${Math.abs(trend)} 个百分点`;
    else trendLabel = '与上次持平';
  }
  return {
    userId,
    totalExams: history.length,
    latestAccuracyRate: latest?.accuracyRate ?? null,
    trend,
    trendLabel,
    objectiveAccuracyStatus: hasValid ? 'ready' : 'insufficient_data',
    objectiveAccuracyReason: hasValid ? null : 'insufficient_data:no_objective_exam_records',
    history,
  };
}

async function createNew(data) {
  const projectionModule = await loadCommonJs('apps/api/src/study/exam-score-history.projection.service.ts', {
    // Mirror the real builder's normalization (exams defaults to []); a pure identity
    // stub breaks the empty-branch snapshot shape and crashes the adapter.
    'exam-score-history.snapshot': { buildExamScoreHistorySnapshot: (input) => ({ exams: [], ...input }) },
  });
  const adapterModule = await loadCommonJs('apps/api/src/study/exam-score-history.adapter.ts', {
    'study-date': { studyDateKey: (value) => String(value).slice(0, 10) },
  });
  const service = new projectionModule.ExamScoreHistoryProjectionService({
    sessions: { loadAll: async () => data.sessions },
    practiceRecords: { listByUser: async (userId) => data.records.filter((record) => record.userId === userId) },
  });
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://test';
  try {
    const snapshot = await service.getSnapshot('u-1', asOf);
    return adapterModule.toLegacyExamScoreHistory(snapshot);
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

test('parity: empty data returns insufficient_data, never 0% or 持平', async () => {
  const data = { sessions: [], records: [], assessmentHistoryItems: [] };
  const actual = await createNew(data);
  assert.deepEqual(actual, approvedReference(data, 'u-1'));
  assert.equal(actual.latestAccuracyRate, null);
  assert.equal(actual.trend, null);
  assert.equal(actual.objectiveAccuracyStatus, 'insufficient_data');
});

test('parity: single completed paper session', async () => {
  const data = fixture();
  data.sessions = [data.sessions[1]];
  data.records = data.records.filter((record) => record.sessionId === 's-early');
  assert.deepEqual(await createNew(data), approvedReference(data, 'u-1'));
});

test('parity: multiple completed paper sessions and ordering', async () => {
  const data = fixture();
  const actual = await createNew(data);
  const expected = approvedReference(data, 'u-1');
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual.history.map((item) => item.sessionId), ['s-early', 's-late']);
});

test('parity: non-paper, incomplete, future, and other-user sessions are excluded', async () => {
  const data = fixture();
  const actual = await createNew(data);
  assert.equal(actual.totalExams, 2);
  assert.equal(actual.history.some((item) => ['s-practice', 's-open', 's-future', 's-other-user'].includes(item.sessionId)), false);
  assert.deepEqual(actual, approvedReference(data, 'u-1'));
});

test('parity: practice records associate by sessionId and objective correctCount matches', async () => {
  const data = fixture();
  const actual = await createNew(data);
  assert.equal(actual.history.find((item) => item.sessionId === 's-early').correctCount, 1);
  assert.equal(actual.history.find((item) => item.sessionId === 's-late').correctCount, 1);
  assert.deepEqual(actual, approvedReference(data, 'u-1'));
});

test('parity: objective accuracyRate, totalTimeMin, and date match', async () => {
  const data = fixture();
  const actual = await createNew(data);
  assert.deepEqual(actual.history, [
    { sessionId: 's-early', date: '2026-08-22', totalQuestions: 1, correctCount: 1, accuracyRate: 100, totalTimeMin: 30 },
    { sessionId: 's-late', date: '2026-08-23', totalQuestions: 2, correctCount: 1, accuracyRate: 50, totalTimeMin: 35 },
  ]);
});

test('parity: trend, trendLabel, latestAccuracyRate match approved percentage-point semantics', async () => {
  const data = fixture();
  const actual = await createNew(data);
  const expected = approvedReference(data, 'u-1');
  assert.equal(actual.trend, expected.trend);
  assert.equal(actual.trend, -50);
  assert.equal(actual.trendLabel, '较上次下降 50 个百分点');
  assert.equal(actual.latestAccuracyRate, 50);
});

test('parity: assessmentHistoryItems do not enter exam score history', async () => {
  const data = fixture();
  const actual = await createNew(data);
  assert.equal(actual.totalExams, 2);
  assert.equal(actual.history.some((item) => item.sessionId === 'a-1'), false);
  assert.deepEqual(actual, approvedReference(data, 'u-1'));
});

test('parity: fixed asOf produces identical output', async () => {
  const data = fixture();
  const first = await createNew(data);
  const second = await createNew(data);
  assert.deepEqual(first, second);
  assert.deepEqual(first, approvedReference(data, 'u-1', asOf));
});

test('R1-03 parity: a session without a question snapshot is insufficient_data, never a fabricated 0%', async () => {
  const data = {
    sessions: [{
      id: 's-no-snapshot', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-legacy'], lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 600000,
    }],
    records: [{ sessionId: 's-no-snapshot', userId: 'u-1', questionId: 'q-legacy', correct: false, gradingMode: 'self_assessed' }],
    assessmentHistoryItems: [],
  };
  const actual = await createNew(data);
  assert.deepEqual(actual, approvedReference(data, 'u-1'));
  assert.deepEqual(actual.history, []);
  assert.equal(actual.latestAccuracyRate, null);
  assert.equal(actual.objectiveAccuracyStatus, 'insufficient_data');
});

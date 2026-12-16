import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const shared = require('../packages/shared/dist/learning.js');

function transpile(source, fileName, dependencies = {}) {
  const output = ts.transpileModule(source, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  Function('require', 'module', 'exports', output)((specifier) => {
    if (specifier.includes('@kaoyan408/shared')) return shared;
    for (const [key, value] of Object.entries(dependencies)) {
      if (specifier.includes(key)) return value;
    }
    throw new Error(`Unexpected dependency: ${specifier}`);
  }, module, module.exports);
  return module.exports;
}

async function loadProjection() {
  const source = await readFile(new URL('../apps/api/src/study/exam-score-history.projection.service.ts', import.meta.url), 'utf8');
  return transpile(source, 'exam-score-history.projection.service.ts', {
    'exam-score-history.snapshot': { buildExamScoreHistorySnapshot: (input) => input },
    'learning-session.repository': {},
    'practice-record.repository': {},
  });
}

async function loadAdapter() {
  const source = await readFile(new URL('../apps/api/src/study/exam-score-history.adapter.ts', import.meta.url), 'utf8');
  return transpile(source, 'exam-score-history.adapter.ts', {
    'study-date': { studyDateKey: (value) => String(value).slice(0, 10) },
  });
}

const asOf = new Date('2026-08-24T08:00:00.000Z');

function sessions() {
  return [
    {
      id: 's-1', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-1', 'q-2'],
      questionSnapshot: [{ id: 'q-1', type: '选择题' }, { id: 'q-2', type: '判断题' }],
      lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 1800000,
    },
    {
      id: 's-2', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-3', 'q-4'],
      questionSnapshot: [{ id: 'q-3', type: '选择题' }, { id: 'q-4', type: '多选题' }],
      lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 2100000,
    },
    {
      id: 's-3', userId: 'u-2', type: 'paper', completed: true,
      questionIds: ['q-5'], questionSnapshot: [{ id: 'q-5', type: '选择题' }],
      lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 1200000,
    },
    {
      id: 's-4', userId: 'u-1', type: 'practice_set', completed: true,
      questionIds: ['q-6'], questionSnapshot: [{ id: 'q-6', type: '选择题' }],
      lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 1200000,
    },
    {
      id: 's-5', userId: 'u-1', type: 'paper', completed: false,
      questionIds: ['q-7'], questionSnapshot: [{ id: 'q-7', type: '选择题' }],
      lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 1200000,
    },
  ];
}

function records() {
  return [
    { sessionId: 's-1', questionId: 'q-1', correct: true, gradingMode: 'objective' },
    { sessionId: 's-1', questionId: 'q-2', correct: false, gradingMode: 'objective' },
    { sessionId: 's-2', questionId: 'q-3', correct: true, gradingMode: 'objective' },
    { sessionId: 's-2', questionId: 'q-4', correct: true, gradingMode: 'objective' },
    { sessionId: 's-4', questionId: 'q-6', correct: true, gradingMode: 'objective' },
    { sessionId: 's-5', questionId: 'q-7', correct: true, gradingMode: 'objective' },
  ];
}

async function createService(sessionData = sessions(), recordData = records()) {
  const projection = await loadProjection();
  const sessionRepo = { loadAll: async () => sessionData };
  const recordRepo = { listByUser: async () => recordData };
  const service = new projection.ExamScoreHistoryProjectionService({
    sessions: sessionRepo,
    practiceRecords: recordRepo,
  });
  return { service, projection };
}

async function withDatabaseUrl(fn) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://test';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

test('projection applies userId, type and completed filters', async () => {
  const { service } = await createService();
  await withDatabaseUrl(async () => {
    const snapshot = await service.getSnapshot('u-1', asOf);
    assert.equal(snapshot.userId, 'u-1');
    assert.equal(snapshot.exams.length, 2);
    assert.equal(snapshot.exams[0].sessionId, 's-1');
    assert.equal(snapshot.exams[1].sessionId, 's-2');
  });
});

test('projection aggregates objective correctCount and session totals', async () => {
  const { service } = await createService();
  await withDatabaseUrl(async () => {
    const snapshot = await service.getSnapshot('u-1', asOf);
    const s1 = snapshot.exams.find((item) => item.sessionId === 's-1');
    const s2 = snapshot.exams.find((item) => item.sessionId === 's-2');
    assert.equal(s1.correctCount, 1);
    assert.equal(s1.totalQuestions, 2);
    assert.equal(s1.totalActiveMs, 1800000);
    assert.equal(s2.correctCount, 2);
    assert.equal(s2.totalQuestions, 2);
    assert.equal(s2.totalActiveMs, 2100000);
  });
});

test('projection filters by asOf and excludes DTO fields', async () => {
  const { service } = await createService();
  await withDatabaseUrl(async () => {
    const snapshot = await service.getSnapshot('u-1', new Date('2026-08-22T23:59:59.000Z'));
    assert.equal(snapshot.exams.length, 1);
    const root = JSON.stringify(snapshot);
    for (const forbidden of ['accuracyRate', 'trend', 'trendLabel', 'latestAccuracyRate', 'recommendation', 'nextAction', 'reason']) {
      assert.equal(root.includes(`"${forbidden}"`), false, `${forbidden} must not be present`);
    }
  });
});

test('projection source boundary excludes controller, service and Prisma direct query', async () => {
  const source = await readFile(new URL('../apps/api/src/study/exam-score-history.projection.service.ts', import.meta.url), 'utf8');
  for (const forbidden of ['StudyService', 'Controller', 'recommendation', 'accuracyRate', 'trendLabel']) {
    assert.equal(source.includes(forbidden), false, `${forbidden} must not be present`);
  }
});

// ---------------------------------------------------------------------------
// P0-04-R1 — objective eligibility, denominator and missing-evidence cases
// ---------------------------------------------------------------------------

test('R1-02: 单选题 / 多选题 / MULTIPLE_CHOICE are objective; 综合题 is never objective', async () => {
  for (const type of ['选择题', '单选题', '多选题', '判断题', 'SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'JUDGEMENT']) {
    assert.equal(shared.isObjectiveQuestionType(type), true, `${type} must be objective`);
  }
  for (const type of ['综合题', 'COMPREHENSIVE', '简答题', '', null, undefined]) {
    assert.equal(shared.isObjectiveQuestionType(type), false, `${String(type)} must not be objective`);
  }
  const dataSessions = [
    {
      id: 's-single', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-single'], questionSnapshot: [{ id: 'q-single', type: '单选题' }],
      lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
    },
    {
      id: 's-multi', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-multi-cn', 'q-multi-en'], questionSnapshot: [
        { id: 'q-multi-cn', type: '多选题' },
        { id: 'q-multi-en', type: 'MULTIPLE_CHOICE' },
      ],
      lastActiveAt: '2026-08-23T08:00:00.000Z', totalActiveMs: 60000,
    },
  ];
  const dataRecords = [
    { sessionId: 's-single', questionId: 'q-single', correct: true, gradingMode: 'objective' },
    { sessionId: 's-multi', questionId: 'q-multi-cn', correct: true, gradingMode: 'objective' },
    { sessionId: 's-multi', questionId: 'q-multi-en', correct: false, gradingMode: 'objective' },
  ];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const snapshot = await service.getSnapshot('u-1', asOf);
    const dto = adapter.toLegacyExamScoreHistory(snapshot);
    assert.equal(dto.history.length, 2);
    assert.equal(dto.history[0].totalQuestions, 1);
    assert.equal(dto.history[0].correctCount, 1);
    assert.equal(dto.history[0].accuracyRate, 100, 'single-choice correct produces real 100%');
    assert.equal(dto.history[1].totalQuestions, 2);
    assert.equal(dto.history[1].correctCount, 1);
    assert.equal(dto.history[1].accuracyRate, 50, '多选题/MULTIPLE_CHOICE are counted as objective');
  });
});

test('R1-01: single valid objective exam gives real rate and null trend (never 持平)', async () => {
  const dataSessions = [{
    id: 's-one', userId: 'u-1', type: 'paper', completed: true,
    questionIds: ['q-1'], questionSnapshot: [{ id: 'q-1', type: '单选题' }],
    lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
  }];
  const dataRecords = [{ sessionId: 's-one', questionId: 'q-1', correct: true, gradingMode: 'objective' }];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const dto = adapter.toLegacyExamScoreHistory(await service.getSnapshot('u-1', asOf));
    assert.equal(dto.latestAccuracyRate, 100);
    assert.equal(dto.trend, null);
    assert.equal(dto.trendLabel, '暂无可比较历史');
    assert.equal(dto.objectiveAccuracyStatus, 'ready');
  });
});

test('R1-03/R1-01: pure subjective self-only session never generates a 0% history row', async () => {
  const dataSessions = [{
    id: 's-pure-self', userId: 'u-1', type: 'paper', completed: true,
    questionIds: ['q-sub'], questionSnapshot: [{ id: 'q-sub', type: '综合题' }],
    lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
  }];
  const dataRecords = [{ sessionId: 's-pure-self', questionId: 'q-sub', correct: false, gradingMode: 'self_assessed' }];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const snapshot = await service.getSnapshot('u-1', asOf);
    assert.deepEqual(snapshot.exams, []);
    const dto = adapter.toLegacyExamScoreHistory(snapshot);
    assert.deepEqual(dto.history, []);
    assert.equal(dto.latestAccuracyRate, null);
    assert.equal(dto.trend, null);
    assert.equal(dto.objectiveAccuracyStatus, 'insufficient_data');
    assert.match(dto.objectiveAccuracyReason, /insufficient_data/);
    assert.doesNotMatch(dto.trendLabel, /持平/);
  });
});

test('R1-03/R1-01: pure AI-assisted self exam never generates a 0% history row', async () => {
  const dataSessions = [{
    id: 's-pure-ai', userId: 'u-1', type: 'paper', completed: true,
    questionIds: ['q-sub'], questionSnapshot: [{ id: 'q-sub', type: '综合题' }],
    lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
  }];
  const dataRecords = [{ sessionId: 's-pure-ai', questionId: 'q-sub', correct: true, gradingMode: 'ai_assisted_self' }];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const dto = adapter.toLegacyExamScoreHistory(await service.getSnapshot('u-1', asOf));
    assert.deepEqual(dto.history, []);
    assert.equal(dto.latestAccuracyRate, null);
    assert.equal(dto.trend, null);
    assert.equal(dto.objectiveAccuracyStatus, 'insufficient_data');
  });
});

test('R1-03: missing snapshot with only self records never fabricates 0% history', async () => {
  const dataSessions = [{
    id: 's-legacy-self', userId: 'u-1', type: 'paper', completed: true,
    questionIds: ['q-sub'], lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
  }];
  const dataRecords = [{ sessionId: 's-legacy-self', questionId: 'q-sub', correct: false, gradingMode: 'self_assessed' }];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const dto = adapter.toLegacyExamScoreHistory(await service.getSnapshot('u-1', asOf));
    assert.deepEqual(dto.history, []);
    assert.equal(dto.latestAccuracyRate, null);
    assert.equal(dto.trend, null);
    assert.equal(dto.objectiveAccuracyStatus, 'insufficient_data');
  });
});

test('R1-03: untyped legacy snapshot is insufficient_data and never guessed as objective evidence', async () => {
  const dataSessions = [{
    id: 's-untyped', userId: 'u-1', type: 'paper', completed: true,
    questionIds: ['q-1'], questionSnapshot: [{ id: 'q-1' }],
    lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
  }];
  const dataRecords = [{ sessionId: 's-untyped', questionId: 'q-1', correct: true, gradingMode: 'objective' }];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const dto = adapter.toLegacyExamScoreHistory(await service.getSnapshot('u-1', asOf));
    assert.deepEqual(dto.history, []);
    assert.equal(dto.objectiveAccuracyStatus, 'insufficient_data');
    assert.equal(dto.latestAccuracyRate, null);
  });
});

test('R1-03: mixed paper objective denominator includes unanswered objective questions (no inflated accuracy)', async () => {
  const dataSessions = [{
    id: 's-mixed', userId: 'u-1', type: 'paper', completed: true,
    questionIds: ['q-obj-correct', 'q-obj-wrong', 'q-obj-unanswered', 'q-sub'],
    questionSnapshot: [
      { id: 'q-obj-correct', type: '选择题' },
      { id: 'q-obj-wrong', type: '单选题' },
      { id: 'q-obj-unanswered', type: '多选题' },
      { id: 'q-sub', type: '综合题' },
    ],
    lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
  }];
  const dataRecords = [
    { sessionId: 's-mixed', questionId: 'q-obj-correct', correct: true, gradingMode: 'objective' },
    { sessionId: 's-mixed', questionId: 'q-obj-wrong', correct: false, gradingMode: 'objective' },
    { sessionId: 's-mixed', questionId: 'q-sub', correct: true, gradingMode: 'self_assessed' },
  ];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const snapshot = await service.getSnapshot('u-1', asOf);
    assert.equal(snapshot.exams.length, 1);
    assert.equal(snapshot.exams[0].totalQuestions, 3, 'objective denominator = 3 (unanswered objective included)');
    assert.equal(snapshot.exams[0].correctCount, 1);
    const dto = adapter.toLegacyExamScoreHistory(snapshot);
    assert.equal(dto.history[0].accuracyRate, 33, '1/3 objective accuracy, self and unanswered not manipulated');
  });
});

test('R1-03/R1-01: missing-evidence legacy session never fabricates a comparable trend against a valid exam', async () => {
  const dataSessions = [
    {
      id: 's-legacy', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-old'], lastActiveAt: '2026-08-21T08:00:00.000Z', totalActiveMs: 60000,
    },
    {
      id: 's-valid', userId: 'u-1', type: 'paper', completed: true,
      questionIds: ['q-1', 'q-2'], questionSnapshot: [{ id: 'q-1', type: '选择题' }, { id: 'q-2', type: '判断题' }],
      lastActiveAt: '2026-08-22T08:00:00.000Z', totalActiveMs: 60000,
    },
  ];
  const dataRecords = [
    { sessionId: 's-legacy', questionId: 'q-old', correct: false, gradingMode: 'self_assessed' },
    { sessionId: 's-valid', questionId: 'q-1', correct: true, gradingMode: 'objective' },
    { sessionId: 's-valid', questionId: 'q-2', correct: true, gradingMode: 'objective' },
  ];
  const { service } = await createService(dataSessions, dataRecords);
  const adapter = await loadAdapter();
  await withDatabaseUrl(async () => {
    const dto = adapter.toLegacyExamScoreHistory(await service.getSnapshot('u-1', asOf));
    assert.equal(dto.history.length, 1, 'legacy missing-evidence session is not guessed into numeric history');
    assert.equal(dto.latestAccuracyRate, 100);
    assert.equal(dto.trend, null, 'cannot compare against a fabricated legacy 0%');
    assert.equal(dto.trendLabel, '暂无可比较历史');
  });
});

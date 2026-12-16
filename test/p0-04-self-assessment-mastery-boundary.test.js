/**
 * P0-04 — Evidence ↔ Mastery boundary.
 *
 * Approved semantics:
 *   - objective auto-graded attempts alone may update UserKnowledgeMastery;
 *   - self_assessed / ai_assisted_self are recorded and retain PROXY loss /
 *     review value but never change mastery or objective accuracy;
 *   - missing or unknown grading provenance is not upgraded into evidence;
 *   - server-derived grading eligibility cannot be forged by the client.
 *
 * Batch A covers capability writes and shared objective statistics.
 * Batch B covers reports, history and UI surfaces.
 */
import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { ScoreCenterService } from '../apps/api/dist/score-center/service.js';
import { StudyService } from '../apps/api/dist/study/study.service.js';
import { buildExamDiagnosis } from '../apps/api/dist/study/exam-diagnosis.js';
import { buildOverviewReportProjection } from '../apps/api/dist/study/overview-report-projection.service.js';
import { ExamScoreHistoryProjectionService } from '../apps/api/dist/study/exam-score-history.projection.service.js';
import {
  computeWeaknessReport,
  gradePracticeSessionAnswers,
} from '../packages/shared/dist/learning.js';
import { buildLearningProfile } from '../packages/shared/dist/learningProfile.js';

function createMemoryScoreDb() {
  const rows = new Map();
  const writes = { create: 0, update: 0, snapshot: 0, wrongQuestion: 0 };
  const keyOf = (userId, nodeId) => `${userId}:${nodeId}`;
  return {
    rows,
    writes,
    questionKnowledgeNodeTag: {
      findMany: async () => [{ knowledgeNodeId: 'node-1', role: 'PRIMARY', confidence: 1, taggedBy: 'test', source: 'test' }],
    },
    knowledgeNode: {
      findMany: async () => [{ id: 'node-1', isActive: true, difficulty: 3 }],
    },
    userKnowledgeMastery: {
      findUnique: async ({ where }) => {
        const ref = where?.userId_knowledgeNodeId;
        if (!ref) return null;
        return rows.get(keyOf(ref.userId, ref.knowledgeNodeId)) ?? null;
      },
      create: async ({ data }) => {
        writes.create += 1;
        const row = { id: `mastery-${writes.create}`, ...data };
        rows.set(keyOf(data.userId, data.knowledgeNodeId), row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        writes.update += 1;
        const entry = [...rows.entries()].find(([, row]) => row.id === where.id && row.version === where.version);
        if (!entry) return { count: 0 };
        const row = entry[1];
        const { version, ...rest } = data;
        entry[1] = { ...row, ...rest, version: row.version + 1 };
        return { count: 1 };
      },
    },
    userMasterySnapshot: {
      upsert: async () => {
        writes.snapshot += 1;
        return { id: `snapshot-${writes.snapshot}` };
      },
    },
    wrongQuestionReview: {
      upsert: async () => {
        writes.wrongQuestion += 1;
        return { id: `wrong-${writes.wrongQuestion}` };
      },
    },
  };
}

async function withDatabaseUrl(fn) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test?schema=public';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

function attempt(overrides = {}) {
  return {
    questionId: 'q-1',
    correct: true,
    timeSpentSec: 30,
    submittedAt: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Batch A — capability write gate
// ---------------------------------------------------------------------------

test('Batch A: ScoreCenterService.applyAttempts only writes mastery for explicit objective attempts', async () => {
  await withDatabaseUrl(async () => {
    const rejected = [
      { name: 'self_assessed', record: attempt({ gradingMode: 'self_assessed' }) },
      { name: 'ai_assisted_self', record: attempt({ gradingMode: 'ai_assisted_self' }) },
      { name: 'missing gradingMode', record: attempt({}) },
      { name: 'unknown gradingMode', record: attempt({ gradingMode: 'forged_source' }) },
    ];

    for (const { name, record } of rejected) {
      const db = createMemoryScoreDb();
      const service = new ScoreCenterService(db, {});
      await service.applyAttempts('student-1', [record]);
      assert.equal(db.writes.create + db.writes.update, 0, `${name}: no mastery row create/update`);
      assert.equal(db.writes.snapshot, 0, `${name}: no mastery snapshot`);
      assert.equal(db.writes.wrongQuestion, 0, `${name}: no objective wrong evidence`);
      assert.equal(db.rows.size, 0, `${name}: no mastery state stored`);
    }

    const db = createMemoryScoreDb();
    const service = new ScoreCenterService(db, {});
    await service.applyAttempts('student-1', [attempt({ gradingMode: 'objective', correct: true })]);
    assert.equal(db.writes.create, 1, 'objective attempt creates the mastery row');
    const row = db.rows.get('student-1:node-1');
    assert.ok(row);
    assert.equal(row.attempts, 1);
    assert.equal(row.correctCount, 1);
    assert.equal(row.wrongCount, 0);
    assert.equal(db.writes.snapshot, 1, 'objective attempt writes snapshot');
  });
});

test('Batch A: buildPracticeRecord derives objective/self grading from trusted question type, not client gradingMode', () => {
  const service = Object.create(StudyService.prototype);
  service.reviewSchedules = new Map();

  const base = {
    userId: 'student-1',
    questionId: 'q-1',
    knowledgePointId: 'kp-1',
    selectedAnswer: 'A',
    timeSpentSec: 30,
  };
  const objectiveQuestion = {
    id: 'q-1', type: '选择题', options: ['A', 'B'], answer: 'A', analysis: 'x',
    knowledgePointIds: ['kp-1'], difficulty: '中等', source: 'fixture', expectedTimeSec: 60,
  };
  const subjectiveQuestion = {
    id: 'q-sub', type: '综合题', options: ['作答区'], answer: '', analysis: 'x',
    knowledgePointIds: ['kp-1'], difficulty: '中等', source: 'fixture', expectedTimeSec: 300,
  };

  // Client cannot downgrade an objective question to self-assessment to escape
  // objective evidence (and cannot otherwise change its eligibility).
  const forgedObjective = service.buildPracticeRecord({
    ...base,
    questionSnapshot: objectiveQuestion,
    gradingMode: 'ai_assisted_self',
  });
  assert.equal(forgedObjective.gradingMode, 'objective');
  assert.equal(forgedObjective.correct, true);

  // Client cannot upgrade a subjective question to objective evidence.
  const forgedSubjective = service.buildPracticeRecord({
    ...base,
    questionId: 'q-sub',
    questionSnapshot: subjectiveQuestion,
    selectedAnswer: '推导内容',
    selfScore: 7,
    maxScore: 10,
    gradingMode: 'objective',
  });
  assert.equal(forgedSubjective.gradingMode, 'self_assessed');
  assert.equal(forgedSubjective.correct, true);

  const aiAssisted = service.buildPracticeRecord({
    ...base,
    questionId: 'q-sub',
    questionSnapshot: subjectiveQuestion,
    selectedAnswer: '推导内容',
    selfScore: 7,
    maxScore: 10,
    gradingMode: 'ai_assisted_self',
  });
  assert.equal(aiAssisted.gradingMode, 'ai_assisted_self');

  const missingMode = service.buildPracticeRecord({
    ...base,
    questionId: 'q-sub',
    questionSnapshot: subjectiveQuestion,
    selectedAnswer: '推导内容',
    selfScore: 2,
    maxScore: 10,
  });
  assert.equal(missingMode.gradingMode, 'self_assessed');
  assert.equal(missingMode.correct, false);
});

test('Batch A: shared grading maps automatic/self_scored to objective/self_assessed and excludes self from objective accuracy', () => {
  const result = gradePracticeSessionAnswers({
    questions: [
      { id: 'q-obj-correct', answer: 'B' },
      { id: 'q-obj-wrong', answer: 'A' },
      { id: 'q-subjective', answer: '', subjective: true },
    ],
    answers: {
      'q-obj-correct': { selectedAnswer: 'B', timeSpentSec: 30 },
      'q-obj-wrong': { selectedAnswer: 'C', timeSpentSec: 30 },
      'q-subjective': { selectedAnswer: '推导', timeSpentSec: 120, selfScore: 7, maxScore: 10 },
    },
  });

  assert.equal(result.records.length, 3, 'all answers remain recorded');
  assert.equal(result.records[2].gradingMode, 'self_scored');
  assert.equal(result.records[2].selfScore, 7);
  assert.equal(result.records[2].correct, true, 'self-report threshold remains retained for review value');
  assert.equal(result.correctCount, 1, 'objective correct count only');
  assert.equal(result.accuracyRate, 50, 'objective accuracy 1/2 = 50%');
});

test('Batch A: computeWeaknessReport excludes self_assessed/ai_assisted_self from objective accuracy and reports insufficient_data as null when no objective records exist', () => {
  const knowledgePoints = [
    { id: 'kp-1', subject: '操作系统', chapter: '进程管理', title: '进程同步', importance: 4, frequency: 4, prerequisites: [] },
  ];
  const record = (overrides) => ({
    knowledgePointId: 'kp-1',
    correct: true,
    timeSpentSec: 90,
    expectedTimeSec: 90,
    mistakeReason: null,
    submittedAt: '2026-12-16',
    ...overrides,
  });

  const mixed = computeWeaknessReport({
    knowledgePoints,
    targetScore: 110,
    records: [
      record({ gradingMode: 'objective', correct: true }),
      record({ gradingMode: 'self_assessed', correct: false, mistakeReason: '概念混淆' }),
      record({ gradingMode: 'ai_assisted_self', correct: false, mistakeReason: '计算错误' }),
    ],
  });
  assert.equal(mixed.accuracyRate, 100, 'only the objective record determines objective accuracy');

  const selfOnly = computeWeaknessReport({
    knowledgePoints,
    targetScore: 110,
    records: [
      record({ gradingMode: 'self_assessed', correct: true }),
      record({ gradingMode: 'ai_assisted_self', correct: false, mistakeReason: '概念混淆' }),
    ],
  });
  assert.equal(selfOnly.accuracyRate, null, 'no objective denominator → null, not 0%');
  assert.ok(selfOnly.weakPoints.every((point) => point.accuracyRate == null || point.attempts === 0), 'self records do not fabricate weak objective points');

  const unknownSource = computeWeaknessReport({
    knowledgePoints,
    targetScore: 110,
    records: [record({ correct: true })],
  });
  assert.equal(unknownSource.accuracyRate, null, 'missing/unknown gradingMode is not objective evidence');
});

// ---------------------------------------------------------------------------
// Batch B — reports, history, nullable semantics and UI claims
// ---------------------------------------------------------------------------

test('Batch B: learning profile null accuracy never becomes rising or fabricated ability', () => {
  const base = {
    userId: 'u-profile',
    loopStats: {
      diagnosticCompleted: true,
      practiceSetCount: 2,
      stageAssessmentCount: 1,
      reviewedWrongQuestionCount: 3,
      wrongQuestionCount: 0,
    },
    timeline: [],
    weakPoints: [],
    speedRisks: [],
    mistakeReasons: {},
  };
  const unknown = buildLearningProfile({
    ...base,
    summary: { name: '测试', accuracyRate: null, streakDays: 5 },
  });
  assert.equal(unknown.insights.learningState, 'stable', 'null accuracy must not satisfy >=75 rising branch');
  assert.notEqual(unknown.insights.learningState, 'rising');
  assert.doesNotMatch(unknown.insights.stateReason, /正确率偏低|能力差/);

  const rising = buildLearningProfile({
    ...base,
    summary: { name: '测试', accuracyRate: 82, streakDays: 5 },
  });
  assert.equal(rising.insights.learningState, 'rising', 'real objective accuracy keeps the approved rising branch');
});

test('Batch B: overview projection computes objective accuracy only and returns null when no objective denominator', () => {
  const input = (records) => ({
    userId: 'u-overview',
    asOf: '2026-12-16T12:00:00.000Z',
    practiceRecords: records,
    knowledgePoints: [],
  });
  const mixed = buildOverviewReportProjection(input([
    { id: 'r-obj', questionId: 'q1', knowledgePointId: 'kp', correct: true, timeSpentSec: 30, submittedAt: '2026-12-16T01:00:00.000Z', gradingMode: 'objective' },
    { id: 'r-self', questionId: 'q2', knowledgePointId: 'kp', correct: false, timeSpentSec: 60, submittedAt: '2026-12-16T01:05:00.000Z', gradingMode: 'self_assessed' },
  ]));
  assert.equal(mixed.practicePerformance.last7d.attemptCount, 1);
  assert.equal(mixed.practicePerformance.last7d.accuracyRate, 100, 'self record is excluded from objective accuracy');

  const selfOnly = buildOverviewReportProjection(input([
    { id: 'r-self-only', questionId: 'q2', knowledgePointId: 'kp', correct: true, timeSpentSec: 60, submittedAt: '2026-12-16T01:05:00.000Z', gradingMode: 'self_assessed' },
  ]));
  assert.equal(selfOnly.practicePerformance.last7d.attemptCount, 0);
  assert.equal(selfOnly.practicePerformance.last7d.accuracyRate, null, 'no objective denominator → null, not 0%');
  assert.equal(selfOnly.practicePerformance.last7d.dataStatus, 'insufficient_data');
});

test('Batch B: exam score history projection excludes self-only denominators and self-correct records', async () => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:55432/kaoyan408_test?schema=public';
  try {
    const service = new ExamScoreHistoryProjectionService({
      sessions: {
        loadAll: async () => [
          {
            id: 's-pure', userId: 'u-sh', type: 'paper', completed: true,
            questionIds: ['q-sub'],
            questionSnapshot: [{ id: 'q-sub', type: '综合题' }],
            lastActiveAt: '2026-12-16T01:00:00.000Z', totalActiveMs: 60000,
          },
          {
            id: 's-mixed', userId: 'u-sh', type: 'paper', completed: true,
            questionIds: ['q-obj', 'q-sub'],
            questionSnapshot: [{ id: 'q-obj', type: '选择题' }, { id: 'q-sub', type: '综合题' }],
            lastActiveAt: '2026-12-16T02:00:00.000Z', totalActiveMs: 60000,
          },
        ],
      },
      practiceRecords: {
        listByUser: async () => [
          { sessionId: 's-pure', questionId: 'q-sub', correct: true, gradingMode: 'self_assessed' },
          { sessionId: 's-mixed', questionId: 'q-obj', correct: false, gradingMode: 'objective' },
          { sessionId: 's-mixed', questionId: 'q-sub', correct: true, gradingMode: 'self_assessed' },
        ],
      },
    });
    const snapshot = await service.getSnapshot('u-sh', new Date('2026-12-16T03:00:00.000Z'));
    assert.deepEqual(snapshot.exams.map((exam) => exam.sessionId), ['s-mixed']);
    assert.equal(snapshot.exams[0].totalQuestions, 1);
    assert.equal(snapshot.exams[0].correctCount, 0, 'self-scored subjective record does not count as objective correct');
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});

test('Batch B: exam diagnosis without objective denominator returns null estimate and explicit insufficient_data', () => {
  const diagnosis = buildExamDiagnosis({
    report: {
      sessionId: 's-pure',
      summary: {
        totalQuestions: 1, answeredCount: 1, unansweredCount: 0,
        correctCount: 0, accuracyRate: null,
        objectiveQuestionCount: 0, objectiveCorrectCount: 0, objectiveAccuracyRate: null,
        objectiveAccuracyStatus: 'insufficient_data', objectiveAccuracyReason: 'insufficient_data:no_objective_questions',
        subjectiveQuestionCount: 1, subjectiveEarnedScore: 7, subjectiveMaxScore: 10, subjectiveScoreRate: 70,
        totalTimeSec: 60, timeLimitSec: 180, overtime: false,
      },
      subjectBreakdown: [{
        subject: '操作系统', totalQuestions: 1, correctCount: 0, accuracyRate: null,
        objectiveQuestionCount: 0, objectiveCorrectCount: 0, objectiveAccuracyRate: null,
        objectiveAccuracyStatus: 'insufficient_data', objectiveAccuracyReason: 'insufficient_data:no_objective_questions',
        totalTimeSec: 60, avgTimeSec: 60,
      }],
      knowledgePointLosses: [],
      unansweredQuestions: [],
    },
    lostQuestionIds: [], nodeIndex: { nodesByQuestion: {} }, nodeFrequency: {},
    recovery: null, targetScore: 110, asOf: '2026-12-16T03:00:00.000Z',
  });
  assert.equal(diagnosis.score150Estimate, null, 'no objective denominator forbids fabricated 150-scale estimate');
  assert.equal(diagnosis.objectiveAccuracyRate, null);
  assert.equal(diagnosis.objectiveAccuracyStatus, 'insufficient_data');
  assert.equal(diagnosis.perSubject[0].accuracyRate, null);
  assert.equal(diagnosis.perSubject[0].objectiveEarnedEstimate, null);
  assert.equal(diagnosis.gapDecomposition, null);
});

test('Batch B: student-facing copy removes uncalibrated score-gain promises and handles null displays', async () => {
  const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  const overview = await read('apps/web/src/features/dashboard/StudentProgressOverview.tsx');
  assert.doesNotMatch(overview, /预计提分空间/);
  assert.match(overview, /客观题正确率/);
  assert.match(overview, /规则估算，不是已验证提分/);

  const ledger = await read('apps/web/src/features/student/ScoreLedgerCard.tsx');
  assert.doesNotMatch(ledger, /提分账本/);
  assert.doesNotMatch(ledger, /挽回（可验证）/);
  assert.match(ledger, /OBSERVED 观测口径/);
  assert.match(ledger, /PROXY 估算口径/);

  const examReport = await read('apps/web/src/components/ExamReport.tsx');
  assert.match(examReport, /客观正确率（insufficient_data）/);
  assert.match(examReport, /历史练习正确率趋势/);

  const diagnosisPanel = await read('apps/web/src/features/report/ExamDiagnosisPanel.tsx');
  assert.match(diagnosisPanel, /insufficient_data/);

  const profileCard = await read('apps/web/src/features/dashboard/LearningProfileCard.tsx');
  assert.match(profileCard, /客观题正确率/);
  assert.match(profileCard, /accuracyRate === null \? '--'/);
});

test('P0-04-R1: score history copy and teacher/home displays no longer package objective accuracy as exam points', async () => {
  const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

  const examReport = await read('apps/web/src/components/ExamReport.tsx');
  assert.match(examReport, /最近客观题正确率/);
  assert.match(examReport, /百分点，不代表已验证提分/);
  assert.doesNotMatch(examReport, /共 \{scoreHistory\.totalExams\} 次练习/);

  const launchpad = await read('apps/web/src/features/onboarding/StudentLaunchpad.tsx');
  assert.match(launchpad, /客观题正确率/);
  assert.doesNotMatch(launchpad, /本次模拟：\$\{examResult\.score\} 分/);

  const teacherWorkspace = await read('apps/web/src/features/teacher/TeacherWorkspace.tsx');
  assert.match(teacherWorkspace, /客观题正确率/);
  assert.doesNotMatch(teacherWorkspace, /客观题得分/);

  const teacherActions = await read('apps/web/src/features/teacher/useTeacherActions.ts');
  assert.match(teacherActions, /客观题正确率 \$\{result\.accuracyRate\}%/);
  assert.doesNotMatch(teacherActions, /\$\{result\.score\} 分/);
  assert.doesNotMatch(teacherActions, /\$\{mockResult\.score\} 分/);
});

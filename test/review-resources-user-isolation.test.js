import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register');
const { StudyService } = require('../apps/api/src/study/study.service.ts');
const { resolveReviewPointAccuracyRate } = require('../apps/api/src/study/review-resources-recommendation.adapter.ts');

function createStateService({ accuracyByNode = {}, kpIdsByNodeId = {} } = {}) {
  const unavailable = { enabled: false };
  const recommendation = {
    async runRecommendationForUser(userId) {
      return {
        result: {
          items: [
            {
              kind: 'KNOWLEDGE',
              knowledgeNodeId: 'node-co-cache',
              facts: { mastery: 0.25 },
            },
          ],
        },
        nodeById: new Map([
          ['node-co-cache', { id: 'node-co-cache', name: 'Cache 映射与替换', subject: '计算机组成原理' }],
        ]),
        accuracyRateByNode: accuracyByNode[userId] ?? {},
      };
    },
  };
  const prisma = {
    knowledgePointNodeMap: {
      async findMany({ where }) {
        const nodeIds = where?.knowledgeNodeId?.in ?? [];
        const rows = [];
        for (const knowledgeNodeId of nodeIds) {
          for (const knowledgePointId of kpIdsByNodeId[knowledgeNodeId] ?? []) {
            rows.push({ knowledgeNodeId, knowledgePointId });
          }
        }
        return rows;
      },
    },
  };

  return new StudyService(
    { listQuestions: () => [] }, // 0 questionsService
    unavailable,                 // 1 aiTutorService
    unavailable,                 // 2 practiceRecordRepository
    unavailable,                 // 3 learningProgressRepository
    unavailable,                 // 4 learningSessionRepository
    unavailable,                 // 5 learningProfileRepository
    unavailable,                 // 6 knowledgePointRepository
    unavailable,                 // 7 assessmentHistoryRepository
    unavailable,                 // 8 paperRepository
    unavailable,                 // 9 systemConfigRepository
    unavailable,                 // 10 reviewScheduleRepository
    unavailable,                 // 11 examReviewPlanRepository
    unavailable,                 // 12 onboardingPlanRepository
    unavailable,                 // 13 betaMetricsService
    { get: () => null },         // 14 authenticatedUsers
    unavailable,                 // 15 teacherStudentAuthorizations
    unavailable,                 // 16 adminUsers
    unavailable,                 // 17 feedbackRepository
    { record: async () => {} },  // 18 userEventRepository
    undefined,                   // 19 scoreCenterService
    prisma,                      // 20 prisma
    undefined,                   // 21 answerReceipts
    undefined,                   // 22 masterySummaryProjection
    recommendation,              // 23 recommendation
  );
}

test('isolates review-resource accuracy from other users practice records in StudyService', async (t) => {
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://unit:unit@127.0.0.1:5432/unit_test';
  t.after(() => {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  });

  const service = createStateService({
    kpIdsByNodeId: { 'node-co-cache': ['co-cache'] },
    accuracyByNode: {
      'u-target': { 'node-co-cache': 80 },
      'u-other': { 'node-co-cache': 0 },
    },
  });

  // Replace default seed records with another user's 0% streak on co-cache.
  service.records.splice(
    0,
    service.records.length,
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `foreign-${idx}`,
      userId: 'u-other',
      questionId: `q-f-${idx}`,
      knowledgePointId: 'co-cache',
      correct: false,
      timeSpentSec: 60,
      expectedTimeSec: 60,
      mistakeReason: '概念混淆',
      submittedAt: '2026-11-27',
    })),
  );

  // Case A: u-target has zero local memory records -> must use u-target's 80% node accuracy, never u-other's 0%.
  const targetDto = await service.getRecommendedReviewResources('u-target');
  const conceptCardA = targetDto.items.find((item) => item.resourceType === 'concept_card');
  const practiceSetA = targetDto.items.find((item) => item.resourceType === 'practice_set');
  assert.equal(conceptCardA.estimatedMinutes, 12);
  assert.equal(practiceSetA.difficulty, '提高');

  // Case B: u-target has only multi-KP records matching co-cache via knowledgePointIds[].
  service.records.push({
    id: 'target-multi-1',
    userId: 'u-target',
    questionId: 'q-t-1',
    knowledgePointId: 'ds-tree',
    knowledgePointIds: ['ds-tree', 'co-cache'],
    correct: false,
    timeSpentSec: 60,
    expectedTimeSec: 60,
    mistakeReason: '概念混淆',
    submittedAt: '2026-11-27',
  });

  const targetAfterMultiDto = await service.getRecommendedReviewResources('u-target');
  const conceptCardB = targetAfterMultiDto.items.find((item) => item.resourceType === 'concept_card');
  const practiceSetB = targetAfterMultiDto.items.find((item) => item.resourceType === 'practice_set');
  assert.equal(conceptCardB.estimatedMinutes, 18);
  assert.equal(practiceSetB.difficulty, '中等');
});

test('resolveReviewPointAccuracyRate scopes strictly by userId, matches multi-KP, and falls back deterministically', () => {
  const foreignRecords = [
    { userId: 'u-other', knowledgePointId: 'kp-1', knowledgePointIds: ['kp-1'], correct: false },
    { userId: 'u-other', knowledgePointId: 'kp-1', knowledgePointIds: ['kp-1'], correct: false },
  ];

  // No matching user records + node accuracy provided -> uses nodeAccuracyRate
  assert.equal(
    resolveReviewPointAccuracyRate({
      userId: 'u-target',
      knowledgePointId: 'kp-1',
      records: foreignRecords,
      nodeAccuracyRate: 82,
    }),
    82,
  );

  // Neither user records nor node accuracy -> default 70
  assert.equal(
    resolveReviewPointAccuracyRate({
      userId: 'u-target',
      knowledgePointId: 'kp-1',
      records: foreignRecords,
      nodeAccuracyRate: null,
    }),
    70,
  );

  // Target user multi-KP match overrides foreign records
  assert.equal(
    resolveReviewPointAccuracyRate({
      userId: 'u-target',
      knowledgePointId: 'kp-2',
      records: [
        ...foreignRecords,
        { userId: 'u-target', knowledgePointId: 'kp-1', knowledgePointIds: ['kp-1', 'kp-2'], correct: true },
        { userId: 'u-target', knowledgePointId: 'kp-2', correct: false },
      ],
      nodeAccuracyRate: 10,
    }),
    50,
  );
});

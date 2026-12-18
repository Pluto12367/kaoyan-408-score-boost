import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = 'apps/api/tsconfig.json';
require('ts-node/register/transpile-only');
const { StudyService } = require('../apps/api/src/study/study.service.ts');
const { QuestionsService } = require('../apps/api/src/questions/questions.service.ts');
const { toStudentQuestion } = require('../apps/api/src/questions/question-view.ts');
const { computeMasteryReport } = require('../packages/shared/dist/learning.js');

test('empty practice session remains resumable before persistence', async () => {
  const session = { type: 'practice_set', answers: {}, markedQuestions: [], questionIds: ['q'], questionSnapshot: [] };
  const receiver = { getOwnSession: () => session, submittingSessionIds: new Set(), applySessionProgress() {}, learningSessionRepository: { commitSubmission() { assert.fail('empty session reached persistence'); } } };
  await assert.rejects(StudyService.prototype.submitPracticeSession.call(receiver, 's', 'u', { answers: [] }), /至少作答/);
  assert.equal(session.completed, undefined);
  assert.equal(receiver.submittingSessionIds.size, 0);
});

test('same question cannot be submitted as its own variant', () => {
  const input = { questionId: 'a', variantQuestionId: 'a', questionSnapshot: { id: 'a', knowledgePointIds: ['x'], answer: 'C' } };
  assert.throws(() => StudyService.prototype.buildPracticeRecord.call({}, input), /变式/);
});

test('pending material stays out of the student catalog until named approval', async () => {
  delete process.env.DATABASE_URL;
  const service = new QuestionsService();
  const item = await service.createQuestion({ stem: 'sample', options: [], answer: 'x', analysis: 'solution',
    knowledgePointIds: ['ds-tree'], type: '综合题', difficulty: '困难', source: 'sample', year: 2026 });
  const visible = () => service.listQuestions().some(q => q.id === item.id);
  assert.equal(visible(), false);
  await service.approveReviewItem('review-question-' + item.id, 'teacher');
  assert.equal(visible(), true);
  await service.markReviewItemNeedsRecheck('review-question-' + item.id, 'teacher');
  assert.equal(visible(), false);
});

test('student essay projection hides solution', () => {
  assert.equal(toStudentQuestion({ type: '综合题', analysis: 'secret' }).analysis, '');
});

test('no evidence yields no measured mastery and repeats cannot establish transfer', () => {
  const point = { id: 'x', importance: 3, frequency: 3 };
  const metric = records => computeMasteryReport({ knowledgePoints: [point], records, targetScore: 110 }).points[0];
  assert.equal(metric([]).masteryRate, null);
  assert.equal(metric([]).status, 'untouched');
  const attempts = [1,2,3,4].map(id => ({ id, questionId: 'q', knowledgePointId: 'x', correct: true }));
  assert.notEqual(metric(attempts).status, 'mastered');
});

test('unrelated subjects never fill the similar question list', () => {
  const actual = StudyService.prototype.collectSimilarQuestions.call({
    knowledgePoints: [{ id: 'a', subject: 'DS' }, { id: 'b', subject: 'OS' }],
    questions: [{ id: 'b', knowledgePointIds: ['b'] }],
  }, { id: 'a', knowledgePointIds: ['a'] });
  assert.deepEqual(actual, []);
});

test('registration preferences never persist contact or invitation details', async () => {
  const source = readFileSync(new URL('../apps/web/src/features/onboarding/onboardingProfile.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
  const profile = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputText).toString('base64'));
  const store = new Map();
  global.window = { localStorage: { setItem: (k,v) => store.set(k,v), getItem: k => store.get(k), removeItem: k => store.delete(k) } };
  try {
    profile.saveOnboardingProfile({ ...profile.emptyOnboardingProfile, email: 'private', inviteCode: 'secret' });
    assert.equal(store.size, 0);
    assert.equal(profile.loadOnboardingProfile().inviteCode, '');
  } finally { delete global.window; }
});

test('AI audit records exclude prompt and raw response', async () => {
  const { AiTutorLogRepository } = require('../apps/api/src/study/ai-tutor-log.repository.ts');
  const repository = new AiTutorLogRepository({ aiTutorLog: { create: ({ data }) => ({ ...data, createdAt: new Date() }) } });
  Object.defineProperty(repository, 'enabled', { value: true });
  const row = await repository.create({ userId: 'u', questionId: null, prompt: 'private', response: 'secret' });
  assert.doesNotMatch(JSON.stringify(row), /private|secret/);
});

test('retention uses learning facts even when the request logs have expired', () => {
  const { retention } = require('../apps/api/src/study/beta-metrics.service.ts');
  const user = { createdAt: new Date('2026-01-01T15:30:00Z'), practiceRecords: [{ submittedAt: new Date('2026-01-01T16:30:00Z') }], reviewSchedules: [] };
  const inactive = { ...user, practiceRecords: [], operationLogs: [{ createdAt: new Date('2026-01-01T17:00:00Z') }] };
  assert.deepEqual(retention([user, inactive], 1, new Date('2026-12-14')), { eligible: 2, retained: 1 });
});

test('failed variant save leaves review cache intact', async () => {
  const key = require('../apps/api/src/study/review-schedule.repository.ts').scheduleKey('u', 'q');
  const prior = { consecutiveCorrect: 0, reviewCount: 0 };
  const ctx = { reviewSchedules: new Map([[key, prior]]), reviewAttemptsByKey: new Map(),
    reviewScheduleRepository: { async saveReview() { throw new Error('rollback'); } } };
  await assert.rejects(StudyService.prototype.applyVariantRetest.call(ctx, {userId:'u', questionId:'v', correct:true}, 'q'), /rollback/);
  assert.equal(ctx.reviewSchedules.get(key), prior);
  assert.equal(ctx.reviewAttemptsByKey.size, 0);
});

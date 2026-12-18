/**
 * P0-04 Evidence / Mastery boundary — real PostgreSQL + HTTP E2E.
 *
 * Verifies the approved product semantics on isolated test infrastructure:
 *   - self_assessed high/low and ai_assisted_self: PracticeRecord retained,
 *     formal UserKnowledgeMastery and snapshots untouched (strict provenance gate);
 *   - objective attempts still update mastery through the existing algorithm;
 *   - mixed paper: objective accuracy 1/2 = 50%, fresh mastery equals the
 *     objective-only comparison student, AssessmentHistory/ScoreAnchor write a
 *     legal MOCK accuracy_rate row, ScoreLossItem keeps OBSERVED vs PROXY lanes;
 *   - pure subjective paper: accuracyRate/objectiveAccuracyRate null +
 *     insufficient_data reason; no fake AssessmentHistoryItem, no fake
 *     ScoreAnchor row, no fake ScoreLoss row; practice records/self scores and
 *     completed session/report access remain available;
 *   - exam diagnosis returns no fabricated 150-point estimate without objective
 *     denominator;
 *   - auth guard and cross-user isolation rejection path.
 *
 * Prerequisite: docker compose -f compose.test.yml up -d --wait
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';

const require = createRequire(import.meta.url);
const { hashPassword } = require('../apps/api/dist/auth/password.js');

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const root = process.cwd();
const apiPort = Number(process.env.P0_04_API_PORT ?? 3294);
const apiUrl = `http://127.0.0.1:${apiPort}`;
const defaultDatabaseUrl = 'postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test?schema=public';

function resolveIsolatedDatabaseUrl(rawUrl) {
  const reject = () => {
    throw new Error('Refusing P0-04 integration: TEST_DATABASE_URL must target isolated local PostgreSQL 127.0.0.1:55432/kaoyan408_test?schema=public');
  };
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.trim() !== rawUrl) reject();
  let parsed;
  try { parsed = new URL(rawUrl); } catch { reject(); }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') reject();
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55432') reject();
  if (parsed.pathname !== '/kaoyan408_test') reject();
  if (parsed.search !== '?schema=public' || parsed.hash) reject();
  return rawUrl;
}

const databaseUrl = resolveIsolatedDatabaseUrl(process.env.TEST_DATABASE_URL ?? defaultDatabaseUrl);
const jwtSecret = 'p0-04-evidence-boundary-secret-0123456789';
const password = 'P0-04-Evidence-Password-1';
const runId = randomUUID().slice(0, 8);

const ids = {
  admin: `p004-admin-${runId}`,
  self: `p004-self-${runId}`,
  objective: `p004-obj-${runId}`,
  mixed: `p004-mix-${runId}`,
  pure: `p004-pure-${runId}`,
  node: `p004-node-${runId}`,
  point: `p004-point-${runId}`,
  qObjCorrect: `p004-q-obj-c-${runId}`,
  qObjWrong: `p004-q-obj-w-${runId}`,
  qSub: `p004-q-sub-${runId}`,
  mixedPaper: `p004-paper-mixed-${runId}`,
  purePaper: `p004-paper-pure-${runId}`,
};

let activeApi = null;
let prisma = null;
const steps = [];
function record(step, detail) {
  steps.push(`${step}: ${detail}`);
  console.log(`  ✓ ${step} — ${detail}`);
}

function startApi() {
  return spawn(process.execPath, ['dist/main.js'], {
    cwd: `${root}/apps/api`,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(apiPort),
      WEB_ORIGIN: 'http://127.0.0.1:5173',
      DATABASE_URL: databaseUrl,
      JWT_SECRET: jwtSecret,
      ALLOW_DEMO_AUTH: 'false',
      AI_API_KEY: '',
      EMBEDDING_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(child) {
  const deadline = Date.now() + 40_000;
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`API exited (${child.exitCode}): ${output.slice(-2000)}`);
    try {
      const response = await fetch(`${apiUrl}/health`);
      if (response.ok) return;
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`API health timeout: ${output.slice(-2000)}`);
}

async function request(method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${apiUrl}${path}`, init);
  const parsed = await response.json().catch(() => ({}));
  return { status: response.status, body: parsed };
}

async function postJson(path, body, headers) {
  const result = await request('POST', path, body, headers);
  assert.ok([200, 201].includes(result.status), `POST ${path} failed: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body;
}

async function getJson(path, headers) {
  const result = await request('GET', path, undefined, headers);
  assert.ok([200, 201].includes(result.status), `GET ${path} failed: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body;
}

async function login(email) {
  const body = await postJson('/auth/login', { email, password });
  assert.ok(body.accessToken, `login token missing for ${email}`);
  return { authorization: `Bearer ${body.accessToken}` };
}

async function masteryRows(userId) {
  return prisma.userKnowledgeMastery.findMany({ where: { userId } });
}

async function masteryRowFor(userId) {
  return prisma.userKnowledgeMastery.findFirst({ where: { userId, knowledgeNodeId: ids.node } });
}

async function seedBeforeBoot() {
  const migrate = spawnSync(npx, ['prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  assert.equal(migrate.status, 0, `migrate deploy failed: ${migrate.stderr || migrate.stdout}`);

  prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  const passwordHash = await hashPassword(password);
  for (const [id, role] of [
    [ids.admin, 'ADMIN'],
    [ids.self, 'STUDENT'],
    [ids.objective, 'STUDENT'],
    [ids.mixed, 'STUDENT'],
    [ids.pure, 'STUDENT'],
  ]) {
    await prisma.user.create({
      data: {
        id, email: `${id}@integration.test`, name: `P0-04 ${role} ${id.slice(-4)}`,
        role, passwordHash, trialStatus: 'ACTIVE', accountStatus: 'ACTIVE',
      },
    });
  }

  await prisma.knowledgeNode.create({
    data: {
      id: ids.node, subject: 'OPERATING_SYSTEM', nodeType: 'knowledge_point',
      name: `P0-04 节点 ${runId}`, importance: 4, difficulty: 3, syllabusVersion: 'test',
    },
  });
  await prisma.knowledgePoint.create({
    data: {
      id: ids.point, subject: 'OPERATING_SYSTEM', chapter: 'P0-04', title: 'P0-04 语义考点',
      importance: 4, frequency: 4, prerequisites: [],
      nodeMaps: { create: { knowledgeNodeId: ids.node, mappingType: 'PRIMARY', confidence: 1 } },
    },
  });

  const makeQuestion = (id, type, answer, maxScore, extra = {}) => ({
    id, familyId: `p004-fam-${id}`, versionNumber: 1, contentFingerprint: `fp-${id}`,
    stem: `P0-04 fixture ${id}`, options: ['A', 'B', 'C', 'D'], answer, analysis: 'fixture analysis',
    difficulty: 'MEDIUM', type, source: 'p0-04-integration', expectedTimeSec: 60,
    maxScore, ...extra,
  });
  const questions = [
    makeQuestion(ids.qObjCorrect, 'SINGLE_CHOICE', 'A', 2),
    makeQuestion(ids.qObjWrong, 'SINGLE_CHOICE', 'A', 2),
    makeQuestion(ids.qSub, 'COMPREHENSIVE', '', 10, { options: ['作答区', '作答区'], analysis: '按采分点自评参考' }),
  ];
  for (const row of questions) {
    await prisma.questionFamily.create({ data: { id: row.familyId } });
    await prisma.question.create({ data: row });
    await prisma.questionKnowledgePoint.create({ data: { questionId: row.id, knowledgePointId: ids.point } });
    await prisma.questionKnowledgeNodeTag.create({
      data: { questionId: row.id, knowledgeNodeId: ids.node, role: 'PRIMARY', confidence: 1, taggedBy: 'HUMAN', source: 'integration' },
    });
  }

  const createdAt = new Date().toISOString();
  const paperRows = [
    {
      id: ids.mixedPaper,
      title: 'P0-04 混合卷',
      questionCount: 3,
      questions: [
        { id: ids.qObjCorrect, stem: '客观答对题', type: '单选题', options: ['A', 'B', 'C', 'D'], answer: 'A', analysis: 'x', maxScore: 2 },
        { id: ids.qObjWrong, stem: '客观答错题', type: '单选题', options: ['A', 'B', 'C', 'D'], answer: 'A', analysis: 'x', maxScore: 2 },
        { id: ids.qSub, stem: '主观自评题', type: '综合题', options: ['作答区'], answer: '', analysis: '参考', maxScore: 10 },
      ],
    },
    {
      id: ids.purePaper,
      title: 'P0-04 纯主观卷',
      questionCount: 1,
      questions: [
        { id: ids.qSub, stem: '纯主观自评题', type: '综合题', options: ['作答区'], answer: '', analysis: '参考', maxScore: 10 },
      ],
    },
  ];
  for (const paper of paperRows) {
    await prisma.$transaction(async (tx) => {
      await tx.paper.create({
        data: {
          ...paper, paperType: '模拟卷', knowledgePointIds: [ids.point], estimatedMinutes: 30,
          createdBy: ids.admin, createdAt: new Date(createdAt),
        },
      });
      await tx.runtimeState.create({
        data: {
          key: `paper-publication:v1:${paper.id}`,
          value: {
            version: 1, paperId: paper.id, creatorId: ids.admin, creatorRole: 'admin',
            createdAt, status: 'draft', publisherId: null, publishedAt: null,
            scope: null, revokedBy: null, revokedAt: null, revision: 1,
          },
        },
      });
    });
  }
}

async function runJourney() {
  const admin = await login(`${ids.admin}@integration.test`);
  const self = await login(`${ids.self}@integration.test`);
  const objective = await login(`${ids.objective}@integration.test`);
  const mixed = await login(`${ids.mixed}@integration.test`);
  const pure = await login(`${ids.pure}@integration.test`);

  // Rejection path: unauthenticated request must 401.
  const unauth = await request('GET', '/exam/score-history');
  assert.equal(unauth.status, 401, 'unauthenticated history read must 401');

  for (const paperId of [ids.mixedPaper, ids.purePaper]) {
    const published = await postJson(`/papers/${paperId}/publish`, { scope: 'all_students' }, admin);
    assert.equal(published.status, 'published', `paper ${paperId} must publish through real admin endpoint`);
  }
  record('fixtures', 'isolated DB + 5 users + 3 questions + 2 published papers ready');

  // -------------------------------------------------------------------------
  // 1. Self / AI-assisted self never touch formal mastery or snapshots.
  // -------------------------------------------------------------------------
  const selfBase = `/practice-records`;
  const highSelf = await postJson(selfBase, {
    questionId: ids.qSub, knowledgePointId: ids.point, selectedAnswer: 'high self answer',
    timeSpentSec: 60, selfScore: 9, maxScore: 10,
  }, { ...self, 'idempotency-key': `p004-self-high-${runId}` });
  assert.equal(highSelf.gradingMode, 'self_assessed');
  assert.equal(highSelf.correct, true, 'self-report threshold remains retained for review/reference');

  const lowSelf = await postJson(selfBase, {
    questionId: ids.qSub, knowledgePointId: ids.point, selectedAnswer: 'low self answer',
    timeSpentSec: 60, selfScore: 2, maxScore: 10,
  }, { ...self, 'idempotency-key': `p004-self-low-${runId}` });
  assert.equal(lowSelf.gradingMode, 'self_assessed');
  assert.equal(lowSelf.correct, false);
  assert.equal((await masteryRows(ids.self)).length, 0, 'self-assessed high/low never create UserKnowledgeMastery');
  assert.equal(await prisma.userMasterySnapshot.count({ where: { userId: ids.self } }), 0, 'self-assessed attempts create no mastery snapshot');

  const schedule = await prisma.reviewSchedule.findUnique({
    where: { userId_questionId: { userId: ids.self, questionId: ids.qSub } },
  });
  assert.ok(schedule, 'low self-assessment still retains review/re-practice value');

  const aiSession = await postJson('/sessions/practice/start', {
    type: 'practice_set', questionIds: [ids.qSub],
  }, self);
  const aiSubmit = await postJson(`/sessions/practice/${aiSession.id}/submit`, {
    answers: [{
      questionId: ids.qSub, selectedAnswer: 'AI assisted self answer', timeSpentSec: 60,
      selfScore: 8, maxScore: 10, gradingMode: 'ai_assisted_self',
    }],
  }, self);
  assert.equal(aiSubmit.completed, true);
  const aiRecord = await prisma.practiceRecord.findFirst({
    where: { userId: ids.self, questionId: ids.qSub, gradingMode: 'ai_assisted_self' },
    orderBy: { submittedAt: 'desc' },
  });
  assert.ok(aiRecord, 'ai_assisted_self PracticeRecord persists with gradingMode');
  assert.equal(aiRecord.selfScore, 8);
  assert.equal((await masteryRows(ids.self)).length, 0, 'AI-assisted self-assessment creates no mastery row');
  assert.equal(await prisma.userMasterySnapshot.count({ where: { userId: ids.self } }), 0, 'AI-assisted self-assessment creates no snapshot');
  assert.equal(await prisma.practiceRecord.count({ where: { userId: ids.self } }), 3, 'all three self/AI records remain persisted');
  record('self-ai-self', 'high/low/AI self records persisted (3); mastery rows=0 snapshots=0; review value retained');

  // -------------------------------------------------------------------------
  // 2. Objective path remains unchanged.
  // -------------------------------------------------------------------------
  const objCorrect = await postJson(selfBase, {
    questionId: ids.qObjCorrect, knowledgePointId: ids.point, selectedAnswer: 'A', timeSpentSec: 30,
  }, { ...objective, 'idempotency-key': `p004-obj-correct-${runId}` });
  assert.equal(objCorrect.gradingMode, 'objective');
  assert.equal(objCorrect.correct, true);
  const objWrong = await postJson(selfBase, {
    questionId: ids.qObjWrong, knowledgePointId: ids.point, selectedAnswer: 'B', timeSpentSec: 30,
  }, { ...objective, 'idempotency-key': `p004-obj-wrong-${runId}` });
  assert.equal(objWrong.gradingMode, 'objective');
  assert.equal(objWrong.correct, false);
  const objRow = await masteryRowFor(ids.objective);
  assert.ok(objRow, 'objective attempts create mastery row');
  assert.equal(objRow.attempts, 2);
  assert.equal(objRow.correctCount, 1);
  assert.equal(objRow.wrongCount, 1);
  assert.ok(objRow.mastery >= 0 && objRow.mastery <= 1);
  record('objective', `objective correct+wrong still update mastery (attempts=${objRow.attempts}, correct=${objRow.correctCount}, wrong=${objRow.wrongCount})`);

  // -------------------------------------------------------------------------
  // 3. Mixed paper: objective-only accuracy, mastery parity, OBSERVED/PROXY lanes.
  // -------------------------------------------------------------------------
  const mixedSubmission = await postJson(`/papers/${ids.mixedPaper}/submit`, {
    answers: [
      { questionId: ids.qObjCorrect, selectedAnswer: 'A', timeSpentSec: 30 },
      { questionId: ids.qObjWrong, selectedAnswer: 'B', timeSpentSec: 30 },
      { questionId: ids.qSub, selectedAnswer: 'mixed subjective answer', timeSpentSec: 60, selfScore: 7, maxScore: 10 },
    ],
  }, mixed);
  assert.equal(mixedSubmission.totalQuestions, 3);
  assert.equal(mixedSubmission.objectiveQuestionCount, 2);
  assert.equal(mixedSubmission.objectiveCorrectCount, 1);
  assert.equal(mixedSubmission.correctCount, 1);
  assert.equal(mixedSubmission.accuracyRate, 50, 'objective accuracy 1/2 = 50% (self excluded)');
  assert.equal(mixedSubmission.objectiveAccuracyRate, 50);
  assert.equal(mixedSubmission.objectiveAccuracyStatus, 'ready');
  assert.equal(mixedSubmission.syncedPracticeRecordCount, 3);
  assert.equal(mixedSubmission.subjectBreakdown[0].objectiveQuestionCount, 2);
  assert.equal(mixedSubmission.subjectBreakdown[0].objectiveCorrectCount, 1);
  assert.equal(mixedSubmission.subjectBreakdown[0].accuracyRate, 50);
  record('mixed-submit', 'mixed paper accuracy 1/2 objective = 50%; 3 records synced; objective/self split explicit');

  const mixedRow = await masteryRowFor(ids.mixed);
  assert.ok(mixedRow);
  const selectFields = {
    mastery: true, accuracy: true, recentAccuracy: true, attempts: true,
    correctCount: true, wrongCount: true, confidence: true, version: true,
  };
  const objCompare = await prisma.userKnowledgeMastery.findFirst({ where: { id: objRow.id }, select: selectFields });
  const mixedCompare = await prisma.userKnowledgeMastery.findFirst({ where: { id: mixedRow.id }, select: selectFields });
  assert.deepEqual(mixedCompare, objCompare, 'mixed paper mastery equals objective-only comparison (self record excluded)');
  const mixedRecords = await prisma.practiceRecord.findMany({ where: { userId: ids.mixed } });
  assert.equal(mixedRecords.length, 3);
  assert.equal(mixedRecords.filter((row) => row.gradingMode === 'objective').length, 2);
  assert.equal(mixedRecords.filter((row) => row.gradingMode === 'self_assessed').length, 1);
  assert.equal(mixedRecords.find((row) => row.gradingMode === 'self_assessed').selfScore, 7);

  const mixedHistory = await prisma.assessmentHistoryItem.findFirst({ where: { userId: ids.mixed, paperId: ids.mixedPaper } });
  assert.ok(mixedHistory, 'mixed paper creates legal objective history row');
  assert.equal(mixedHistory.score, 50);
  assert.equal(mixedHistory.accuracyRate, 50);
  const mixedAnchor = await prisma.scoreAssessment.findFirst({ where: { userId: ids.mixed, originId: `paper:${ids.mixedPaper}` } });
  assert.ok(mixedAnchor, 'mixed paper creates legal score anchor');
  assert.equal(mixedAnchor.semantic, 'accuracy_rate');
  assert.equal(mixedAnchor.source, 'MOCK');
  assert.equal(mixedAnchor.rawScore, 50);
  const mixedLoss = await prisma.scoreLossItem.findMany({ where: { userId: ids.mixed } });
  assert.equal(mixedLoss.length, 2, 'only objective wrong + subjective partial produce loss rows');
  const observedLoss = mixedLoss.find((row) => row.questionId === ids.qObjWrong);
  const proxyLoss = mixedLoss.find((row) => row.questionId === ids.qSub);
  assert.ok(observedLoss && observedLoss.lossKind === 'OBSERVED' && observedLoss.gradingMethod === 'exact_match' && observedLoss.lostScore === 2);
  assert.ok(proxyLoss && proxyLoss.lossKind === 'PROXY' && proxyLoss.gradingMethod === 'self_report' && proxyLoss.lostScore === 3);
  assert.equal(observedLoss.nodeId, ids.node);
  assert.equal(proxyLoss.nodeId, ids.node);
  record('mixed-data', 'mastery parity=objective-only; history/anchor MOCK accuracy_rate 50; loss OBSERVED 2 / PROXY 3 separate');

  // R1: a mixed paper session must produce an objective history row that
  // matches the exam report denominator/rate, while a single valid exam has
  // no comparable trend.
  const mixedSession = await postJson('/sessions/practice/start', {
    type: 'paper', resourceId: ids.mixedPaper, questionIds: [ids.qObjCorrect, ids.qObjWrong, ids.qSub],
  }, mixed);
  const mixedSessionSubmit = await postJson(`/sessions/practice/${mixedSession.id}/submit`, {
    answers: [
      { questionId: ids.qObjCorrect, selectedAnswer: 'A', timeSpentSec: 30 },
      { questionId: ids.qObjWrong, selectedAnswer: 'B', timeSpentSec: 30 },
      { questionId: ids.qSub, selectedAnswer: 'mixed session subjective', timeSpentSec: 60, selfScore: 7, maxScore: 10 },
    ],
  }, mixed);
  assert.equal(mixedSessionSubmit.completed, true);
  assert.equal(mixedSessionSubmit.accuracyRate, 50, 'mixed session objective accuracy 1/2 = 50%');
  assert.equal(mixedSessionSubmit.objectiveAccuracyRate, 50);
  const mixedReport = await getJson(`/exam/report/${mixedSession.id}`, mixed);
  assert.equal(mixedReport.summary.objectiveAccuracyRate, 50);
  assert.equal(mixedReport.summary.accuracyRate, 50);
  const mixedScoreHistory = await getJson('/exam/score-history', mixed);
  assert.equal(mixedScoreHistory.latestAccuracyRate, 50, 'single valid objective exam exposes real latest accuracy');
  assert.equal(mixedScoreHistory.trend, null, 'single valid objective exam has no comparable trend');
  assert.equal(mixedScoreHistory.trendLabel, '暂无可比较历史');
  assert.equal(mixedScoreHistory.objectiveAccuracyStatus, 'ready');
  assert.equal(mixedScoreHistory.history.length, 1, 'only the valid objective paper session enters numeric history');
  const mixedScoreRow = mixedScoreHistory.history.find((item) => item.sessionId === mixedSession.id);
  assert.ok(mixedScoreRow, 'objective paper session enters score history');
  assert.equal(mixedScoreRow.totalQuestions, 2, 'objective denominator excludes the subjective question');
  assert.equal(mixedScoreRow.correctCount, 1);
  assert.equal(mixedScoreRow.accuracyRate, mixedReport.summary.objectiveAccuracyRate, 'history objective rate matches the exam report');
  assert.equal(mixedScoreHistory.history.some((item) => item.sessionId === `p004-legacy-${runId}`), false);
  record('mixed-score-history', 'GET /exam/score-history: mixed objective rate 50% matches exam report; single exam trend null (暂无可比较历史)');

  // -------------------------------------------------------------------------
  // 4. Pure subjective paper: no fake 0%, no fake history/anchor/loss; access retained.
  // -------------------------------------------------------------------------
  const pureSubmission = await postJson(`/papers/${ids.purePaper}/submit`, {
    answers: [{ questionId: ids.qSub, selectedAnswer: 'pure subjective answer', timeSpentSec: 60, selfScore: 8, maxScore: 10 }],
  }, pure);
  assert.equal(pureSubmission.totalQuestions, 1);
  assert.equal(pureSubmission.objectiveQuestionCount, 0);
  assert.equal(pureSubmission.objectiveCorrectCount, 0);
  assert.equal(pureSubmission.accuracyRate, null, 'no objective denominator → null, not 0%');
  assert.equal(pureSubmission.objectiveAccuracyRate, null);
  assert.equal(pureSubmission.objectiveAccuracyStatus, 'insufficient_data');
  assert.match(pureSubmission.objectiveAccuracyReason ?? '', /no_objective_questions/);
  assert.equal(pureSubmission.score, null);
  assert.equal(pureSubmission.syncedPracticeRecordCount, 1);
  assert.equal((await masteryRows(ids.pure)).length, 0, 'pure subjective paper creates no mastery row');
  assert.equal(await prisma.practiceRecord.count({ where: { userId: ids.pure, questionId: ids.qSub, gradingMode: 'self_assessed' } }), 1);
  assert.equal(await prisma.assessmentHistoryItem.count({ where: { userId: ids.pure, paperId: ids.purePaper } }), 0, 'no fake AssessmentHistoryItem');
  assert.equal(await prisma.scoreAssessment.count({ where: { userId: ids.pure, originId: `paper:${ids.purePaper}` } }), 0, 'no fake ScoreAnchor assessment');
  assert.equal(await prisma.scoreLossItem.count({ where: { userId: ids.pure } }), 0, 'no ScoreLoss derivation without legal anchor');

  const pureHistory = await getJson('/assessment-history', pure);
  assert.equal(pureHistory.items.some((item) => item.paperId === ids.purePaper), false, 'pure subjective paper is absent from numeric history');
  record('pure-submit', 'pure subjective paper: accuracy null + insufficient_data; no mastery/history/anchor/loss; record retained');

  const pureSession = await postJson('/sessions/practice/start', {
    type: 'paper', resourceId: ids.purePaper, questionIds: [ids.qSub],
  }, pure);
  const pureSessionSubmit = await postJson(`/sessions/practice/${pureSession.id}/submit`, {
    answers: [{
      questionId: ids.qSub, selectedAnswer: 'pure session answer', timeSpentSec: 60, selfScore: 8, maxScore: 10,
    }],
  }, pure);
  assert.equal(pureSessionSubmit.completed, true);
  assert.equal(pureSessionSubmit.accuracyRate, null);
  assert.equal(pureSessionSubmit.objectiveAccuracyStatus, 'insufficient_data');
  const pureSessionAfter = await getJson(`/sessions/practice/${pureSession.id}`, pure);
  assert.equal(pureSessionAfter.completed, true, 'completed pure subjective session remains accessible');
  const pureSessionRecord = await prisma.practiceRecord.findFirst({
    where: { userId: ids.pure, sessionId: pureSession.id, questionId: ids.qSub },
  });
  assert.ok(pureSessionRecord && pureSessionRecord.gradingMode === 'self_assessed' && pureSessionRecord.selfScore === 8);
  assert.equal(await prisma.assessmentHistoryItem.count({ where: { userId: ids.pure, sessionId: pureSession.id } }), 0, 'no fake session history row');
  assert.equal(await prisma.scoreAssessment.count({ where: { userId: ids.pure, originId: `paper:${pureSession.id}` } }), 0, 'no fake session ScoreAnchor');
  const pureReport = await getJson(`/exam/report/${pureSession.id}`, pure);
  assert.equal(pureReport.summary.totalQuestions, 1);
  assert.equal(pureReport.summary.answeredCount, 1);
  assert.equal(pureReport.summary.objectiveQuestionCount, 0);
  assert.equal(pureReport.summary.objectiveCorrectCount, 0);
  assert.equal(pureReport.summary.accuracyRate, null);
  assert.equal(pureReport.summary.objectiveAccuracyRate, null);
  assert.equal(pureReport.summary.objectiveAccuracyStatus, 'insufficient_data');
  assert.match(pureReport.summary.objectiveAccuracyReason ?? '', /no_objective_questions/);
  assert.equal(pureReport.summary.subjectiveQuestionCount, 1);
  assert.equal(pureReport.summary.subjectiveEarnedScore, 8);
  assert.equal(pureReport.summary.subjectiveMaxScore, 10);
  assert.equal(pureReport.subjectBreakdown[0].objectiveQuestionCount, 0);
  assert.equal(pureReport.subjectBreakdown[0].accuracyRate, null);
  const pureDiagnosis = await getJson(`/exam/diagnosis/${pureSession.id}`, pure);
  assert.equal(pureDiagnosis.score150Estimate, null, 'no fabricated 150-scale estimate without objective denominator');
  assert.equal(pureDiagnosis.objectiveAccuracyRate, null);
  assert.equal(pureDiagnosis.objectiveAccuracyStatus, 'insufficient_data');
  assert.equal(pureDiagnosis.perSubject[0].accuracyRate, null);

  // R1-03: seed a legacy completed paper session with no question snapshot and
  // only a self-assessed record. It must never become a fabricated 0% row.
  const legacySessionId = `p004-legacy-${runId}`;
  await prisma.learningSession.create({
    data: {
      id: legacySessionId, userId: ids.pure, type: 'paper', questionIds: [ids.qSub],
      answers: { [ids.qSub]: { selectedAnswer: 'legacy self answer', timeSpentSec: 60, selfScore: 2, maxScore: 10 } },
      markedQuestions: [], totalActiveMs: 60000, completed: true,
      lastActiveAt: new Date(), submittedAt: new Date(),
    },
  });
  await prisma.practiceRecord.create({
    data: {
      userId: ids.pure, questionId: ids.qSub, knowledgePointId: ids.point, selectedAnswer: 'legacy self answer',
      correct: false, timeSpentSec: 60, expectedTimeSec: 60, mistakeReason: null,
      sessionId: legacySessionId, gradingMode: 'self_assessed', selfScore: 2, maxScore: 10,
      submittedAt: new Date(),
    },
  });
  const pureHistoryAfter = await getJson('/exam/score-history', pure);
  assert.equal(pureHistoryAfter.history.some((item) => item.sessionId === pureSession.id), false, 'pure subjective session never appears as 0% history row');
  assert.equal(pureHistoryAfter.history.some((item) => item.sessionId === legacySessionId), false, 'legacy no-snapshot self session never fabricates a 0% history row');
  assert.deepEqual(pureHistoryAfter.history, [], 'pure subjective history has no numeric rows');
  assert.equal(pureHistoryAfter.latestAccuracyRate, null);
  assert.equal(pureHistoryAfter.trend, null);
  assert.match(pureHistoryAfter.trendLabel, /insufficient_data/);
  assert.doesNotMatch(pureHistoryAfter.trendLabel, /持平/);
  assert.equal(pureHistoryAfter.objectiveAccuracyStatus, 'insufficient_data');
  assert.match(pureHistoryAfter.objectiveAccuracyReason, /insufficient_data/);
  assert.equal(mixedScoreHistory.history.some((item) => item.sessionId === pureSession.id || item.sessionId === legacySessionId), false, 'cross-user history isolation');
  const pureAnchorSummary = await getJson('/coach/score-anchor-summary', pure);
  assert.equal(pureAnchorSummary.anchors.assessment, null, 'pure subjective paper creates no score anchor summary row');
  record('pure-session', 'pure report/diagnosis/session access works; objective null + insufficient_data; no 0% history/anchor');

  // Reader isolation rejection path: another student cannot read mixed user's session/report.
  const cross = await request('GET', `/exam/report/${pureSession.id}`, undefined, { ...mixed });
  assert.ok([403, 404].includes(cross.status), `cross-user report read must reject (got ${cross.status})`);
}

(async () => {
  try {
    await seedBeforeBoot();
    activeApi = startApi();
    await waitForHealth(activeApi);
    await runJourney();
    console.log(`\nP0-04 EVIDENCE BOUNDARY INTEGRATION PASSED (${steps.length} groups)`);
    process.exitCode = 0;
  } catch (error) {
    console.error('\nP0-04 EVIDENCE BOUNDARY INTEGRATION FAILED:', error?.message ?? error);
    process.exitCode = 1;
  } finally {
    try {
      if (activeApi) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        activeApi.kill();
      }
      if (prisma) {
        if (!process.env.KEEP_FIXTURES) {
          await prisma.runtimeState.deleteMany({ where: { key: { in: [`paper-publication:v1:${ids.mixedPaper}`, `paper-publication:v1:${ids.purePaper}`] } } }).catch(() => {});
          await prisma.paper.deleteMany({ where: { id: { in: [ids.mixedPaper, ids.purePaper] } } }).catch(() => {});
          await prisma.question.deleteMany({ where: { id: { startsWith: 'p004-q-' } } }).catch(() => {});
          await prisma.questionFamily.deleteMany({ where: { id: { startsWith: 'p004-fam-' } } }).catch(() => {});
          await prisma.knowledgePoint.deleteMany({ where: { id: ids.point } }).catch(() => {});
          await prisma.knowledgeNode.deleteMany({ where: { id: ids.node } }).catch(() => {});
          await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.self, ids.objective, ids.mixed, ids.pure] } } }).catch(() => {});
        }
        await prisma.$disconnect().catch(() => {});
      }
    } catch { /* best-effort cleanup */ }
  }
})();

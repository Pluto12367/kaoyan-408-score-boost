/**
 * P0-02 Batch C — paper ownership, trusted publication, isolation and revocation.
 * Unit/service-level TDD specification with a real StudyService prototype and a
 * Prisma-shaped transactional store (paper + RuntimeState). Real PostgreSQL +
 * HTTP evidence is recorded by the integration suites.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register/transpile-only');

const { StudyService } = require('../apps/api/src/study/study.service.ts');
const { StudyController } = require('../apps/api/src/study/study.controller.ts');
const { PaperRepository, parsePaperPublicationRecord, PAPER_PUBLICATION_KEY_PREFIX } = require('../apps/api/src/study/paper.repository.ts');

const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;
const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

function restoreEnv() {
  if (ORIGINAL_DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = ORIGINAL_DATABASE_URL;
  if (ORIGINAL_NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = ORIGINAL_NODE_ENV;
}

function cloneValue(value) {
  return value === undefined ? undefined : structuredClone(value);
}

/** Serialized Prisma-shaped store: Paper table + RuntimeState JSON rows. */
function createFakePrisma() {
  const state = { papers: new Map(), runtime: new Map(), failNextRuntimeCreate: false };
  let txQueue = Promise.resolve();

  function paperRow(data) {
    return {
      ...cloneValue(data),
      knowledgePointIds: cloneValue(data.knowledgePointIds ?? []),
      questions: cloneValue(data.questions ?? []),
      createdAt: data.createdAt instanceof Date ? new Date(data.createdAt) : new Date(data.createdAt),
    };
  }

  function makeApi(paperStore, runtimeStore) {
    return {
      paper: {
        async create({ data }) {
          if (paperStore.has(data.id)) {
            const error = new Error('Unique constraint failed on paper.id');
            error.code = 'P2002';
            throw error;
          }
          const row = paperRow(data);
          paperStore.set(row.id, row);
          return cloneValue(row);
        },
        async upsert({ where, create, update }) {
          if (paperStore.has(where.id)) {
            const row = { ...paperStore.get(where.id), ...cloneValue(update) };
            paperStore.set(where.id, row);
            return cloneValue(row);
          }
          const row = paperRow({ ...create, id: where.id });
          paperStore.set(row.id, row);
          return cloneValue(row);
        },
        async findUnique({ where }) {
          const row = paperStore.get(where.id);
          return row ? cloneValue(row) : null;
        },
        async findMany(args = {}) {
          let rows = [...paperStore.values()].map(cloneValue);
          const where = args.where ?? {};
          if (where.id?.startsWith) rows = rows.filter((row) => row.id.startsWith(where.id.startsWith));
          if (where.id?.in) rows = rows.filter((row) => where.id.in.includes(row.id));
          if (args.orderBy?.createdAt) {
            rows.sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt));
          }
          return rows;
        },
      },
      runtimeState: {
        async findUnique({ where }) {
          return runtimeStore.has(where.key)
            ? { key: where.key, value: cloneValue(runtimeStore.get(where.key)) }
            : null;
        },
        async findMany({ where } = {}) {
          const keys = where?.key?.in;
          return [...runtimeStore.entries()]
            .filter(([key]) => !keys || keys.includes(key))
            .map(([key, value]) => ({ key, value: cloneValue(value) }));
        },
        async create({ data }) {
          if (state.failNextRuntimeCreate) {
            state.failNextRuntimeCreate = false;
            throw new Error('injected runtime draft persistence failure');
          }
          if (runtimeStore.has(data.key)) {
            const error = new Error('Unique constraint failed on RuntimeState.key');
            error.code = 'P2002';
            throw error;
          }
          runtimeStore.set(data.key, cloneValue(data.value));
          return { key: data.key, value: cloneValue(data.value) };
        },
        async upsert({ where, create, update }) {
          const value = runtimeStore.has(where.key) ? update.value : create.value;
          runtimeStore.set(where.key, cloneValue(value));
          return { key: where.key, value: cloneValue(value) };
        },
        async update({ where, data }) {
          if (!runtimeStore.has(where.key)) throw new Error('RuntimeState row not found');
          runtimeStore.set(where.key, cloneValue(data.value));
          return { key: where.key, value: cloneValue(data.value) };
        },
      },
      async $queryRaw() {
        return [{ locked: true }];
      },
    };
  }

  const root = makeApi(state.papers, state.runtime);
  root.$transaction = async (callback) => {
    let release;
    const previous = txQueue;
    txQueue = new Promise((resolve) => { release = resolve; });
    await previous;
    const paperTx = new Map([...state.papers].map(([key, value]) => [key, cloneValue(value)]));
    const runtimeTx = new Map([...state.runtime].map(([key, value]) => [key, cloneValue(value)]));
    const setFailure = (value) => { state.failNextRuntimeCreate = value; };
    const tx = makeApi(paperTx, runtimeTx);
    const failBefore = state.failNextRuntimeCreate;
    try {
      const result = await callback(tx);
      state.papers.clear();
      for (const [key, value] of paperTx) state.papers.set(key, value);
      state.runtime.clear();
      for (const [key, value] of runtimeTx) state.runtime.set(key, value);
      return result;
    } catch (error) {
      state.failNextRuntimeCreate = failBefore;
      throw error;
    } finally {
      setFailure(false);
      release();
    }
  };
  return { prisma: root, state };
}

function createQuestionHarness() {
  const map = new Map();
  const approved = new Set();
  const makeQuestion = (id, overrides = {}) => ({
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
    expectedTimeSec: 60,
    ...overrides,
  });
  const service = {
    async listQuestions() { return [...map.values()].map((q) => ({ ...q })); },
    async listReleasedQuestions() { return [...map.values()].filter((q) => approved.has(q.id)).map((q) => ({ ...q })); },
    async filterReleasedQuestions(list) { return list.filter((q) => approved.has(q.id)); },
    async findCurrentReleasedQuestionsByIds(ids) {
      return ids.map((id) => (approved.has(id) ? map.get(id) ?? null : null));
    },
    async findReleasedQuestionsByIds(ids) {
      return ids.map((id) => (approved.has(id) ? map.get(id) ?? null : null));
    },
    async findQuestionById(id) { return approved.has(id) ? map.get(id) ?? null : null; },
  };
  return {
    service,
    map,
    approved,
    add(id, overrides = {}) {
      const question = makeQuestion(id, overrides);
      map.set(id, question);
      approved.add(id);
      return question;
    },
    approve(id) { approved.add(id); },
    revoke(id) { approved.delete(id); },
  };
}

function createStudyHarness({ fake = createFakePrisma(), questions = createQuestionHarness() } = {}) {
  process.env.DATABASE_URL = 'postgresql://unit-paper-c-publication-store';
  delete process.env.NODE_ENV;
  const repo = new PaperRepository(fake.prisma);
  const ctx = Object.create(StudyService.prototype);
  ctx.questionsService = questions.service;
  ctx.paperRepository = repo;
  ctx.papers = [];
  ctx.knowledgePoints = [
    { id: 'co-cache', subject: '计算机组成原理', title: 'Cache', chapter: '存储' },
    { id: 'ds-tree', subject: '数据结构', title: '树', chapter: '树' },
  ];
  ctx.knowledgePointIndex = new Map();
  ctx.student = { id: 'legacy-student' };
  ctx.practiceSessions = new Map();
  ctx.submittingSessionIds = new Set();
  ctx.records = [];
  ctx.assessmentHistoryItems = [];
  ctx.assessmentHistoryRepository = {
    saved: [],
    async save(item) { this.saved.push(cloneValue(item)); },
  };
  ctx.learningSessionRepository = {
    saved: [],
    savedProgress: 0,
    commitCalls: 0,
    async save(session) { this.saved.push(cloneValue(session)); },
    async saveProgress(session) { this.savedProgress += 1; return true; },
    async loadOne() { return null; },
    async commitSubmission() { this.commitCalls += 1; return true; },
  };
  ctx.scoreAnchor = undefined;
  ctx.createPracticeRecord = async function createPracticeRecordStub(input) {
    this.createdRecords = this.createdRecords ?? [];
    this.createdRecords.push(cloneValue(input));
    const question = questions.map.get(input.questionId);
    return {
      id: `unit-record-${this.createdRecords.length}`,
      userId: input.userId,
      questionId: input.questionId,
      knowledgePointId: question?.knowledgePointIds?.[0] ?? 'co-cache',
      correct: true,
      mistakeReason: null,
      timeSpentSec: input.timeSpentSec ?? 0,
      expectedTimeSec: question?.expectedTimeSec ?? 60,
      selfScore: input.selfScore,
      maxScore: input.maxScore,
      submittedAt: new Date().toISOString(),
    };
  };
  return { ctx, repo, fake, questions };
}

const TEACHER_A = { id: 'teacher-a', role: 'teacher' };
const TEACHER_B = { id: 'teacher-b', role: 'teacher' };
const ADMIN = { id: 'admin-1', role: 'admin' };
const STUDENT_A = { id: 'student-a', role: 'student' };
const STUDENT_B = { id: 'student-b', role: 'student' };

function expectStatus(promise, status) {
  return assert.rejects(async () => await promise, (error) => {
    assert.equal(error.getStatus?.(), status, `expected HTTP ${status}, got ${error.getStatus?.()}: ${error.message}`);
    return true;
  });
}

async function createPaper(ctx, actor, questionIds, overrides = {}) {
  return ctx.generatePaper({
    title: overrides.title ?? `unit paper ${Math.random()}`,
    paperType: '专项卷',
    knowledgePointIds: ['co-cache'],
    questionCount: questionIds.length,
    createdBy: 'forged-body-owner',
    ...overrides,
  }, actor);
}

async function publishPaper(ctx, paperId, actor, body = { scope: 'all_students' }) {
  return ctx.publishPaper(paperId, actor, body);
}

async function addOwnedDraft(harness, actor, questionIds) {
  for (const id of questionIds) harness.questions.add(id);
  const paper = await createPaper(harness.ctx, actor, questionIds);
  return paper;
}

async function publishOwnedPaper(harness, actor, questionIds) {
  const paper = await addOwnedDraft(harness, actor, questionIds);
  const published = await publishPaper(harness.ctx, paper.id, actor);
  return { paper, published };
}

function runtimeRecord(fake, paperId) {
  return fake.state.runtime.get(`${PAPER_PUBLICATION_KEY_PREFIX}${paperId}`);
}

// ---------------------------------------------------------------------------
// Identity & creation: C-01 .. C-06
// ---------------------------------------------------------------------------

test('C-01/C-02: authenticated actor owns created paper; forged createdBy cannot change owner', async () => {
  try {
    const h = createStudyHarness();
    h.questions.add('q-c01');
    const paper = await createPaper(h.ctx, STUDENT_A, ['q-c01'], { createdBy: 'student-b' });
    assert.equal(paper.createdBy, STUDENT_A.id);
    assert.equal(paper.createdBy === 'student-b', false);
    const stored = await h.fake.prisma.paper.findUnique({ where: { id: paper.id } });
    assert.equal(stored.createdBy, STUDENT_A.id);
  } finally {
    restoreEnv();
  }
});

test('C-02 controller: generatePaper injects the authenticated user and never trusts body createdBy', async () => {
  const calls = [];
  const controller = Object.create(StudyController.prototype);
  controller.studyService = {
    async generatePaper(input, actor) { calls.push({ input, actor }); return { id: 'p', createdBy: actor.id }; },
  };
  const user = { id: 'teacher-real', role: 'teacher', name: 'Teacher' };
  await controller.generatePaper(user, { title: 'x', createdBy: 'teacher-forged' });
  assert.equal(calls[0].actor.id, 'teacher-real');
  assert.equal(calls[0].actor.role, 'teacher');
  assert.equal(calls[0].input.createdBy, undefined);
});

test('C-04: duplicate paper ID safely fails and never overwrites the existing paper or draft', async () => {
  try {
    process.env.DATABASE_URL = 'postgresql://unit-paper-c-publication-store';
    const fake = createFakePrisma();
    const repo = new PaperRepository(fake.prisma);
    const base = {
      id: 'paper-fixed-collision', title: 'original', paperType: '模拟卷', questionCount: 1,
      knowledgePointIds: ['co-cache'], questions: [{ id: 'q', stem: 's' }], estimatedMinutes: 10,
      createdBy: TEACHER_A.id, createdAt: '2026-12-16T00:00:00.000Z',
    };
    await repo.save(base, { id: TEACHER_A.id, role: 'teacher' });
    await assert.rejects(repo.save({ ...base, title: 'overwrite attempt' }, { id: TEACHER_B.id, role: 'teacher' }));
    const rows = await fake.prisma.paper.findMany({ where: { id: { in: [base.id] } } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'original');
    assert.equal(rows[0].createdBy, TEACHER_A.id);
    assert.equal(fake.state.runtime.size, 1);
    assert.equal(fake.state.runtime.get(`${PAPER_PUBLICATION_KEY_PREFIX}${base.id}`).creatorId, TEACHER_A.id);
  } finally {
    restoreEnv();
  }
});

test('C-05: teacher paper + trusted draft record are atomic; draft failure rolls back the paper', async () => {
  try {
    process.env.DATABASE_URL = 'postgresql://unit-paper-c-publication-store';
    const fake = createFakePrisma();
    const repo = new PaperRepository(fake.prisma);
    const paper = {
      id: 'paper-atomic-draft', title: 'draft', paperType: '模拟卷', questionCount: 1,
      knowledgePointIds: ['co-cache'], questions: [{ id: 'q' }], estimatedMinutes: 10,
      createdBy: TEACHER_A.id, createdAt: '2026-12-16T00:00:00.000Z',
    };
    fake.state.failNextRuntimeCreate = true;
    await assert.rejects(repo.save(paper, { id: TEACHER_A.id, role: 'teacher' }), /injected runtime draft persistence failure/);
    assert.equal((await fake.prisma.paper.findUnique({ where: { id: paper.id } })), null);
    assert.equal(fake.state.runtime.size, 0);

    await repo.save(paper, { id: TEACHER_A.id, role: 'teacher' });
    const record = runtimeRecord(fake, paper.id);
    assert.equal(record.version, 1);
    assert.equal(record.paperId, paper.id);
    assert.equal(record.creatorId, TEACHER_A.id);
    assert.equal(record.creatorRole, 'teacher');
    assert.equal(record.status, 'draft');
    assert.equal(record.publisherId, null);
    assert.equal(record.publishedAt, null);
    assert.equal(record.scope, null);
    assert.equal(record.revokedBy, null);
    assert.equal(record.revokedAt, null);
    assert.equal(record.revision, 1);
    assert.ok(Number.isFinite(Date.parse(record.createdAt)));
  } finally {
    restoreEnv();
  }
});

test('C-06: historical createdBy without a trusted draft cannot acquire publication eligibility', async () => {
  try {
    const h = createStudyHarness();
    h.questions.add('q-c06');
    await h.fake.prisma.paper.create({
      data: {
        id: 'legacy-paper', title: 'historical', paperType: '模拟卷', questionCount: 1,
        knowledgePointIds: ['co-cache'], questions: [h.questions.map.get('q-c06')],
        estimatedMinutes: 10, createdBy: TEACHER_A.id, createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    await expectStatus(publishPaper(h.ctx, 'legacy-paper', TEACHER_A), 404);
    assert.equal(h.fake.state.runtime.size, 0);
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Publishing permissions: C-07 .. C-14
// ---------------------------------------------------------------------------

test('C-07/C-11: students cannot publish; a student-created private paper gets no draft and cannot be shared', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, STUDENT_A, ['q-c11']);
    assert.equal(runtimeRecord(h.fake, paper.id), undefined);
    await expectStatus(publishPaper(h.ctx, paper.id, STUDENT_A), 403);
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A), 404);
    await expectStatus(publishPaper(h.ctx, paper.id, ADMIN), 404);
    assert.equal(runtimeRecord(h.fake, paper.id), undefined);
  } finally {
    restoreEnv();
  }
});

test('C-08: owner teacher publishes own trusted draft with explicit all_students scope and server evidence', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-c08-a', 'q-c08-b']);
    assert.equal(runtimeRecord(h.fake, paper.id).status, 'draft');
    const published = await publishPaper(h.ctx, paper.id, TEACHER_A);
    assert.equal(published.status, 'published');
    assert.equal(published.publisherId, TEACHER_A.id);
    assert.equal(published.creatorId, TEACHER_A.id);
    assert.equal(published.scope, 'all_students');
    assert.equal(published.revision, 2);
    assert.ok(Number.isFinite(Date.parse(published.publishedAt)));
    assert.equal(published.revokedAt, null);
    assert.deepEqual(runtimeRecord(h.fake, paper.id), published);
  } finally {
    restoreEnv();
  }
});

test('C-09/C-10: another teacher and an admin cannot publish someone else\'s paper; state stays draft', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-c09']);
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_B), 404);
    await expectStatus(publishPaper(h.ctx, paper.id, ADMIN), 404);
    const record = runtimeRecord(h.fake, paper.id);
    assert.equal(record.status, 'draft');
    assert.equal(record.revision, 1);
  } finally {
    restoreEnv();
  }
});

test('C-11b: admin-created own trusted paper can be published, admin never publishes another teacher paper', async () => {
  try {
    const h = createStudyHarness();
    const ownAdminPaper = await addOwnedDraft(h, ADMIN, ['q-adm-own']);
    const pub = await publishPaper(h.ctx, ownAdminPaper.id, ADMIN);
    assert.equal(pub.publisherId, ADMIN.id);
    assert.equal(pub.creatorRole, 'admin');
    const teacherPaper = await addOwnedDraft(h, TEACHER_A, ['q-adm-other']);
    await expectStatus(publishPaper(h.ctx, teacherPaper.id, ADMIN), 404);
    assert.equal(runtimeRecord(h.fake, teacherPaper.id).status, 'draft');
  } finally {
    restoreEnv();
  }
});

test('C-12: omitted or invalid scope is rejected and never transitions draft', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-c12']);
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A, {}), 400);
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A, { scope: 'all' }), 400);
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A, { scope: 'students' }), 400);
    assert.equal(runtimeRecord(h.fake, paper.id).status, 'draft');
    assert.equal(runtimeRecord(h.fake, paper.id).revision, 1);
  } finally {
    restoreEnv();
  }
});

test('C-13: publishing fails when any paper question lacks current release approval', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-c13-a', 'q-c13-b']);
    h.questions.revoke('q-c13-b');
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A), 400);
    assert.equal(runtimeRecord(h.fake, paper.id).status, 'draft');
    assert.equal(runtimeRecord(h.fake, paper.id).revision, 1);
  } finally {
    restoreEnv();
  }
});

test('C-14: corrupted or mismatched trusted publication records never authorize publish/access', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-c14']);
    const key = `${PAPER_PUBLICATION_KEY_PREFIX}${paper.id}`;
    const valid = runtimeRecord(h.fake, paper.id);
    const corruptions = [
      { ...valid, paperId: 'other-paper' },
      { ...valid, creatorId: TEACHER_B.id },
      { ...valid, creatorRole: 'student' },
      { ...valid, status: 'published', publisherId: TEACHER_A.id, publishedAt: new Date().toISOString(), scope: 'all_students', revision: 2 },
      { ...valid, status: 'bogus' },
      { ...valid, revision: 0 },
    ];
    for (const corrupt of corruptions) {
      let toStore = corrupt;
      if (corrupt.status === 'published' && corrupt.paperId === paper.id && corrupt.creatorId === TEACHER_A.id && corrupt.creatorRole === 'teacher') {
        // A structurally published record with the wrong publisher is corrupt.
        toStore = { ...corrupt, publisherId: TEACHER_B.id };
      }
      h.fake.state.runtime.set(key, toStore);
      const snapshot = structuredClone(h.fake.state.runtime.get(key));
      await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A), 404);
      assert.deepEqual(h.fake.state.runtime.get(key), snapshot);
    }
    // Pure parser rejects mismatched status fields too.
    const corruptPublished = { ...valid, status: 'published', publisherId: TEACHER_A.id, publishedAt: new Date().toISOString(), scope: 'all_students', revision: 2 };
    assert.equal(parsePaperPublicationRecord({ ...corruptPublished, publisherId: TEACHER_B.id }), null);
    assert.equal(parsePaperPublicationRecord({ ...corruptPublished, scope: 'some_students' }), null);
    assert.equal(parsePaperPublicationRecord({ ...corruptPublished, revokedAt: new Date().toISOString() }), null);
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Data isolation: C-15 .. C-21
// ---------------------------------------------------------------------------

test('C-15/C-16/C-19: student lists only own or published papers; private and teacher drafts are hidden', async () => {
  try {
    const h = createStudyHarness();
    const studentBPaper = await addOwnedDraft(h, STUDENT_B, ['q-private-b']);
    const teacherDraft = await addOwnedDraft(h, TEACHER_A, ['q-teacher-draft']);
    const ownPaper = await addOwnedDraft(h, STUDENT_A, ['q-own-a']);
    const listA = await h.ctx.listPapers(STUDENT_A);
    const idsA = listA.map((paper) => paper.id);
    assert.equal(idsA.includes(ownPaper.id), true);
    assert.equal(idsA.includes(studentBPaper.id), false);
    assert.equal(idsA.includes(teacherDraft.id), false);
    assert.ok(listA.every((paper) => paper.questions.every((q) => q.answer === '' && q.analysis === '')));
    const listB = await h.ctx.listPapers(STUDENT_B);
    assert.equal(listB.some((paper) => paper.id === studentBPaper.id), true);
    assert.equal(listB.some((paper) => paper.id === ownPaper.id), false);
  } finally {
    restoreEnv();
  }
});

test('C-17/C-18/C-21: another student cannot start or submit a private paper; forged resourceId fails closed', async () => {
  try {
    const h = createStudyHarness();
    const paperB = await addOwnedDraft(h, STUDENT_B, ['q-iso-b']);
    await expectStatus(h.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: paperB.id, questionIds: ['q-iso-b'],
    }, { id: STUDENT_A.id, role: 'student' }), 404);
    assert.equal(h.ctx.practiceSessions.size, 0);

    await expectStatus(h.ctx.submitPaper(paperB.id, {
      userId: STUDENT_A.id, actor: STUDENT_A,
      answers: [{ questionId: 'q-iso-b', selectedAnswer: 'A', timeSpentSec: 10 }],
    }), 404);
    assert.equal(h.ctx.createdRecords?.length ?? 0, 0);
    assert.equal(h.ctx.assessmentHistoryRepository.saved.length, 0);

    await expectStatus(h.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: 'paper-forged-nonexistent', questionIds: ['q-iso-b'],
    }, { id: STUDENT_A.id, role: 'student' }), 404);
    assert.equal(h.ctx.practiceSessions.size, 0);
  } finally {
    restoreEnv();
  }
});

test('C-20: explicitly published paper is visible and usable by other students, with redacted student questions', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-pub-a', 'q-pub-b']);
    const listB = await h.ctx.listPapers(STUDENT_B);
    const found = listB.find((item) => item.id === paper.id);
    assert.ok(found);
    assert.ok(found.questions.every((q) => q.answer === '' && q.analysis === ''));
    const session = await h.ctx.startPracticeSession(STUDENT_B.id, {
      type: 'paper', resourceId: paper.id, questionIds: ['q-pub-a', 'q-pub-b'],
    }, { id: STUDENT_B.id, role: 'student' });
    assert.deepEqual(session.questionIds, ['q-pub-a', 'q-pub-b']);
    assert.equal(h.ctx.practiceSessions.size, 1);
    await expectStatus(h.ctx.startPracticeSession(STUDENT_B.id, {
      type: 'paper', resourceId: paper.id, questionIds: ['q-not-in-paper'],
    }, { id: STUDENT_B.id, role: 'student' }), 400);
    assert.equal(h.ctx.practiceSessions.size, 1);
  } finally {
    restoreEnv();
  }
});

test('C-21b: legacy independent session without a Paper binding remains supported when questions are released', async () => {
  try {
    const h = createStudyHarness();
    h.questions.add('q-legacy-independent');
    const session = await h.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: 'integration-legacy-independent', questionIds: ['q-legacy-independent'],
    }, { id: STUDENT_A.id, role: 'student' });
    assert.deepEqual(session.questionIds, ['q-legacy-independent']);
    assert.equal(h.ctx.practiceSessions.size, 1);
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Revocation & history: C-22 .. C-29
// ---------------------------------------------------------------------------

test('C-22/C-23/C-24: creator or admin revokes; unrelated teacher denied; revocation evidence is immutable', async () => {
  try {
    const h = createStudyHarness();
    const first = await publishOwnedPaper(h, TEACHER_A, ['q-rev-a']);
    const before = structuredClone(first.published);
    await expectStatus(h.ctx.unpublishPaper(first.paper.id, TEACHER_B), 404);
    assert.equal(runtimeRecord(h.fake, first.paper.id).status, 'published');
    const revoked = await h.ctx.unpublishPaper(first.paper.id, TEACHER_A);
    assert.equal(revoked.status, 'revoked');
    assert.equal(revoked.revokedBy, TEACHER_A.id);
    assert.equal(revoked.publisherId, before.publisherId);
    assert.equal(revoked.publishedAt, before.publishedAt);
    assert.equal(revoked.scope, 'all_students');
    assert.equal(revoked.revision, 3);
    assert.ok(Number.isFinite(Date.parse(revoked.revokedAt)));

    const second = await publishOwnedPaper(h, TEACHER_A, ['q-rev-b']);
    const emergency = await h.ctx.unpublishPaper(second.paper.id, ADMIN);
    assert.equal(emergency.status, 'revoked');
    assert.equal(emergency.revokedBy, ADMIN.id);
    assert.equal(emergency.publisherId, TEACHER_A.id);
    assert.equal(emergency.publishedAt, second.published.publishedAt);
    assert.equal(emergency.revision, 3);
  } finally {
    restoreEnv();
  }
});

test('C-25/C-26: after revocation an active bound session cannot be read, saved or submitted and writes nothing', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-session-rev']);
    const started = await h.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: paper.id, questionIds: ['q-session-rev'],
    }, { id: STUDENT_A.id, role: 'student' });
    await h.ctx.unpublishPaper(paper.id, TEACHER_A);
    await expectStatus(h.ctx.getPracticeSession(started.id, STUDENT_A.id, { id: STUDENT_A.id, role: 'student' }), 404);
    await expectStatus(h.ctx.savePracticeProgress(started.id, STUDENT_A.id, {
      revision: 1, answers: { 'q-session-rev': { selectedAnswer: 'A', timeSpentSec: 10 } },
    }, { id: STUDENT_A.id, role: 'student' }), 404);
    assert.equal(h.ctx.learningSessionRepository.savedProgress, 0);
    assert.equal(h.ctx.practiceSessions.get(started.id).revision, 0);
    await expectStatus(h.ctx.submitPracticeSession(started.id, STUDENT_A.id, {
      answers: [{ questionId: 'q-session-rev', selectedAnswer: 'A', timeSpentSec: 10 }],
    }, { id: STUDENT_A.id, role: 'student' }), 404);
    assert.equal(h.ctx.learningSessionRepository.commitCalls, 0);
    assert.equal(h.ctx.createdRecords?.length ?? 0, 0);
    assert.equal(h.ctx.assessmentHistoryRepository.saved.length, 0);
    assert.equal(h.ctx.practiceSessions.get(started.id).completed, false);
  } finally {
    restoreEnv();
  }
});

test('C-27: revoked paper is terminal and cannot be republished by its owner or admin', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-terminal']);
    const revoked = await h.ctx.unpublishPaper(paper.id, ADMIN);
    await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A), 409);
    // Admin still cannot publish another user's paper; owner gets the terminal conflict.
    await expectStatus(publishPaper(h.ctx, paper.id, ADMIN), 404);
    assert.deepEqual(runtimeRecord(h.fake, paper.id), revoked);
  } finally {
    restoreEnv();
  }
});

test('C-28: completed own paper session remains readable after revocation while non-owner access is denied', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-history']);
    const started = await h.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: paper.id, questionIds: ['q-history'],
    }, { id: STUDENT_A.id, role: 'student' });
    const stored = h.ctx.practiceSessions.get(started.id);
    stored.completed = true;
    stored.answers = { 'q-history': { selectedAnswer: 'A', timeSpentSec: 20 } };
    await h.ctx.unpublishPaper(paper.id, TEACHER_A);
    const ownView = await h.ctx.getPracticeSession(started.id, STUDENT_A.id, { id: STUDENT_A.id, role: 'student' });
    assert.equal(ownView.completed, true);
    assert.deepEqual(ownView.questionIds, ['q-history']);
    assert.equal(ownView.questions[0].answer, '');
    await expectStatus(h.ctx.getPracticeSession(started.id, STUDENT_B.id, { id: STUDENT_B.id, role: 'student' }), 404);
  } finally {
    restoreEnv();
  }
});

test('C-29: repeated publish/unpublish is idempotent and never rewrites first-operation evidence', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-idem']);
    const firstPublish = await publishPaper(h.ctx, paper.id, TEACHER_A);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const repeatPublish = await publishPaper(h.ctx, paper.id, TEACHER_A);
    assert.equal(repeatPublish.publishedAt, firstPublish.publishedAt);
    assert.equal(repeatPublish.revision, firstPublish.revision);
    assert.equal(repeatPublish.publisherId, firstPublish.publisherId);
    const firstRevoke = await h.ctx.unpublishPaper(paper.id, TEACHER_A);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const repeatRevoke = await h.ctx.unpublishPaper(paper.id, TEACHER_A);
    assert.equal(repeatRevoke.revokedAt, firstRevoke.revokedAt);
    assert.equal(repeatRevoke.revokedBy, firstRevoke.revokedBy);
    assert.equal(repeatRevoke.revision, firstRevoke.revision);
    assert.equal(repeatRevoke.publishedAt, firstPublish.publishedAt);
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Submission integrity & zero-write rejection: C-30 .. C-35
// ---------------------------------------------------------------------------

async function submitPublishedPaper(h, actor, paper, answers) {
  return h.ctx.submitPaper(paper.id, { userId: actor.id, actor, answers });
}

test('C-30/C-31/C-32/C-33/C-35: empty, duplicate, foreign, unapproved answers reject the whole batch with zero writes', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-valid-a', 'q-valid-b']);
    h.questions.add('q-other-paper');
    const cases = [
      { expected: 400, answers: [] },
      { expected: 400, answers: [
        { questionId: 'q-valid-a', selectedAnswer: 'A', timeSpentSec: 10 },
        { questionId: 'q-valid-a', selectedAnswer: 'B', timeSpentSec: 10 },
      ] },
      { expected: 400, answers: [
        { questionId: 'q-valid-a', selectedAnswer: 'A', timeSpentSec: 10 },
        { questionId: 'q-other-paper', selectedAnswer: 'A', timeSpentSec: 10 },
      ] },
      { expected: 400, answers: [
        { questionId: 'q-valid-a', selectedAnswer: 'A', timeSpentSec: 10 },
      ] },
    ];
    // First three cases still have both q-valid questions approved; last case
    // revokes q-valid-b AFTER? We keep q-valid-a only in the last answer set, so
    // revoke q-valid-a to prove an unapproved submitted question rejects.
    for (const testCase of cases) {
      h.ctx.createdRecords = [];
      h.ctx.assessmentHistoryRepository.saved.length = 0;
      if (testCase === cases[3]) h.questions.revoke('q-valid-a');
      await expectStatus(submitPublishedPaper(h, STUDENT_A, paper, testCase.answers), testCase.expected);
      assert.equal(h.ctx.createdRecords.length, 0, 'no PracticeRecord write on rejected batch');
      assert.equal(h.ctx.assessmentHistoryRepository.saved.length, 0, 'no assessment history write on rejected batch');
    }
  } finally {
    restoreEnv();
  }
});

test('C-34: valid partial submission keeps original grading semantics and writes exactly the valid answers', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-partial-a', 'q-partial-b']);
    const result = await submitPublishedPaper(h, STUDENT_A, paper, [
      { questionId: 'q-partial-a', selectedAnswer: 'A', timeSpentSec: 12 },
    ]);
    assert.equal(result.paperId, paper.id);
    assert.equal(result.syncedPracticeRecordCount, 1);
    assert.equal(result.accuracyRate, 100);
    assert.equal(result.totalQuestions, 1);
    assert.equal(h.ctx.createdRecords.length, 1);
    assert.equal(h.ctx.assessmentHistoryRepository.saved.length, 1);
  } finally {
    restoreEnv();
  }
});

test('C-35b: a mixed valid+invalid batch has zero PracticeRecord/history writes', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-mixed-valid']);
    h.questions.add('q-mixed-foreign');
    await expectStatus(submitPublishedPaper(h, STUDENT_A, paper, [
      { questionId: 'q-mixed-valid', selectedAnswer: 'A', timeSpentSec: 10 },
      { questionId: 'q-mixed-foreign', selectedAnswer: 'A', timeSpentSec: 10 },
    ]), 400);
    assert.equal((h.ctx.createdRecords ?? []).length, 0);
    assert.equal(h.ctx.assessmentHistoryRepository.saved.length, 0);
    assert.equal(h.ctx.records.length, 0);
  } finally {
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Concurrency & persistence: C-36 .. C-40
// ---------------------------------------------------------------------------

test('C-36: concurrent publish requests keep one valid published record (no duplicate/corrupt state)', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-concurrent-publish']);
    const results = await Promise.all([
      publishPaper(h.ctx, paper.id, TEACHER_A),
      publishPaper(h.ctx, paper.id, TEACHER_A),
      publishPaper(h.ctx, paper.id, TEACHER_A),
    ]);
    assert.ok(results.every((record) => record.status === 'published'));
    assert.equal(new Set(results.map((record) => record.publishedAt)).size, 1);
    assert.equal(new Set(results.map((record) => record.revision)).size, 1);
    const stored = runtimeRecord(h.fake, paper.id);
    assert.equal(stored.status, 'published');
    assert.equal(stored.revision, 2);
    assert.equal(parsePaperPublicationRecord(stored)?.paperId, paper.id);
  } finally {
    restoreEnv();
  }
});

test('C-37: publish/revoke state transitions remain linearized under concurrency', async () => {
  try {
    const h = createStudyHarness();
    const paper = await addOwnedDraft(h, TEACHER_A, ['q-concurrent-state']);
    const [publishOutcome, revokeOutcome] = await Promise.allSettled([
      publishPaper(h.ctx, paper.id, TEACHER_A),
      h.ctx.unpublishPaper(paper.id, TEACHER_A),
    ]);
    assert.equal(publishOutcome.status, 'fulfilled');
    // Revoke either ran after publish (revoked) or before it (rejected draft);
    // final persisted state must always be a valid state-machine state.
    const stored = runtimeRecord(h.fake, paper.id);
    assert.ok(['published', 'revoked'].includes(stored.status));
    if (stored.status === 'revoked') {
      assert.equal(stored.revision, 3);
      assert.equal(revokeOutcome.status, 'fulfilled');
      const afterRevoke = await expectStatus(publishPaper(h.ctx, paper.id, TEACHER_A), 409).then(() => true);
      assert.equal(afterRevoke, true);
    } else {
      assert.equal(revokeOutcome.status, 'rejected');
      assert.equal(stored.revision, 2);
    }
  } finally {
    restoreEnv();
  }
});

test('C-38: revocation racing submission never leaves revoked-after-submit partial writes', async () => {
  try {
    const h = createStudyHarness();
    const { paper } = await publishOwnedPaper(h, TEACHER_A, ['q-race-submit']);
    // Delay the first practice-record write so revocation starts while the
    // submission's publication lock is held.
    let releaseRecord;
    const recordStarted = new Promise((resolve) => { h.ctx._recordStarted = resolve; });
    const originalCreate = h.ctx.createPracticeRecord;
    h.ctx.createPracticeRecord = async function delayedCreate(input) {
      h.ctx._recordStarted?.();
      await new Promise((resolve) => { releaseRecord = resolve; });
      return originalCreate.call(this, input);
    };
    const submitPromise = submitPublishedPaper(h, STUDENT_A, paper, [
      { questionId: 'q-race-submit', selectedAnswer: 'A', timeSpentSec: 10 },
    ]);
    await recordStarted;
    const revokePromise = h.ctx.unpublishPaper(paper.id, TEACHER_A);
    await new Promise((resolve) => setTimeout(resolve, 10));
    releaseRecord();
    const [submitResult, revokeResult] = await Promise.allSettled([submitPromise, revokePromise]);
    assert.equal(submitResult.status, 'fulfilled');
    assert.equal(revokeResult.status, 'fulfilled');
    assert.equal(h.ctx.createdRecords.length, 1);
    assert.equal(h.ctx.assessmentHistoryRepository.saved.length, 1);
    assert.equal(runtimeRecord(h.fake, paper.id).status, 'revoked');
    assert.equal(h.ctx.practiceSessions.size, 0);
  } finally {
    restoreEnv();
  }
});

test('C-39/C-40: fresh instance and restart read the latest persisted publication/revocation state', async () => {
  try {
    const fake = createFakePrisma();
    const first = createStudyHarness({ fake });
    const { paper } = await publishOwnedPaper(first, TEACHER_A, ['q-cross-instance']);
    // Simulate another process/restart with an empty in-memory papers array.
    const second = createStudyHarness({ fake, questions: createQuestionHarness() });
    Object.assign(second.questions, createQuestionHarness()); // no approval needed for list; new harness map used below
    const secondQ = createQuestionHarness();
    secondQ.add('q-cross-instance');
    second.ctx.questionsService = secondQ.service;
    const listBefore = await second.ctx.listPapers(STUDENT_A);
    assert.equal(listBefore.some((item) => item.id === paper.id), true);
    const session = await second.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: paper.id, questionIds: ['q-cross-instance'],
    }, { id: STUDENT_A.id, role: 'student' });
    assert.deepEqual(session.questionIds, ['q-cross-instance']);

    await first.ctx.unpublishPaper(paper.id, TEACHER_A);
    const listAfter = await second.ctx.listPapers(STUDENT_A);
    assert.equal(listAfter.some((item) => item.id === paper.id), false);
    await expectStatus(second.ctx.getPracticeSession(session.id, STUDENT_A.id, { id: STUDENT_A.id, role: 'student' }), 404);
    await expectStatus(second.ctx.startPracticeSession(STUDENT_A.id, {
      type: 'paper', resourceId: paper.id, questionIds: ['q-cross-instance'],
    }, { id: STUDENT_A.id, role: 'student' }), 404);
  } finally {
    restoreEnv();
  }
});

test('C-40b: fresh publish state written by another instance is visible without restart', async () => {
  try {
    const fake = createFakePrisma();
    const first = createStudyHarness({ fake });
    const paper = await addOwnedDraft(first, TEACHER_A, ['q-cross-publish']);
    const second = createStudyHarness({ fake, questions: { ...first.questions, service: first.questions.service } });
    await expectStatus(second.ctx.listPapers(STUDENT_A).then((list) => {
      if (list.some((item) => item.id === paper.id)) throw Object.assign(new Error('unexpected visibility'), { getStatus: () => 404 });
    }), 404).catch(() => undefined);
    // second harness has its own knowledgePoints/questions but the same
    // persisted paper table; before publish the draft is not visible.
    const before = await second.ctx.listPapers(STUDENT_A);
    assert.equal(before.some((item) => item.id === paper.id), false);
    await publishPaper(first.ctx, paper.id, TEACHER_A);
    const secondQ = createQuestionHarness();
    secondQ.add('q-cross-publish');
    second.ctx.questionsService = secondQ.service;
    const after = await second.ctx.listPapers(STUDENT_A);
    assert.equal(after.some((item) => item.id === paper.id), true);
  } finally {
    restoreEnv();
  }
});

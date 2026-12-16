import { isPublicDeployEnv } from '../auth/auth-environment';
import { BadRequestException, Injectable, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { Difficulty, QuestionType, type Prisma } from '@prisma/client';
import { parseRubricInput, requireQuestionKnowledgePoint, resolveQuestionSubtypeInput, type Question } from '@kaoyan408/shared';
import { computeContentFingerprint } from '@kaoyan408/shared/questionImport.server';
import { CreateQuestionDto } from './dto/create-question.dto';
import { PrismaService } from '../prisma/prisma.service';

const QUESTION_REVIEW_STATE_KEY = 'questionReviewItems';
const QUESTION_REVIEW_LOCK_KEY = 'question-review-items:v1';

@Injectable()
export class QuestionsService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  private readonly knowledgePointIndex = new Map([
    ['ds-tree', { subject: '数据结构', chapter: '树与二叉树' }],
    ['co-cache', { subject: '计算机组成原理', chapter: '存储系统' }],
    ['os-sync', { subject: '操作系统', chapter: '进程管理' }],
    ['net-tcp', { subject: '计算机网络', chapter: '传输层' }],
  ]);

  private static readonly questions: Question[] = [
    {
      id: 'q-001',
      stem: '直接映射 Cache（共 8 行）中，主存块号 29 应映射到 Cache 的哪一行？',
      options: ['1', '3', '5', '7'],
      answer: 'C',
      analysis: '直接映射行号 = 主存块号 mod Cache 行数 = 29 mod 8 = 5，映射到第 5 行。',
      knowledgePointIds: ['co-cache'],
      difficulty: '中等',
      type: '选择题',
      source: '章节题',
      year: 2024,
      expectedTimeSec: 100,
    },
    {
      id: 'q-002',
      stem: 'TCP 拥塞避免阶段拥塞窗口的增长规律是？',
      options: ['指数增长', '线性增长', '保持不变', '立即减半'],
      answer: 'B',
      analysis: '拥塞避免阶段通常按加性增大，表现为近似线性增长。',
      knowledgePointIds: ['net-tcp'],
      difficulty: '中等',
      type: '选择题',
      source: '真题改编',
      year: 2021,
      expectedTimeSec: 100,
    },
  ];

  private static readonly reviewItems: ReviewItem[] = [];

  async onModuleInit() {
    if (!this.persistenceEnabled) return;
    await this.loadReviewItemsSnapshot();
    await this.refreshFromDatabase();
  }

  async refreshFromDatabase(): Promise<void> {
    if (!this.persistenceEnabled) return;
    const rows = await this.prisma.question.findMany({
      where: { isCurrent: true },
      include: { knowledgePoints: true },
      orderBy: { createdAt: 'asc' },
    });
    // On a fresh database, StudyService persists these built-in questions and
    // their seed records during its own startup hook. Replacing the in-memory
    // bootstrap list with an empty query result first leaves those records
    // pointing at questions that were never created.
    if (rows.length === 0 && !isPublicDeployEnv()) return;
    this.questions.splice(0, this.questions.length, ...rows.map(toSharedQuestion));
  }

  registerKnowledgePoint(point: { id: string; subject: string; chapter: string }) {
    this.knowledgePointIndex.set(point.id, {
      subject: point.subject,
      chapter: point.chapter,
    });
  }

  private isReleased(questionId: string) {
    return isQuestionReleasedByEvidence(this.reviewItems, questionId);
  }

  private matchesFilters(question: Question, filters: {
    knowledgePointId?: string;
    subject?: string;
    chapter?: string;
  }) {
    if (filters.knowledgePointId && !question.knowledgePointIds.includes(filters.knowledgePointId)) {
      return false;
    }
    if (filters.subject || filters.chapter) {
      const pointMeta = question.knowledgePointIds
        .map((id) => this.knowledgePointIndex.get(id))
        .filter(Boolean);
      if (filters.subject && !pointMeta.some((point) => point?.subject === filters.subject)) {
        return false;
      }
      if (filters.chapter && !pointMeta.some((point) => point?.chapter === filters.chapter)) {
        return false;
      }
    }
    return true;
  }

  listQuestions(filters: {
    knowledgePointId?: string;
    subject?: string;
    chapter?: string;
  } = {}, includePending = false) {
    return this.questions.filter((question) => {
      if (!includePending && !this.isReleased(question.id)) return false;
      return this.matchesFilters(question, filters);
    });
  }

  /**
   * Reads the authoritative review facts from PostgreSQL when persistence is
   * enabled. The in-memory copy is only an immediate mirror for synchronous
   * compatibility APIs; student distribution must use the async methods below
   * so another process's revocation cannot be bypassed by a stale cache.
   */
  private async loadReviewItemsSnapshot(): Promise<ReviewItem[]> {
    if (!this.persistenceEnabled || typeof this.prisma?.runtimeState?.findUnique !== 'function') {
      return cloneReviewItems(this.reviewItems);
    }
    const reviewState = await this.prisma.runtimeState.findUnique({ where: { key: QUESTION_REVIEW_STATE_KEY } });
    const items = Array.isArray(reviewState?.value)
      ? (reviewState.value as unknown as ReviewItem[])
      : [];
    this.reviewItems.splice(0, this.reviewItems.length, ...cloneReviewItems(items));
    return cloneReviewItems(items);
  }

  async listReleasedQuestions(filters: {
    knowledgePointId?: string;
    subject?: string;
    chapter?: string;
  } = {}): Promise<Question[]> {
    const reviewItems = await this.loadReviewItemsSnapshot();
    return this.questions.filter((question) =>
      isQuestionReleasedByEvidence(reviewItems, question.id) && this.matchesFilters(question, filters),
    );
  }

  /**
   * Filters an arbitrary question snapshot (paper/session or a direct DB
   * projection) against ONE fresh review snapshot. Version identity is the
   * actual Question.id carried by the snapshot.
   */
  async filterReleasedQuestions(questions: Question[]): Promise<Question[]> {
    if (questions.length === 0) return [];
    const reviewItems = await this.loadReviewItemsSnapshot();
    return questions.filter((question) => isQuestionReleasedByEvidence(reviewItems, question.id));
  }

  async findQuestionById(questionId: string): Promise<Question | null> {
    const reviewItems = await this.loadReviewItemsSnapshot();
    if (!isQuestionReleasedByEvidence(reviewItems, questionId)) return null;
    const inMemory = this.questions.find((question) => question.id === questionId);
    if (inMemory) return inMemory;
    if (!this.persistenceEnabled) return null;
    const row = await this.prisma.question.findUnique({
      where: { id: questionId },
      include: { knowledgePoints: true },
    });
    // Exact-id lookup keeps the existing historical-snapshot/legacy-session
    // behaviour: an old approved actual version is still addressable by its own
    // id, while a NEW version never inherits that approval.
    return row ? toSharedQuestion(row) : null;
  }

  async findReleasedQuestionsByIds(questionIds: string[]): Promise<Array<Question | null>> {
    const reviewItems = await this.loadReviewItemsSnapshot();
    const uniqueIds = [...new Set(questionIds)];
    const memoryById = new Map(this.questions.map((question) => [question.id, question]));
    const missingIds = uniqueIds.filter((id) =>
      isQuestionReleasedByEvidence(reviewItems, id) && !memoryById.has(id),
    );
    const dbById = new Map<string, Question>();
    if (missingIds.length > 0 && this.persistenceEnabled) {
      const rows = await this.prisma.question.findMany({
        where: { id: { in: missingIds } },
        include: { knowledgePoints: true },
      });
      for (const row of rows) dbById.set(row.id, toSharedQuestion(row));
    }
    return questionIds.map((id) => {
      if (!isQuestionReleasedByEvidence(reviewItems, id)) return null;
      return memoryById.get(id) ?? dbById.get(id) ?? null;
    });
  }

  /**
   * P0-01 A-01: resolve questions for a NEW independent practice session.
   * Unlike the historical snapshot/exact-id helper above, the target must be a
   * currently active actual version in PostgreSQL. With persistence enabled
   * the database is authoritative here: this instance's memory catalog may
   * still hold a version another process has already replaced.
   */
  async findCurrentReleasedQuestionsByIds(questionIds: string[]): Promise<Array<Question | null>> {
    const reviewItems = await this.loadReviewItemsSnapshot();
    const uniqueIds = [...new Set(questionIds)];
    let currentById: Map<string, Question>;
    if (this.persistenceEnabled) {
      const rows = await this.prisma.question.findMany({
        where: { id: { in: uniqueIds }, isCurrent: true },
        include: { knowledgePoints: true },
      });
      currentById = new Map(
        rows.filter((row) => row.isCurrent).map((row) => [row.id, toSharedQuestion(row)]),
      );
    } else {
      currentById = new Map(this.questions.map((question) => [question.id, question]));
    }
    return questionIds.map((id) =>
      isQuestionReleasedByEvidence(reviewItems, id) ? currentById.get(id) ?? null : null,
    );
  }

  async createQuestion(input: CreateQuestionDto) {
    // V13-P0-1 (Owner D2-D6): subtype is validated against the frozen dictionary
    // (invalid → 400); maxScore absent stays NULL (unpriced), 0 is a real zero.
    const questionSubtype = resolveQuestionSubtypeInput(input.questionSubtype);
    if (input.questionSubtype?.trim() && !questionSubtype) {
      throw new BadRequestException('questionSubtype must be one of the Owner-frozen 408 question subtype codes or labels');
    }
    // PHASE 8 (content toolchain): rubrics enter through the shared parser —
    // malformed or semantically invalid rubrics are rejected, never stored.
    const rubricInput = parseRubricInput(input.rubric);
    if (rubricInput.invalid) {
      throw new BadRequestException(`rubric is invalid: ${rubricInput.errors?.join(' ') ?? 'unknown reason'}`);
    }
    const questionId = this.persistenceEnabled
      ? await this.nextPersistedQuestionId()
      : nextQuestionId(this.questions);
    const question = requireQuestionKnowledgePoint<Question>({
      id: questionId,
      stem: input.stem.trim(),
      options: input.options.map((option) => option.trim()).filter(Boolean),
      answer: input.answer,
      analysis: input.analysis.trim(),
      knowledgePointIds: input.knowledgePointIds,
      difficulty: input.difficulty,
      type: input.type,
      source: input.source,
      year: input.year,
      expectedTimeSec: input.expectedTimeSec ?? 100,
      questionSubtype: questionSubtype ?? undefined,
      maxScore: input.maxScore ?? undefined,
    });

    if (this.persistenceEnabled) {
      await this.prisma.question.create({
        data: {
          id: question.id,
          family: { create: {} },
          versionNumber: 1,
          isCurrent: true,
          contentFingerprint: computeContentFingerprint(question),
          stem: question.stem,
          options: question.options,
          answer: question.answer,
          analysis: question.analysis,
          difficulty: toPrismaDifficulty(question.difficulty),
          type: toPrismaQuestionType(question.type),
          source: question.source,
          year: question.year,
          expectedTimeSec: question.expectedTimeSec,
          questionSubtype: questionSubtype ?? null,
          maxScore: input.maxScore ?? null,
          rubric: rubricInput.value ? (rubricInput.value as unknown as Prisma.InputJsonValue) : undefined,
          knowledgePoints: {
            create: question.knowledgePointIds.map((knowledgePointId) => ({ knowledgePointId })),
          },
        },
      });
    }
    this.questions.push(question);
    await this.queueReview(question);
    return question;
  }

  private async queueReview(question: Question) {
    await this.mutateReviewItems((current) => {
      const items = current.filter((item) => item.relatedId !== question.id);
      items.push({
        id: `review-question-${question.id}`,
        contentType: 'question',
        relatedId: question.id,
        title: question.stem,
        summary: `教师新增题目，绑定 ${question.knowledgePointIds.length} 个知识点，来源：${question.source}`,
        status: 'pending',
        riskLevel: 'medium',
        reviewReason: '教师新增题目需要确认题干、答案、解析和知识点绑定是否准确。',
        suggestedAction: '检查标准答案、解析步骤、难度和知识点绑定；确认无误后通过审核。',
        createdAt: new Date().toISOString(),
      });
      return { items, result: undefined, changed: true };
    });
  }

  async updateQuestion(questionId: string, input: Partial<CreateQuestionDto>) {
    const index = this.questions.findIndex((question) => question.id === questionId);
    if (index === -1) {
      throw new BadRequestException(`Question ${questionId} was not found`);
    }

    const current = this.questions[index];
    // V13-P0-1 (Owner D2-D6): same validation as create; omitted keeps the
    // current value (versioned content — never silently cleared).
    const questionSubtype = input.questionSubtype !== undefined
      ? resolveQuestionSubtypeInput(input.questionSubtype)
      : current.questionSubtype ?? null;
    if (input.questionSubtype?.trim() && !questionSubtype) {
      throw new BadRequestException('questionSubtype must be one of the Owner-frozen 408 question subtype codes or labels');
    }
    if (input.questionSubtype?.trim() === '' ) {
      throw new BadRequestException('questionSubtype cannot be cleared by an empty string; omit the field to keep the current value');
    }
    const rubricInput = parseRubricInput(input.rubric);
    if (rubricInput.invalid) {
      throw new BadRequestException(`rubric is invalid: ${rubricInput.errors?.join(' ') ?? 'unknown reason'}`);
    }
    // Rubrics are never silently dropped by a versioned update: omitted input
    // carries the current version's rubric forward.
    const existingRubric = this.persistenceEnabled
      ? (await this.prisma.question.findUnique({ where: { id: questionId }, select: { rubric: true } }))?.rubric ?? null
      : null;
    const nextRubric = input.rubric === undefined
      ? existingRubric
      : (rubricInput.value as unknown as Prisma.InputJsonValue | null);
    const updatedQuestionId = this.persistenceEnabled
      ? await this.nextPersistedQuestionId()
      : current.id;
    const question = requireQuestionKnowledgePoint<Question>({
      ...current,
      id: updatedQuestionId,
      stem: input.stem?.trim() ?? current.stem,
      options: input.options ? input.options.map((option) => option.trim()).filter(Boolean) : current.options,
      answer: input.answer ?? current.answer,
      analysis: input.analysis?.trim() ?? current.analysis,
      knowledgePointIds: input.knowledgePointIds ?? current.knowledgePointIds,
      difficulty: input.difficulty ?? current.difficulty,
      type: input.type ?? current.type,
      source: input.source ?? current.source,
      year: input.year ?? current.year,
      expectedTimeSec: input.expectedTimeSec ?? current.expectedTimeSec,
      questionSubtype: questionSubtype ?? undefined,
      maxScore: input.maxScore ?? current.maxScore,
    });

    if (this.persistenceEnabled) {
      await this.prisma.$transaction(async (tx) => {
        const persisted = await tx.question.findUniqueOrThrow({
          where: { id: questionId },
          select: { familyId: true, versionNumber: true },
        });
        await tx.question.update({
          where: { id: questionId },
          data: { isCurrent: false },
        });
        await tx.question.create({
          data: {
            id: question.id,
            familyId: persisted.familyId,
            versionNumber: persisted.versionNumber + 1,
            isCurrent: true,
            contentFingerprint: computeContentFingerprint(question),
            stem: question.stem,
            options: question.options,
            answer: question.answer,
            analysis: question.analysis,
            difficulty: toPrismaDifficulty(question.difficulty),
            type: toPrismaQuestionType(question.type),
            source: question.source,
            year: question.year,
            expectedTimeSec: question.expectedTimeSec,
            questionSubtype: questionSubtype ?? null,
            maxScore: input.maxScore ?? current.maxScore ?? null,
            rubric: nextRubric ?? undefined,
            knowledgePoints: {
              create: question.knowledgePointIds.map((knowledgePointId) => ({ knowledgePointId })),
            },
          },
        });
      });
    }
    this.questions[index] = question;
    await this.queueReview(question);
    return question;
  }

  async deleteQuestion(questionId: string) {
    const index = this.questions.findIndex((question) => question.id === questionId);
    if (index === -1) {
      throw new BadRequestException(`Question ${questionId} was not found`);
    }

    if (this.persistenceEnabled) {
      const archived = await this.prisma.question.updateMany({
        where: { id: questionId, isCurrent: true },
        data: { isCurrent: false },
      });
      if (archived.count !== 1) throw new BadRequestException(`Question ${questionId} is historical and cannot be deleted`);
    }
    this.questions.splice(index, 1);
    await this.mutateReviewItems((current) => {
      const items = current.filter((item) => item.relatedId !== questionId);
      return { items, result: undefined, changed: items.length !== current.length };
    });

    return {
      id: questionId,
      deleted: true,
      archived: this.persistenceEnabled,
    };
  }

  listReviewItems() {
    return QuestionsService.reviewItems;
  }

  async approveReviewItem(reviewItemId: string, reviewerId: string) {
    const reviewer = typeof reviewerId === 'string' ? reviewerId.trim() : '';
    if (!reviewer) throw new BadRequestException('reviewerId is required');
    return this.mutateReviewItems((current) => {
      const index = current.findIndex((candidate) => candidate.id === reviewItemId);
      if (index < 0) return { items: current, result: null, changed: false };
      const next = [...current];
      next[index] = {
        ...current[index],
        status: 'approved',
        reviewerId: reviewer,
        reviewedAt: new Date().toISOString(),
      };
      return { items: next, result: next[index], changed: true };
    });
  }

  async markReviewItemNeedsRecheck(reviewItemId: string, reviewerId: string) {
    const reviewer = typeof reviewerId === 'string' ? reviewerId.trim() : '';
    if (!reviewer) throw new BadRequestException('reviewerId is required');
    return this.mutateReviewItems((current) => {
      const index = current.findIndex((candidate) => candidate.id === reviewItemId);
      if (index < 0) return { items: current, result: null, changed: false };
      const next = [...current];
      next[index] = {
        ...current[index],
        status: 'needs_recheck',
        reviewerId: reviewer,
        reviewedAt: new Date().toISOString(),
      };
      return { items: next, result: next[index], changed: true };
    });
  }

  /**
   * All review decisions are a read-merge-write of the single RuntimeState row.
   * A transaction-scoped advisory lock serialises API approvals, API queueing
   * and the separate importer process; the in-memory array is refreshed only
   * after COMMIT. A persistence failure therefore never publishes a phantom
   * approved state from memory.
   */
  private async mutateReviewItems<T>(
    mutate: (current: ReviewItem[]) => { items: ReviewItem[]; result: T; changed: boolean },
  ): Promise<T> {
    const canPersist = this.persistenceEnabled
      && typeof this.prisma?.$transaction === 'function'
      && typeof this.prisma?.runtimeState?.findUnique === 'function';
    if (!canPersist) {
      const next = mutate(cloneReviewItems(this.reviewItems));
      this.reviewItems.splice(0, this.reviewItems.length, ...cloneReviewItems(next.items));
      return next.result;
    }
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${QUESTION_REVIEW_LOCK_KEY}::text))::text`;
      const row = await tx.runtimeState.findUnique({ where: { key: QUESTION_REVIEW_STATE_KEY } });
      const current = Array.isArray(row?.value) ? (row.value as unknown as ReviewItem[]) : [];
      const next = mutate(cloneReviewItems(current));
      if (next.changed) {
        const value = next.items as unknown as Prisma.InputJsonValue;
        await tx.runtimeState.upsert({
          where: { key: QUESTION_REVIEW_STATE_KEY },
          create: { key: QUESTION_REVIEW_STATE_KEY, value },
          update: { value },
        });
      }
      return { items: next.items, result: next.result };
    });
    this.reviewItems.splice(0, this.reviewItems.length, ...cloneReviewItems(outcome.items));
    return outcome.result;
  }

  async listReviewItemsFresh(): Promise<ReviewItem[]> {
    return this.loadReviewItemsSnapshot();
  }

  private async nextPersistedQuestionId() {
    const persistedIds = await this.prisma.question.findMany({
      where: { id: { startsWith: 'q-' } },
      select: { id: true },
    });
    return nextQuestionId([...this.questions, ...persistedIds]);
  }

  private get questions() {
    return QuestionsService.questions;
  }

  private get reviewItems() {
    return QuestionsService.reviewItems;
  }

  private get persistenceEnabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  /**
   * V14 体验批次 A（D-F-1 批准 2026-09-28）— 目录刷新（供 admin 端点与导入器调用）。
   * 脚本导入器不经过管理端确认链，导入后内存目录陈旧；本方法重新装载并返回目录题数。
   * 无 DB（演示模式）→ 显式 ServiceUnavailable，绝不静默假刷新。
   */
  async refreshDirectory(): Promise<{ refreshed: true; questionCount: number }> {
    if (!this.persistenceEnabled) {
      throw new ServiceUnavailableException('存储不可用，目录刷新需要连接数据库');
    }
    await this.refreshFromDatabase();
    await this.loadReviewItemsSnapshot();
    return { refreshed: true, questionCount: this.listQuestions().length };
  }

}

function nextQuestionId(questions: Array<{ id: string }>) {
  const next = questions.reduce((max, question) => {
    const match = /^q-(\d+)$/.exec(question.id);
    return Math.max(max, match ? Number(match[1]) : 0);
  }, 0) + 1;
  return `q-${String(next).padStart(3, '0')}`;
}

function cloneReviewItems(items: readonly ReviewItem[]): ReviewItem[] {
  return items.map((item) => ({ ...item }));
}

export function hasValidQuestionReviewApproval(review: ReviewItem | null | undefined): boolean {
  return Boolean(
    review
    && review.status === 'approved'
    && typeof review.reviewerId === 'string'
    && review.reviewerId.trim().length > 0
    && typeof review.reviewedAt === 'string'
    && review.reviewedAt.trim().length > 0
    && !Number.isNaN(Date.parse(review.reviewedAt)),
  );
}

/**
 * Single release decision for one actual Question version id.
 *  • no review item: legacy DEV/demo boundary allows only when NOT public;
 *  • any matching review item must be approved with a named reviewer and a
 *    parseable server review timestamp (duplicates fail closed).
 */
export function isQuestionReleasedByEvidence(
  reviewItems: readonly ReviewItem[],
  questionId: string,
  publicEnv: boolean = isPublicDeployEnv(),
): boolean {
  const reviews = reviewItems.filter(
    (item) => item.contentType === 'question' && item.relatedId === questionId,
  );
  if (reviews.length === 0) return !publicEnv;
  return reviews.every((review) => hasValidQuestionReviewApproval(review));
}

export function toSharedQuestion(row: {
  id: string;
  stem: string;
  options: string[];
  answer: string;
  analysis: string;
  knowledgePoints: { knowledgePointId: string }[];
  difficulty: Difficulty;
  type: QuestionType;
  source: string;
  year: number | null;
  expectedTimeSec: number;
  examNo?: number | null;
  maxScore?: number | null;
}): Question {
  return {
    id: row.id,
    stem: row.stem,
    options: row.options,
    answer: row.answer,
    analysis: row.analysis,
    knowledgePointIds: row.knowledgePoints.map((item) => item.knowledgePointId),
    difficulty: fromPrismaDifficulty(row.difficulty),
    type: fromPrismaQuestionType(row.type),
    source: row.source,
    year: row.year ?? undefined,
    expectedTimeSec: row.expectedTimeSec,
    // V14 题库浏览（D-B 批准，2026-09-26）：真题题号与逐题分值随目录下发。
    // additive 元数据——两者本就存在于整卷快照投影；answer 置空与
    // optionAnalyses 剥离语义不变。examNo 缺失 = 非真题；maxScore 缺失 = 未定价（NULL ≠ 0）。
    examNo: row.examNo ?? undefined,
    maxScore: row.maxScore ?? undefined,
  };
}

function toPrismaDifficulty(value: Question['difficulty']): Difficulty {
  if (value === '基础') return Difficulty.BASIC;
  if (value === '困难') return Difficulty.HARD;
  return Difficulty.MEDIUM;
}

function fromPrismaDifficulty(value: Difficulty): Question['difficulty'] {
  if (value === Difficulty.BASIC) return '基础';
  if (value === Difficulty.HARD) return '困难';
  return '中等';
}

function toPrismaQuestionType(value: Question['type']): QuestionType {
  if (value === '综合题') return QuestionType.COMPREHENSIVE;
  if (value === '判断题') return QuestionType.JUDGEMENT;
  return QuestionType.SINGLE_CHOICE;
}

function fromPrismaQuestionType(value: QuestionType): Question['type'] {
  if (value === QuestionType.COMPREHENSIVE) return '综合题';
  if (value === QuestionType.JUDGEMENT) return '判断题';
  return '选择题';
}

export interface ReviewItem {
  id: string;
  contentType: 'question' | 'ai_reply';
  relatedId: string;
  title: string;
  summary: string;
  status: 'pending' | 'approved' | 'needs_recheck';
  riskLevel: 'low' | 'medium' | 'high';
  reviewReason: string;
  suggestedAction: string;
  createdAt: string;
  reviewerId?: string;
  reviewedAt?: string;
}

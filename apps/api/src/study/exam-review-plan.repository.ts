import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { mergePostExamTasks, postExamTaskId } from '@kaoyan408/shared';
import { PrismaService } from '../prisma/prisma.service';
import { isLockContentionError, parseGenerationIdentity } from './plan-write-guard';
import type { ScheduledStudyTaskState, SevenDayPlanState } from './onboarding-plan.repository';

export interface ExamReviewDay {
  dayIndex: number;
  date: string;
  taskId: string;
  knowledgePointId: string;
  focus: string;
  subject: string;
  questionCount: number;
  minutes: number;
  tasks: string[];
}

export interface ExamReviewPlanState {
  userId: string;
  examSessionId: string;
  generatedAt: string;
  examAccuracyRate: number;
  weakPointTitles: string[];
  days: ExamReviewDay[];
  recommendation: string;
}

export interface SaveActionableReviewPlanInput {
  reviewPlan: ExamReviewPlanState;
  reviewTasks: ScheduledStudyTaskState[];
  fallbackPlan: SevenDayPlanState;
}

type StudyPlanWithTasks = Prisma.StudyPlanGetPayload<{
  include: { tasks: true };
}>;

type ExamReviewPlanIntent = 'ONBOARDING' | 'ROLLOVER' | 'EXAM_FALLBACK';

const SEVEN_DAY_GENERATION_PREFIX = 'SEVEN_DAY:v1';
const REVIEW_DAY_COUNT = 3;

/** A0.2a/Gate 2C-1: `SEVEN_DAY:v1:<intent>:<实际完整 planId>`. */
function sevenDayGenerationKey(intent: ExamReviewPlanIntent, planId: string): string {
  return `${SEVEN_DAY_GENERATION_PREFIX}:${intent}:${planId}`;
}

type PlanIdentityState =
  | { status: 'valid'; intent: ExamReviewPlanIntent; key: string }
  | { status: 'missing' }
  | { status: 'invalid' };

/**
 * Exact identity of an existing seven-day row, read inside the lock. Only a
 * full canonical value bound to the row's own id passes. A null key is the
 * historical case (readable, never authorized, never back-filled).
 */
function readPlanIdentity(row: { id: string; generationKey?: string | null }): PlanIdentityState {
  const key = row.generationKey;
  if (key === null || key === undefined) return { status: 'missing' };
  if (typeof key !== 'string') return { status: 'invalid' };
  for (const intent of ['ONBOARDING', 'ROLLOVER', 'EXAM_FALLBACK'] as const) {
    if (key === sevenDayGenerationKey(intent, row.id)) return { status: 'valid', intent, key };
  }
  return { status: 'invalid' };
}

function reviewConflict(reason: string): never {
  throw new ConflictException(`EXAM_REVIEW_PLAN_CONFLICT: ${reason}`);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map((part) => Number.parseInt(part, 10));
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year
    && probe.getUTCMonth() === month - 1
    && probe.getUTCDate() === day;
}

/**
 * Validates a three-day review summary (draft or persisted) without ever
 * letting a malformed value surface as a TypeError. `label` keeps the rejection
 * reason attributable to the caller's draft or the stored summary.
 */
function validateReviewDays(
  days: unknown,
  sessionId: string,
  label: string,
): Array<{ dayIndex: number; taskId: string; date?: string }> {
  if (!Array.isArray(days)) reviewConflict(`${label} days must be an array`);
  const expectedTaskIdByIndex = new Map<number, string>();
  for (let dayIndex = 1; dayIndex <= REVIEW_DAY_COUNT; dayIndex += 1) {
    expectedTaskIdByIndex.set(dayIndex, postExamTaskId(sessionId, dayIndex));
  }
  const seenIndexes = new Set<number>();
  const seenTaskIds = new Set<string>();
  const normalized: Array<{ dayIndex: number; taskId: string; date?: string }> = [];
  for (const raw of days) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      reviewConflict(`${label} day entry is not a valid object`);
    }
    const day = raw as Record<string, unknown>;
    const dayIndex = day.dayIndex;
    if (typeof dayIndex !== 'number' || !Number.isInteger(dayIndex) || dayIndex < 1 || dayIndex > REVIEW_DAY_COUNT) {
      reviewConflict(`${label} dayIndex must be an explicit integer 1..${REVIEW_DAY_COUNT}`);
    }
    if (typeof day.taskId !== 'string' || day.taskId.length === 0) {
      reviewConflict(`${label} taskId is missing`);
    }
    if (seenIndexes.has(dayIndex)) reviewConflict(`${label} contains a duplicate dayIndex`);
    if (seenTaskIds.has(day.taskId)) reviewConflict(`${label} contains a duplicate taskId`);
    if (expectedTaskIdByIndex.get(dayIndex) !== day.taskId) {
      reviewConflict(`${label} taskId does not match its deterministic contract`);
    }
    if (day.date !== undefined && !isValidDate(day.date)) {
      reviewConflict(`${label} day date is not a valid calendar date`);
    }
    seenIndexes.add(dayIndex);
    seenTaskIds.add(day.taskId);
    normalized.push({ dayIndex, taskId: day.taskId, date: day.date as string | undefined });
  }
  if (normalized.length !== REVIEW_DAY_COUNT || seenIndexes.size !== REVIEW_DAY_COUNT) {
    reviewConflict(`${label} must contain exactly the days 1..${REVIEW_DAY_COUNT}`);
  }
  return normalized;
}

@Injectable()
export class ExamReviewPlanRepository {
  constructor(private readonly prisma: PrismaService) {}

  get enabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  async loadAll() {
    const plans = new Map<string, ExamReviewPlanState>();
    if (!this.enabled) return plans;
    const rows = await this.prisma.examReviewPlan.findMany();
    for (const row of rows) {
      plans.set(row.sessionId, this.mapExamReviewPlan(row));
    }
    return plans;
  }

  async save(plan: ExamReviewPlanState) {
    if (!this.enabled) return;
    await this.prisma.$transaction((tx) => this.upsertExamReviewPlan(tx, plan));
  }

  /**
   * Gate 2C-1: one protected transaction owns every post-exam review write.
   * Lock → re-read facts → verify identity/evidence → conditional writes →
   * summary → final target re-read → commit. Cache publication happens in the
   * service only after this method resolves.
   */
  async saveActionablePlan(input: SaveActionableReviewPlanInput): Promise<{
    reviewPlan: ExamReviewPlanState;
    studyPlan: SevenDayPlanState;
  }> {
    if (!this.enabled) {
      const tasks = mergePostExamTasks(input.fallbackPlan.tasks, input.reviewTasks);
      return {
        reviewPlan: this.withActualDates(input.reviewPlan, tasks),
        studyPlan: { ...input.fallbackPlan, tasks },
      };
    }

    const { reviewPlan, reviewTasks, fallbackPlan } = input;
    const userId = reviewPlan.userId;
    const sessionId = reviewPlan.examSessionId;

    return this.prisma.$transaction(async (tx) => {
      await this.acquireUserLock(tx, userId);

      const session = await tx.learningSession.findFirst({
        where: { id: sessionId, userId, type: 'paper', completed: true },
        select: { id: true },
      });
      if (!session) throw new BadRequestException('Exam session is not a completed paper owned by this user');

      // BR1-01: the new fallback container may only be created for the protected user.
      // The locked user, exam owner, summary owner and new-plan owner must agree;
      // never silently rewrite a wrong userId.
      if (!fallbackPlan || fallbackPlan.userId !== userId) {
        reviewConflict('fallback plan owner does not match the protected user');
      }

      // ---- evidence: draft shape + task/day binding (never a TypeError) ----
      const draftDays = validateReviewDays(reviewPlan.days, sessionId, 'draft review');
      if (!Array.isArray(reviewTasks) || reviewTasks.length !== REVIEW_DAY_COUNT) {
        reviewConflict(`exactly ${REVIEW_DAY_COUNT} review tasks are required`);
      }
      const reviewTaskIds = reviewTasks.map((task) => task.id);
      if (new Set(reviewTaskIds).size !== REVIEW_DAY_COUNT) reviewConflict('duplicate review task ids');
      const taskById = new Map(reviewTasks.map((task) => [task.id, task]));
      for (const day of draftDays) {
        const task = taskById.get(day.taskId);
        if (!task) reviewConflict('a draft review day has no matching review task');
        if (day.date !== undefined && day.date !== task.scheduledDate) {
          reviewConflict('a draft review day date does not match its task date');
        }
      }
      for (const task of reviewTasks) {
        if (!draftDays.some((day) => day.taskId === task.id)) {
          reviewConflict('a review task is missing from the draft days');
        }
      }

      // ---- container candidates: complete ACTIVE set, verified inside the lock ----
      const candidates = await tx.studyPlan.findMany({
        where: { userId, status: 'ACTIVE' },
        include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
        orderBy: { createdAt: 'desc' },
      });
      // FOLLOW-UP-03: classify the COMPLETE ACTIVE candidate read (never hide other
      // sources at the query level). Seven-day containers keep the strict identity
      // contract; a legal score-center recommendation plan that holds none of THIS
      // exam's deterministic review tasks may coexist and is never written to.
      const reviewTaskIdSet = new Set(reviewTaskIds);
      const sevenDayCandidates: StudyPlanWithTasks[] = [];
      const coexistingScoreCenterPlans: StudyPlanWithTasks[] = [];
      for (const candidate of candidates) {
        if (candidate.source === null) {
          const identity = readPlanIdentity(candidate);
          if (identity.status === 'missing') {
            reviewConflict(`plan ${candidate.id} has no generation identity`);
          }
          if (identity.status === 'invalid') {
            reviewConflict(`plan ${candidate.id} has an invalid generation identity`);
          }
          sevenDayCandidates.push(candidate);
          continue;
        }
        if (candidate.source === 'score-center') {
          // Shared plan-write-guard parsing: the identity must name this user, map
          // to the score-center source, and be an existing legal score-center operation.
          const parsed = parseGenerationIdentity(candidate.generationKey);
          const legalScoreCenterIdentity = parsed !== null
            && parsed.userId === userId
            && parsed.source === 'score-center'
            && (parsed.operation === 'LEARNING_LOOP' || parsed.operation === 'MANUAL');
          if (!legalScoreCenterIdentity || candidate.userId !== userId) {
            reviewConflict(`plan ${candidate.id} has an invalid score-center generation identity`);
          }
          if (candidate.tasks.some((task) => reviewTaskIdSet.has(task.id))) {
            reviewConflict(`score-center plan ${candidate.id} holds a review task of this exam`);
          }
          coexistingScoreCenterPlans.push(candidate);
          continue;
        }
        reviewConflict(`plan ${candidate.id} has an unauthorized source ${String(candidate.source)}`);
      }
      if (sevenDayCandidates.length > 1) reviewConflict('multiple writable ACTIVE plans; cannot choose a container');

      let currentRow: StudyPlanWithTasks;
      if (sevenDayCandidates.length === 1) {
        currentRow = sevenDayCandidates[0];
      } else {
        // Foreign-source plans never grant creation rights: with no legal seven-day
        // container, a coexisting score-center plan keeps the original rejection.
        if (coexistingScoreCenterPlans.length > 0) {
          reviewConflict('no writable seven-day container exists for this review');
        }
        // No writable ACTIVE container: a pre-existing row with the same id (any
        // owner/status/source) must never be revived, overwritten or replaced.
        const collision = await tx.studyPlan.findUnique({ where: { id: fallbackPlan.id }, select: { id: true } });
        if (collision) reviewConflict(`plan ${fallbackPlan.id} already exists and is not a writable container`);
        currentRow = await this.createPlan(tx, fallbackPlan);
      }

      // ---- persisted summary ownership + structure (never overwritten blindly) ----
      const persistedSummary = await tx.examReviewPlan.findUnique({
        where: { sessionId },
        select: { userId: true, days: true },
      });
      if (persistedSummary && persistedSummary.userId !== userId) {
        reviewConflict('the existing review summary belongs to another user');
      }
      const persistedDays = persistedSummary
        ? validateReviewDays(persistedSummary.days, sessionId, 'persisted review')
        : null;

      // ---- Action bindings: a real query inside this transaction ----
      const actionBindings = await tx.recommendationAction.findMany({
        where: { studyTaskId: { in: reviewTaskIds } },
        select: { id: true },
      });

      // ---- existing review tasks: ownership, identity, evidence, Action ----
      const existingTasks = await tx.studyTask.findMany({
        where: { id: { in: reviewTaskIds } },
        include: { plan: { select: { id: true, userId: true, status: true, source: true, generationKey: true } } },
      });
      const existingById = new Map(existingTasks.map((task) => [task.id, task]));
      const currentId = currentRow.id;
      const current = this.mapStudyPlan(currentRow);
      const historicalCompletedTasks: ScheduledStudyTaskState[] = [];
      const activeReviewTasks: ScheduledStudyTaskState[] = [];

      for (const desired of reviewTasks) {
        const existing = existingById.get(desired.id);
        if (!existing) {
          activeReviewTasks.push(desired);
          continue;
        }
        const plan = existing.plan;
        // A deterministic review id only authorizes reuse/migration when the
        // persisted summary records it, the row is a review row, and the row is
        // owned by this user. An unrelated ordinary task with the same id keeps
        // the historical 400 collision contract.
        if (plan && plan.userId !== userId) {
          const identity = readPlanIdentity(plan);
          // 409 ownership conflict is reserved for an ARCHIVED plan with a
          // verifiable identity (ET-31b). An ACTIVE foreign plan is the
          // historical 400 collision case (integration foreign collision).
          if (plan.status === 'ARCHIVED' && identity.status === 'valid') reviewConflict('the archived review task belongs to another user');
          throw new BadRequestException('Post-exam review task ID belongs to another study plan');
        }
        if (existing.mode !== '考后复盘') {
          throw new BadRequestException('Post-exam review task ID belongs to another study plan');
        }
        const hasEvidence = Boolean(persistedDays && persistedDays.some((day) => day.taskId === existing.id));
        if (!hasEvidence) reviewConflict('the persisted review summary does not record this review task');
        if (existing.planId === currentId) {
          activeReviewTasks.push(this.mapTask(existing));
          continue;
        }
        const identity = readPlanIdentity(plan);
        if (identity.status !== 'valid') {
          reviewConflict('the archived review plan has no verifiable generation identity');
        }
        if (plan.source !== null) reviewConflict('the archived review plan has an unauthorized source');
        if (plan.status !== 'ARCHIVED') throw new BadRequestException('Post-exam review task ID belongs to another study plan');
        if (Array.isArray(actionBindings) && actionBindings.length > 0) {
          reviewConflict('a review task is bound to a RecommendationAction');
        }
        if (existing.status === 'completed') {
          historicalCompletedTasks.push(this.mapTask(existing));
          continue;
        }
        activeReviewTasks.push(this.mapTask(existing));
      }

      // ---- schedule merge (shared algorithm keeps capacity and protection) ----
      const tasks = mergePostExamTasks(current.tasks, activeReviewTasks);
      const activeReviewIds = new Set(activeReviewTasks.map((task) => task.id));
      const mergedById = new Map(tasks.map((task) => [task.id, task]));
      const currentById = new Map(current.tasks.map((task) => [task.id, task]));

      // Migrate authorized pending review tasks with an exact conditional write.
      for (const task of activeReviewTasks) {
        const existing = existingById.get(task.id);
        if (!existing || existing.planId === currentId) continue;
        const target = mergedById.get(task.id) ?? task;
        const moved = await tx.studyTask.updateMany({
          where: {
            id: task.id,
            planId: existing.planId,
            status: existing.status,
            scheduledDate: existing.scheduledDate,
          },
          data: { planId: currentId, scheduledDate: target.scheduledDate },
        });
        if (moved.count !== 1) reviewConflict('conditional review task migration count mismatch');
      }

      // Create the review rows that do not exist yet.
      for (const task of activeReviewTasks) {
        if (existingById.has(task.id)) continue;
        const target = mergedById.get(task.id) ?? task;
        await tx.studyTask.create({ data: { ...this.taskData(target), planId: currentId } });
      }

      // Ordinary reschedule: only the authorized plan, only precise conditional rows.
      for (const task of tasks) {
        if (activeReviewIds.has(task.id)) continue;
        const original = currentById.get(task.id);
        if (!original || original.scheduledDate === task.scheduledDate) continue;
        if (original.status === 'completed') continue;
        const updated = await tx.studyTask.updateMany({
          where: {
            id: task.id,
            planId: currentId,
            status: original.status,
            scheduledDate: original.scheduledDate,
          },
          data: { scheduledDate: task.scheduledDate },
        });
        if (updated.count !== 1) reviewConflict('conditional study task reschedule count mismatch');
      }

      // ---- summary write, then the final target re-read inside the same tx ----
      const reviewWithDates = this.withActualDates(reviewPlan, [...tasks, ...historicalCompletedTasks]);
      const persistedReview = this.mapExamReviewPlan(await this.upsertExamReviewPlan(tx, reviewWithDates));

      const persistedRow = await tx.studyPlan.findUniqueOrThrow({
        where: { id: currentId },
        include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
      });
      // BR1-02: the final re-read is authoritative — verify, never decorate.
      if (persistedRow.id !== currentId) reviewConflict('final re-read identified another plan');
      if (persistedRow.userId !== userId) reviewConflict('final re-read plan ownership mismatch');
      if (persistedRow.status !== 'ACTIVE') reviewConflict('final re-read plan is not ACTIVE');
      if (persistedRow.source !== null) reviewConflict('final re-read plan has an unauthorized source');
      const finalIdentity = readPlanIdentity(persistedRow);
      if (finalIdentity.status !== 'valid' || finalIdentity.key !== currentRow.generationKey) {
        reviewConflict('final re-read plan generation identity mismatch');
      }
      const persistedTaskById = new Map(persistedRow.tasks.map((task) => [task.id, task]));
      for (const task of activeReviewTasks) {
        const row = persistedTaskById.get(task.id);
        if (!row || row.planId !== currentId) {
          reviewConflict('final re-read is missing an expected review task');
        }
      }
      for (const desired of reviewTasks) {
        const inTarget = persistedTaskById.has(desired.id);
        const archivedCompleted = historicalCompletedTasks.some((task) => task.id === desired.id);
        if (!inTarget && !archivedCompleted) reviewConflict('final re-read is missing a review task of this exam');
      }
      const finalDates = new Map<string, string>();
      for (const task of persistedRow.tasks) finalDates.set(task.id, task.scheduledDate);
      for (const task of historicalCompletedTasks) {
        if (!finalDates.has(task.id)) finalDates.set(task.id, task.scheduledDate);
      }
      for (const day of persistedReview.days) {
        const actualDate = finalDates.get(day.taskId);
        if (actualDate === undefined) reviewConflict('final re-read cannot verify the stored review day task');
        if (actualDate !== day.date) reviewConflict('final review summary date does not match the persisted task date');
      }
      const persistedPlan = this.mapStudyPlan(persistedRow);
      return { reviewPlan: persistedReview, studyPlan: persistedPlan };
    });
  }

  private async acquireUserLock(tx: Prisma.TransactionClient, userId: string) {
    try {
      // Transaction-local bounded wait, then the same per-user lock every plan
      // writer uses. Attachment of both statements is asserted by the contract.
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${'3000ms'}, ${true})`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
    } catch (error) {
      if (isLockContentionError(error)) {
        throw new ServiceUnavailableException('EXAM_REVIEW_PLAN_LOCK_CONTENTION');
      }
      // P1017 and every other database failure keep their original identity.
      throw error;
    }
  }

  private async upsertExamReviewPlan(tx: Prisma.TransactionClient, plan: ExamReviewPlanState) {
    return tx.examReviewPlan.upsert({
      where: { sessionId: plan.examSessionId },
      create: {
        sessionId: plan.examSessionId,
        userId: plan.userId,
        days: plan.days as unknown as Prisma.InputJsonValue,
        recommendation: plan.recommendation,
        examAccuracyRate: plan.examAccuracyRate,
        weakPointTitles: plan.weakPointTitles,
        createdAt: new Date(plan.generatedAt),
      },
      update: {
        days: plan.days as unknown as Prisma.InputJsonValue,
        recommendation: plan.recommendation,
        examAccuracyRate: plan.examAccuracyRate,
        weakPointTitles: plan.weakPointTitles,
      },
    });
  }

  private mapExamReviewPlan(row: Prisma.ExamReviewPlanGetPayload<object>): ExamReviewPlanState {
    return {
      userId: row.userId,
      examSessionId: row.sessionId,
      generatedAt: row.createdAt.toISOString(),
      examAccuracyRate: row.examAccuracyRate,
      weakPointTitles: row.weakPointTitles,
      days: row.days as unknown as ExamReviewDay[],
      recommendation: row.recommendation,
    };
  }

  private async createPlan(tx: Prisma.TransactionClient, plan: SevenDayPlanState): Promise<StudyPlanWithTasks> {
    const created = await tx.studyPlan.create({
      data: {
        id: plan.id,
        userId: plan.userId,
        phase: plan.phase,
        targetScore: plan.targetScore,
        remainingDays: plan.remainingDays,
        dailyHours: plan.dailyHours,
        checkpoint: plan.checkpoint,
        // Identity is authored at real creation time and bound to the exact id.
        generationKey: sevenDayGenerationKey('EXAM_FALLBACK', plan.id),
        source: null,
        tasks: { create: plan.tasks.map((task) => this.taskData(task)) },
      },
      select: { id: true },
    });
    return tx.studyPlan.findUniqueOrThrow({
      where: { id: created.id },
      include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
    });
  }

  private mapStudyPlan(row: StudyPlanWithTasks): SevenDayPlanState {
    return {
      id: row.id,
      userId: row.userId,
      phase: row.phase,
      targetScore: row.targetScore,
      remainingDays: row.remainingDays,
      dailyHours: row.dailyHours,
      checkpoint: row.checkpoint,
      startDate: row.tasks[0]?.scheduledDate ?? row.createdAt.toISOString().slice(0, 10),
      tasks: row.tasks.map((task) => this.mapTask(task)),
    };
  }

  private mapTask(task: Prisma.StudyTaskGetPayload<object>): ScheduledStudyTaskState {
    return {
      id: task.id,
      knowledgePointId: task.knowledgePointId,
      subject: task.subject as ScheduledStudyTaskState['subject'],
      chapter: task.chapter,
      title: task.title,
      mode: task.mode,
      minutes: task.minutes,
      questionCount: task.questionCount,
      scheduledDate: task.scheduledDate,
      priority: task.priority as ScheduledStudyTaskState['priority'],
      reason: task.reason,
      nextAction: task.nextAction,
      status: task.status as ScheduledStudyTaskState['status'],
      postponeCount: task.postponeCount,
      startedAt: task.startedAt?.toISOString(),
      nextAvailableAt: task.nextAvailableAt?.toISOString(),
      completedAt: task.completedAt?.toISOString(),
    };
  }

  private withActualDates(plan: ExamReviewPlanState, tasks: ScheduledStudyTaskState[]): ExamReviewPlanState {
    const datesByTaskId = new Map(tasks.map((task) => [task.id, task.scheduledDate]));
    return {
      ...plan,
      days: plan.days.map((day) => ({ ...day, date: datesByTaskId.get(day.taskId) ?? day.date })),
    };
  }

  private taskData(task: ScheduledStudyTaskState) {
    return {
      id: task.id,
      knowledgePointId: task.knowledgePointId,
      subject: task.subject,
      chapter: task.chapter,
      title: task.title,
      mode: task.mode,
      minutes: task.minutes,
      questionCount: task.questionCount,
      scheduledDate: task.scheduledDate,
      priority: task.priority,
      reason: task.reason,
      nextAction: task.nextAction,
      status: task.status,
      postponeCount: task.postponeCount,
      startedAt: task.startedAt ? new Date(task.startedAt) : undefined,
      nextAvailableAt: task.nextAvailableAt ? new Date(task.nextAvailableAt) : undefined,
      completedAt: task.completedAt ? new Date(task.completedAt) : undefined,
      completed: task.status === 'completed',
    };
  }
}

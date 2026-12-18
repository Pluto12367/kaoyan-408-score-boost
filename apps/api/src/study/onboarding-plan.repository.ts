import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { TrialStatus, type Prisma } from '@prisma/client';
import { mergePostExamTasks, postExamTaskId, type Subject } from '@kaoyan408/shared';
import { PrismaService } from '../prisma/prisma.service';
import { isLockContentionError } from './plan-write-guard';

export type ScheduledTaskStatus = 'pending' | 'in_progress' | 'postponed' | 'completed';

export interface OnboardingProfileState {
  examYear?: number;
  targetScore: number;
  currentScore: number;
  remainingDays: number;
  dailyHours: number;
  weakestSubject: Subject;
  completedAt: string;
}

export interface ScheduledStudyTaskState {
  id: string;
  knowledgePointId: string;
  subject: Subject;
  chapter: string;
  title: string;
  mode: string;
  minutes: number;
  questionCount: number;
  scheduledDate: string;
  priority: '高' | '中' | '低';
  reason: string;
  /** V8 #58: structured codes (score-center engine populated; classic tasks derive at read time). */
  reasonCodes?: string[] | null;
  nextAction: string;
  status: ScheduledTaskStatus;
  postponeCount: number;
  startedAt?: string;
  nextAvailableAt?: string;
  completedAt?: string;
}

export interface SevenDayPlanState {
  id: string;
  userId: string;
  phase: string;
  targetScore: number;
  remainingDays: number;
  dailyHours: number;
  checkpoint: string;
  startDate: string;
  tasks: ScheduledStudyTaskState[];
  /** V8 #13: set when the plan was rebuilt after a gap and open tasks were carried over. */
  recoveredFromGap?: { carriedCount: number; recoveredOn: string };
  /** V9 Phase 2: evidence-based intensity adjustment applied at rebuild. */
  weeklyAdjustment?: { verdict: 'intensity_up' | 'maintain' | 'intensity_down'; factor: number; note: string; evidence: { evaluated: number; avgGain: number | null; gatePassed: number } };
}

export interface FutureTaskAdjustment {
  questionCount: number;
  intensity: 'increase' | 'decrease' | 'hold';
  reason: string;
  nextAction: string;
}

export interface CompletedTaskMutation {
  task: ScheduledStudyTaskState;
  futureTask: ScheduledStudyTaskState | null;
}

export interface TaskRebalanceAdjustment {
  id: string;
  questionCount?: number;
  minutes?: number;
  status?: 'postponed';
  scheduledDate?: string;
  nextAvailableAt?: Date | null;
}

/**
 * A0.2a: trusted, in-memory only write intent for the onboarding transaction.
 * Never persisted, never accepted from a client.
 */
export interface OnboardingCommitOptions {
  /** When the cache already knew the plan being replaced. */
  expectedPlanId?: string | null;
  /** Same-transaction diagnostic write supplied by StudyService. */
  writeDiagnostic?: (tx: Prisma.TransactionClient) => Promise<void>;
}

export interface PlanCommitResult {
  plan: SevenDayPlanState;
  /**
   * Only the exam review summaries whose `days` were changed by THIS
   * transaction (sessionId keyed). The service publishes these to its already
   * loaded cache entries; no full reload and no global clear.
   */
  reviewSummaryUpdates: Array<{ sessionId: string; days: Array<Record<string, unknown>> }>;
}

export interface SevenDayRolloverInput {
  /** The only ACTIVE plan this rollover is allowed to replace. */
  expectedPlanId: string;
  /** Server-authoritative business day of the rolling request. */
  asOfDate: string;
  plan: SevenDayPlanState;
  /** Task facts whose carry-over was computed outside the transaction. */
  expectedTasks?: ScheduledStudyTaskState[];
  /** The review task ids the caller excluded from carry-over before ranking. */
  expectedReviewTaskIds?: string[];
}

export function nearestAvailableStudyDate(
  tasks: ReadonlyArray<Pick<ScheduledStudyTaskState, 'scheduledDate'>>,
  scheduledDate: string,
): string {
  let targetDate = nextStudyDate(scheduledDate);
  while (tasks.filter((task) => task.scheduledDate === targetDate).length >= 3) {
    targetDate = nextStudyDate(targetDate);
  }
  return targetDate;
}

/** GD-04: the only two seven-day creation intents this repository may author. */
type SevenDayGenerationIntent = 'ONBOARDING' | 'ROLLOVER';

const SEVEN_DAY_GENERATION_PREFIX = 'SEVEN_DAY:v1';

/** GD-01/03/04: `SEVEN_DAY:v1:<intent>:<实际完整 planId>`. */
function sevenDayGenerationKey(intent: SevenDayGenerationIntent, planId: string): string {
  return `${SEVEN_DAY_GENERATION_PREFIX}:${intent}:${planId}`;
}

type SevenDayIdentityState =
  | { status: 'valid'; intent: SevenDayGenerationIntent; key: string }
  | { status: 'missing' }
  | { status: 'invalid' };

/**
 * GD-03/07: exact identity of an EXISTING seven-day row, read inside the lock.
 * Only the two full canonical values bound to the row's own id pass. A null key
 * is the historical case (GD-06) and is never replaceable; anything else —
 * truncated ids, other versions, foreign namespaces, EXAM_FALLBACK, blanks,
 * padding or case variants — is invalid.
 */
function readSevenDayIdentity(row: { id: string; generationKey?: string | null }): SevenDayIdentityState {
  const key = row.generationKey;
  if (key === null || key === undefined) return { status: 'missing' };
  if (typeof key !== 'string') return { status: 'invalid' };
  for (const intent of ['ONBOARDING', 'ROLLOVER'] as const) {
    if (key === sevenDayGenerationKey(intent, row.id)) return { status: 'valid', intent, key };
  }
  return { status: 'invalid' };
}

/**
 * Gate 2C-1: the exact EXAM_FALLBACK identity a legal fallback container must
 * carry. Only the full canonical value bound to the row's own id passes.
 */
function readExamFallbackIdentity(row: { id: string; generationKey?: string | null }): string | null {
  const key = row.generationKey;
  if (typeof key !== 'string') return null;
  return key === `${SEVEN_DAY_GENERATION_PREFIX}:EXAM_FALLBACK:${row.id}` ? key : null;
}

type StudyPlanWithTasks = Prisma.StudyPlanGetPayload<{
  include: { tasks: true };
}>;

@Injectable()
export class OnboardingPlanRepository {
  constructor(private readonly prisma: PrismaService) {}

  get enabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  async load() {
    const profiles = new Map<string, OnboardingProfileState>();
    const plans = new Map<string, SevenDayPlanState>();
    if (!this.enabled) return { profiles, plans };

    const users = await this.prisma.user.findMany({
      where: { onboardingCompletedAt: { not: null } },
    });
    for (const user of users) {
      if (user.targetScore == null || user.currentScore == null || user.remainingDays == null || user.dailyHours == null || !user.weakestSubject) continue;
      profiles.set(user.id, {
        examYear: user.examYear ?? undefined,
        targetScore: user.targetScore,
        currentScore: user.currentScore,
        remainingDays: user.remainingDays,
        dailyHours: user.dailyHours,
        weakestSubject: user.weakestSubject as Subject,
        completedAt: user.onboardingCompletedAt!.toISOString(),
      });
    }

    const rows = await this.prisma.studyPlan.findMany({
      where: { status: 'ACTIVE', source: null },
      include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
      orderBy: { createdAt: 'desc' },
    });
    for (const row of rows) {
      if (plans.has(row.userId)) continue;
      plans.set(row.userId, this.mapPlan(row));
    }
    return { profiles, plans };
  }

  async saveOnboarding(
    userId: string,
    profile: OnboardingProfileState,
    plan: SevenDayPlanState,
    options: OnboardingCommitOptions = {},
  ): Promise<PlanCommitResult> {
    if (!this.enabled) {
      return { plan, reviewSummaryUpdates: [] };
    }
    return this.prisma.$transaction(async (tx) => {
      await this.acquireUserLock(tx, userId);
      const activePlans = await this.readActiveCandidates(tx, userId);
      const authorization = await this.assertReplaceableCandidates(
        tx, userId, activePlans, options.expectedPlanId, 'ONBOARDING',
      );

      if (options.writeDiagnostic) await options.writeDiagnostic(tx);

      await tx.user.update({
        where: { id: userId },
        data: {
          examYear: profile.examYear,
          onboardingCompletedAt: new Date(profile.completedAt),
        },
      });
      await tx.user.updateMany({
        where: { id: userId, trialStatus: TrialStatus.INVITED },
        data: { trialStatus: TrialStatus.ACTIVE },
      });
      if (authorization.candidate) {
        const verifiedKey = authorization.verifiedGenerationKey;
        if (!verifiedKey) throw onboardingConflict('missing verified generation identity');
        const archived = await tx.studyPlan.updateMany({
          // GD-08: five-field exact condition on the row verified in this lock.
          where: {
            id: authorization.candidate.id,
            userId,
            status: 'ACTIVE',
            source: null,
            generationKey: verifiedKey,
          },
          data: { status: 'ARCHIVED' },
        });
        if (archived.count !== 1) throw onboardingConflict('conditional archive count mismatch');
      }
      return this.createReplacementPlan(tx, userId, plan, authorization, 'ONBOARDING');
    });
  }

  /**
   * A0.2a: seven-day rollover replaces ONLY the verified, still-expired
   * expected main plan. It never writes onboarding/diagnostic/user fields.
   */
  async rolloverSevenDayPlan(userId: string, input: SevenDayRolloverInput): Promise<PlanCommitResult> {
    if (!this.enabled) return { plan: input.plan, reviewSummaryUpdates: [] };
    return this.prisma.$transaction(async (tx) => {
      await this.acquireUserLock(tx, userId);
      const activePlans = await this.readActiveCandidates(tx, userId);
      const authorization = await this.assertReplaceableCandidates(
        tx, userId, activePlans, input.expectedPlanId, 'ROLLOVER',
      );
      const candidate = authorization.candidate;
      if (!candidate) throw onboardingConflict('expected plan disappeared');
      if (!input.expectedTasks) throw onboardingConflict('carry-over snapshot is missing');
      this.assertTaskSnapshot(candidate.tasks, input.expectedTasks);
      const expectedReviewIds = new Set(input.expectedReviewTaskIds ?? []);
      if (expectedReviewIds.size !== authorization.verifiedReviewTaskIds.size
        || [...expectedReviewIds].some((id) => !authorization.verifiedReviewTaskIds.has(id))) {
        throw onboardingConflict('review evidence set changed');
      }
      const latest = candidate.tasks.reduce((max, task) => (task.scheduledDate > max ? task.scheduledDate : max), '');
      if (latest >= input.asOfDate) throw onboardingConflict('plan window is no longer expired');

      const verifiedKey = authorization.verifiedGenerationKey;
      if (!verifiedKey) throw onboardingConflict('missing verified generation identity');
      const archived = await tx.studyPlan.updateMany({
        // GD-08: five-field exact condition on the row verified in this lock.
        where: {
          id: candidate.id,
          userId,
          status: 'ACTIVE',
          source: null,
          generationKey: verifiedKey,
        },
        data: { status: 'ARCHIVED' },
      });
      if (archived.count !== 1) throw onboardingConflict('conditional archive count mismatch');
      return this.createReplacementPlan(tx, userId, input.plan, authorization, 'ROLLOVER');
    });
  }

  private static readonly SNAPSHOT_FIELDS: ReadonlyArray<keyof ScheduledStudyTaskState> = [
    'id', 'knowledgePointId', 'subject', 'chapter', 'title', 'mode', 'minutes', 'questionCount',
    'scheduledDate', 'priority', 'reason', 'nextAction', 'status', 'postponeCount',
    'startedAt', 'nextAvailableAt', 'completedAt',
  ];

  private assertTaskSnapshot(current: StudyPlanWithTasks['tasks'], expected: ScheduledStudyTaskState[]) {
    if (!Array.isArray(expected) || expected.length !== current.length) {
      throw onboardingConflict('carry-over snapshot is stale');
    }
    const byId = new Map(current.map((task) => [task.id, this.mapTask(task)]));
    const seen = new Set<string>();
    for (const fact of expected) {
      if (!fact || typeof fact.id !== 'string' || seen.has(fact.id)) {
        throw onboardingConflict('carry-over snapshot contains duplicate ids');
      }
      seen.add(fact.id);
      const now = byId.get(fact.id);
      if (!now) throw onboardingConflict('carry-over snapshot is stale');
      for (const field of OnboardingPlanRepository.SNAPSHOT_FIELDS) {
        if (String(now[field] ?? '') !== String((fact as unknown as Record<string, unknown>)[field as string] ?? '')) {
          throw onboardingConflict(`carry-over snapshot field changed: ${String(field)}`);
        }
      }
    }
  }

  private async acquireUserLock(tx: Prisma.TransactionClient, userId: string) {
    try {
      // Bounded local lock wait, before the first protected read.
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${'3000ms'}, true)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
    } catch (error) {
      if (isLockContentionError(error)) {
        throw new ServiceUnavailableException('PLAN_LOCK_CONTENTION');
      }
      throw error;
    }
  }

  private async readActiveCandidates(tx: Prisma.TransactionClient, userId: string) {
    // Complete ACTIVE candidate set (all sources) — never pre-filtered to
    // source=null, so a foreign plan can never be hidden from the check.
    return tx.studyPlan.findMany({
      where: { userId, status: 'ACTIVE' },
      include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async assertReplaceableCandidates(
    tx: Prisma.TransactionClient,
    userId: string,
    candidates: StudyPlanWithTasks[],
    expectedPlanId: string | null | undefined,
    intent: 'ONBOARDING' | 'ROLLOVER',
  ): Promise<{
    candidate: StudyPlanWithTasks | null;
    verifiedReviewTaskIds: Set<string>;
    relatedReviewPlans: Array<{ id: string; sessionId: string; days: Array<Record<string, unknown>> }>;
    completeFallback: boolean;
    /** The exact old identity proven inside this lock (null when no candidate). */
    verifiedGenerationKey: string | null;
  }> {
    if (!Array.isArray(candidates)) throw onboardingConflict('candidates were not read');
    const empty = {
      candidate: null,
      verifiedReviewTaskIds: new Set<string>(),
      relatedReviewPlans: [],
      completeFallback: false,
      verifiedGenerationKey: null,
    };
    if (candidates.length === 0) {
      if (intent === 'ROLLOVER') throw onboardingConflict('expected plan disappeared');
      if (expectedPlanId !== undefined && expectedPlanId !== null) throw onboardingConflict('expected plan disappeared');
      return empty;
    }
    if (candidates.length !== 1) throw onboardingConflict('multiple ACTIVE plans; cannot choose');
    const candidate = candidates[0]!;
    if (candidate.userId !== userId) throw onboardingConflict('candidate owner mismatch');
    if (candidate.source !== null) throw onboardingConflict(`foreign source ${String(candidate.source)}`);
    // GD-03/07: an invalid non-null key is rejected here (same priority as
    // before). A missing key is only rejected after every existing specific
    // check had its chance, so historical rows keep their precise reasons
    // (missing target/profile, task ownership, Action binding...).
    const identity = readSevenDayIdentity(candidate);
    // Gate 2C-1: an EXAM_FALLBACK row may only be considered by the
    // first-onboarding takeover path (never by rollover). Any other non-null
    // unknown key keeps the historical rejection.
    const fallbackKey = identity.status === 'invalid' && intent === 'ONBOARDING'
      ? readExamFallbackIdentity(candidate)
      : null;
    if (identity.status === 'invalid' && !fallbackKey) {
      throw onboardingConflict('generation identity is not a recognized seven-day key');
    }
    if (candidate.status !== 'ACTIVE') throw onboardingConflict('candidate is not ACTIVE');
    if (expectedPlanId !== undefined && expectedPlanId !== null && candidate.id !== expectedPlanId) {
      throw onboardingConflict('expected plan changed');
    }
    const taskIds = candidate.tasks.map((task) => task.id);
    if (new Set(taskIds).size !== taskIds.length) throw onboardingConflict('duplicate task identity');
    if (candidate.tasks.some((task) => task.planId !== candidate.id)) throw onboardingConflict('task ownership mismatch');
    if (taskIds.length > 0) {
      // A task bound to a RecommendationAction belongs to another lifecycle.
      const bound = await tx.recommendationAction.findMany({
        where: { studyTaskId: { in: taskIds } },
        select: { id: true },
      });
      if (Array.isArray(bound) && bound.length > 0) throw onboardingConflict('candidate tasks are bound to Actions');
    }

    // Combine request intent with PERSISTED evidence read inside the lock.
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw onboardingConflict('user row missing');
    const persistedProfile = user.onboardingCompletedAt != null
      && user.targetScore != null && user.currentScore != null
      && user.remainingDays != null && user.dailyHours != null && user.weakestSubject != null;
    const reviewAuthorization = await this.authorizeReviewTasks(tx, userId, candidate);

    const profileMatches = persistedProfile
      && candidate.targetScore === user.targetScore
      && candidate.remainingDays === user.remainingDays
      && candidate.dailyHours === user.dailyHours;
    if (persistedProfile && !profileMatches) {
      throw onboardingConflict('candidate does not match the persisted onboarding profile');
    }
    const hasExpectedTarget = typeof expectedPlanId === 'string' && expectedPlanId.length > 0;

    if (intent === 'ROLLOVER') {
      if (!profileMatches) throw onboardingConflict('rollover requires a matching persisted onboarding profile');
    } else if (fallbackKey) {
      // First-onboarding takeover exception (Gate 2C-1). Only a unique, legal
      // EXAM_FALLBACK container with complete three-day evidence may take over,
      // and only for a user whose persisted state proves onboarding is pending.
      if (persistedProfile) {
        throw onboardingConflict('fallback takeover requires a user who has not completed onboarding');
      }
      if (!reviewAuthorization.completeFallback) {
        throw onboardingConflict('the fallback plan has no complete three-day review evidence');
      }
      // An explicit, different target was already rejected above; a cold cache
      // is allowed because the unique trusted fallback is proven inside the lock.
    } else {
      // Owner decision (方案 A / PLAN_IDENTITY_AMBIGUOUS): container identity
      // must be independently provable. A complete three-day review set, a
      // completed session or the summary cannot authorize replacing an
      // unproven/unknown container. Only an explicit target backed by the
      // persisted onboarding profile may replace the verified main plan.
      if (!hasExpectedTarget) {
        throw onboardingConflict('no explicit target for the existing main plan');
      }
      if (!profileMatches) {
        throw onboardingConflict('candidate has no independently verifiable onboarding identity');
      }
    }
    if (identity.status !== 'valid' && !fallbackKey) {
      // GD-06: a key-less historical row is never replaceable or rollable.
      throw onboardingConflict('historical plan has no verifiable seven-day identity');
    }
    return {
      candidate,
      verifiedReviewTaskIds: reviewAuthorization.verifiedReviewTaskIds,
      relatedReviewPlans: reviewAuthorization.relatedReviewPlans,
      completeFallback: reviewAuthorization.completeFallback,
      verifiedGenerationKey: fallbackKey ?? (identity.status === 'valid' ? identity.key : null),
    };
  }

  /**
   * Verifies review evidence inside the lock. A review task is confirmed only
   * when an ExamReviewPlan owned by this user lists its deterministic
   * postExamTaskId(sessionId, dayIndex) and the session is a completed paper
   * of the same user. Any review-like task without such proof rejects the
   * whole operation (never silently dropped or carried as an ordinary task).
   */
  private async authorizeReviewTasks(
    tx: Prisma.TransactionClient,
    userId: string,
    candidate: StudyPlanWithTasks,
  ): Promise<{
    verifiedReviewTaskIds: Set<string>;
    relatedReviewPlans: Array<{ id: string; sessionId: string; days: Array<Record<string, unknown>> }>;
    completeFallback: boolean;
  }> {
    const candidateIds = new Set(candidate.tasks.map((task) => task.id));
    const all = await tx.examReviewPlan.findMany({ where: { userId } });
    // Relevance is decided ONLY by the actual taskId intersection with the
    // candidate. Unrelated malformed history must not block this write.
    const relatedRaw = (all ?? []).filter((plan) => Array.isArray(plan.days)
      && plan.days.some((day: unknown) => day && typeof day === 'object'
        && typeof (day as Record<string, unknown>).taskId === 'string'
        && candidateIds.has((day as Record<string, unknown>).taskId as string)));
    const confirmed = new Set<string>();
    const relatedReviewPlans: Array<{ id: string; sessionId: string; days: Array<Record<string, unknown>> }> = [];
    const sessionVerdicts = new Map<string, boolean>();
    for (const plan of relatedRaw) {
      if (plan.userId !== userId) throw onboardingConflict('review summary owner mismatch');
      const days = plan.days;
      if (!Array.isArray(days)) throw onboardingConflict('review summary days malformed');
      const seenDayIndexes = new Set<number>();
      const normalized: Array<Record<string, unknown>> = [];
      for (const raw of days) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw onboardingConflict('review day entry is not a valid object');
        }
        const day = raw as Record<string, unknown>;
        const dayIndex = day.dayIndex;
        if (typeof dayIndex !== 'number' || !Number.isInteger(dayIndex) || dayIndex < 1 || dayIndex > 3) {
          throw onboardingConflict('review dayIndex must be an explicit integer 1..3');
        }
        if (typeof day.taskId !== 'string' || day.taskId.length === 0) {
          throw onboardingConflict('review taskId missing');
        }
        if (postExamTaskId(plan.sessionId, dayIndex) !== day.taskId) {
          throw onboardingConflict('review task id does not match its deterministic contract');
        }
        if (seenDayIndexes.has(dayIndex)) throw onboardingConflict('duplicate review dayIndex in one session');
        if (normalized.some((entry) => entry.taskId === day.taskId)) {
          throw onboardingConflict('duplicate review task id in one session');
        }
        seenDayIndexes.add(dayIndex);
        let valid = sessionVerdicts.get(plan.sessionId);
        if (valid === undefined) {
          const session = await tx.learningSession.findUnique({
            where: { id: plan.sessionId },
            select: { userId: true, type: true, completed: true },
          });
          valid = Boolean(session && session.userId === userId && session.type === 'paper' && session.completed === true);
          sessionVerdicts.set(plan.sessionId, valid);
        }
        if (!valid) throw onboardingConflict('review session is not a completed paper of this user');
        normalized.push(day);
        if (candidateIds.has(day.taskId)) confirmed.add(day.taskId);
      }
      relatedReviewPlans.push({ id: plan.id, sessionId: plan.sessionId, days: normalized });
    }
    let completeFallback = false;
    for (const plan of relatedReviewPlans) {
      if (plan.days.length !== 3) continue;
      const indexes = new Set(plan.days.map((day) => day.dayIndex as number));
      const hasAllDays = indexes.has(1) && indexes.has(2) && indexes.has(3);
      const allPresent = plan.days.every((day) => candidateIds.has(day.taskId as string));
      if (hasAllDays && allPresent) completeFallback = true;
    }
    const verifiedReviewTaskIds = new Set<string>();
    for (const task of candidate.tasks) {
      const reviewLike = task.mode === '考后复盘' || task.id.startsWith('exam-review-');
      if (!reviewLike) continue;
      if (!confirmed.has(task.id)) throw onboardingConflict('review-like task has no confirmed evidence');
      verifiedReviewTaskIds.add(task.id);
    }
    return { verifiedReviewTaskIds, relatedReviewPlans, completeFallback };
  }
  /**
   * Creates the replacement plan and migrates only the review tasks whose
   * evidence was verified inside the lock (same transaction, same data).
   */
  private async createReplacementPlan(
    tx: Prisma.TransactionClient,
    userId: string,
    plan: SevenDayPlanState,
    authorization: {
      candidate: StudyPlanWithTasks | null;
      verifiedReviewTaskIds: Set<string>;
      relatedReviewPlans: Array<{ id: string; sessionId: string; days: Array<Record<string, unknown>> }>;
      completeFallback: boolean;
      verifiedGenerationKey: string | null;
    },
    intent: SevenDayGenerationIntent,
  ): Promise<PlanCommitResult> {
    const candidate = authorization.candidate;
    const verifiedReviewIds = authorization.verifiedReviewTaskIds;
    const reviewTasks = (candidate?.tasks ?? [])
      .filter((task) => task.status !== 'completed' && verifiedReviewIds.has(task.id))
      .map((task) => this.mapTask(task));
    const reviewTaskIds = new Set(reviewTasks.map((task) => task.id));
    const mergedTasks = mergePostExamTasks(plan.tasks, reviewTasks);
    const mergedReviewTasks = mergedTasks.filter((task) => reviewTaskIds.has(task.id));
    const sourcePlanId = candidate?.id;

    const created = await tx.studyPlan.create({
      data: {
        id: plan.id,
        userId,
        phase: plan.phase,
        targetScore: plan.targetScore,
        remainingDays: plan.remainingDays,
        dailyHours: plan.dailyHours,
        checkpoint: plan.checkpoint,
        // GD-01/04: identity is authored here, at real creation time, and bound
        // to the exact row id; never derived from client input, cache or dates.
        generationKey: sevenDayGenerationKey(intent, plan.id),
        // GD-02: source stays null; the read path keeps its existing shape.
        source: null,
        tasks: {
          create: mergedTasks
            .filter((task) => !reviewTaskIds.has(task.id))
            .map((task) => this.taskData(task)),
        },
      },
      select: { id: true },
    });

    for (const task of mergedReviewTasks) {
      const moved = await tx.studyTask.updateMany({
        where: { id: task.id, planId: sourcePlanId, status: { not: 'completed' } },
        data: { planId: created.id, scheduledDate: task.scheduledDate },
      });
      if (moved.count !== 1) throw onboardingConflict('review task migration count mismatch');
    }

    const reviewDatesByTaskId = new Map(mergedReviewTasks.map((task) => [task.id, task.scheduledDate]));
    const reviewSummaryUpdates: PlanCommitResult['reviewSummaryUpdates'] = [];
    if (reviewDatesByTaskId.size > 0) {
      // R1-03: only the summaries already verified/authorized in this same
      // transaction; no second full scan and no unchecked same-name ids.
      for (const reviewPlan of authorization.relatedReviewPlans) {
        const days = reviewPlan.days;
        let changed = false;
        const synchronizedDays = days.map((day) => {
          const taskId = typeof day.taskId === 'string' ? day.taskId : '';
          const date = reviewDatesByTaskId.get(taskId);
          if (!date || day.date === date) return day;
          changed = true;
          return { ...day, date };
        });
        if (changed) {
          await tx.examReviewPlan.update({
            where: { id: reviewPlan.id },
            data: { days: synchronizedDays as Prisma.InputJsonValue },
          });
          reviewSummaryUpdates.push({ sessionId: reviewPlan.sessionId, days: synchronizedDays });
        }
      }
    }

    const persisted = await tx.studyPlan.findUniqueOrThrow({
      where: { id: created.id },
      include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
    });
    return {
      plan: {
        ...this.mapPlan(persisted),
        ...(plan.recoveredFromGap ? { recoveredFromGap: plan.recoveredFromGap } : {}),
        ...(plan.weeklyAdjustment ? { weeklyAdjustment: plan.weeklyAdjustment } : {}),
      },
      reviewSummaryUpdates,
    };
  }
  async postponeTask(userId: string, taskId: string) {
    if (!this.enabled) return null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const plan = await tx.studyPlan.findFirst({
        where: { userId, status: 'ACTIVE', tasks: { some: { id: taskId } } },
        include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
        orderBy: { createdAt: 'desc' },
      });
      const task = plan?.tasks.find((item) => item.id === taskId);
      if (!plan || !task) return null;
      if (task.status === 'completed') throw new BadRequestException('Completed task cannot be postponed');

      const targetDate = nearestAvailableStudyDate(plan.tasks, task.scheduledDate);
      const nextAvailableAt = new Date(`${targetDate}T00:00:00.000Z`);
      const updated = await tx.studyTask.update({
        where: { id: task.id },
        data: {
          status: 'postponed',
          postponeCount: task.postponeCount + 1,
          scheduledDate: targetDate,
          nextAvailableAt,
        },
      });
      return this.mapTask(updated);
    });
  }

  async rescheduleTask(userId: string, taskId: string, scheduledDate: string) {
    if (!this.enabled) return null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const task = await tx.studyTask.findFirst({
        where: { id: taskId, plan: { userId, status: 'ACTIVE' } },
      });
      if (!task) return null;
      if (task.status === 'completed') throw new BadRequestException('Completed task cannot be rescheduled');
      const updated = await tx.studyTask.update({
        where: { id: task.id },
        data: { scheduledDate, status: 'pending', nextAvailableAt: null },
      });
      return this.mapTask(updated);
    });
  }

  async rebalanceTasks(userId: string, adjustments: TaskRebalanceAdjustment[]) {
    if (!this.enabled) return null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const plan = await tx.studyPlan.findFirst({
        where: { userId, status: 'ACTIVE' },
        include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
        orderBy: { createdAt: 'desc' },
      });
      if (!plan) return null;
      const byId = new Map(adjustments.map((item) => [item.id, item]));
      const updated = await Promise.all(
        plan.tasks
          .filter((task) => byId.has(task.id))
          .map((task) => {
            const adjustment = byId.get(task.id)!;
            return tx.studyTask.update({
              where: { id: task.id },
              data: {
                ...(adjustment.questionCount != null ? { questionCount: adjustment.questionCount } : {}),
                ...(adjustment.minutes != null ? { minutes: adjustment.minutes } : {}),
                ...(adjustment.status === 'postponed'
                  ? {
                      status: 'postponed',
                      postponeCount: task.postponeCount + 1,
                      scheduledDate: adjustment.scheduledDate ?? task.scheduledDate,
                      nextAvailableAt: adjustment.nextAvailableAt ?? task.nextAvailableAt,
                    }
                  : {}),
              },
            });
          }),
      );
      return updated.map((task) => this.mapTask(task));
    });
  }

  async startTask(userId: string, taskId: string, startedAt: string) {
    if (!this.enabled) return null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const task = await tx.studyTask.findFirst({
        where: { id: taskId, plan: { userId, status: 'ACTIVE' } },
      });
      if (!task) return null;
      if (task.status === 'completed') throw new BadRequestException('Completed task cannot be started again');
      const updated = await tx.studyTask.update({
        where: { id: task.id },
        data: {
          status: 'in_progress',
          startedAt: task.startedAt ?? new Date(startedAt),
          nextAvailableAt: null,
        },
      });
      return this.mapTask(updated);
    });
  }

  async completeTask(
    userId: string,
    taskId: string,
    completedAt: string,
    adjustment: FutureTaskAdjustment,
  ): Promise<CompletedTaskMutation | null> {
    if (!this.enabled) return null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      let plan = await tx.studyPlan.findFirst({
        where: { userId, source: null, status: 'ACTIVE' },
        include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
        orderBy: { createdAt: 'desc' },
      });
      // Legacy exam reviews could be written to a recommendation plan.
      if (taskId.startsWith('exam-review-') && !plan?.tasks.some(item => item.id === taskId)) {
        plan = await tx.studyPlan.findFirst({
          where: {
            userId, source: 'score-center', status: 'ACTIVE',
            tasks: { some: { id: taskId, mode: '考后复盘' } },
          },
          include: { tasks: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } },
        });
      }
      const task = plan?.tasks.find((item) => item.id === taskId);
      if (!plan || !task) return null;
      if (task.status === 'completed') {
        throw new BadRequestException(`Study task ${taskId} has already been completed`);
      }
      const completed = await tx.studyTask.update({
        where: { id: task.id },
        data: {
          status: 'completed',
          completedAt: new Date(completedAt),
          nextAvailableAt: null,
          completed: true,
        },
      });

      const future = plan.tasks
        .filter((item) =>
          item.knowledgePointId === task.knowledgePointId
          && item.scheduledDate > task.scheduledDate
          && item.status !== 'completed'
          && item.mode !== '考后复盘'
          && !item.id.startsWith('exam-review-'),
        )
        .sort((left, right) => left.scheduledDate.localeCompare(right.scheduledDate) || left.id.localeCompare(right.id))[0];
      const updatedFuture = future
        ? await tx.studyTask.update({
          where: { id: future.id },
          data: {
            questionCount: adjustment.questionCount,
            mode: adjustment.intensity === 'increase'
              ? '进阶训练'
              : adjustment.intensity === 'decrease'
                ? '概念复盘'
                : future.mode,
            reason: adjustment.reason,
            nextAction: adjustment.nextAction,
          },
        })
        : null;

      return {
        task: this.mapTask(completed),
        futureTask: updatedFuture ? this.mapTask(updatedFuture) : null,
      };
    });
  }

  private mapTask(task: Prisma.StudyTaskGetPayload<object>): ScheduledStudyTaskState {
    return {
      id: task.id,
      knowledgePointId: task.knowledgePointId,
      subject: task.subject as Subject,
      chapter: task.chapter,
      title: task.title,
      mode: task.mode,
      minutes: task.minutes,
      questionCount: task.questionCount,
      scheduledDate: task.scheduledDate,
      priority: task.priority as ScheduledStudyTaskState['priority'],
      reason: task.reason,
      nextAction: task.nextAction,
      status: task.status as ScheduledTaskStatus,
      postponeCount: task.postponeCount,
      startedAt: task.startedAt?.toISOString(),
      nextAvailableAt: task.nextAvailableAt?.toISOString(),
      completedAt: task.completedAt?.toISOString(),
    };
  }

  private mapPlan(plan: StudyPlanWithTasks): SevenDayPlanState {
    return {
      id: plan.id,
      userId: plan.userId,
      phase: plan.phase,
      targetScore: plan.targetScore,
      remainingDays: plan.remainingDays,
      dailyHours: plan.dailyHours,
      checkpoint: plan.checkpoint,
      startDate: plan.tasks[0]?.scheduledDate ?? plan.createdAt.toISOString().slice(0, 10),
      tasks: plan.tasks.map((task) => this.mapTask(task)),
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

function nextStudyDate(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

/** A0.2a safe domain conflict (HTTP 409 through the existing Nest filter). */
function onboardingConflict(reason: string): never {
  throw new ConflictException(`ONBOARDING_PLAN_CONFLICT: ${reason}`);
}

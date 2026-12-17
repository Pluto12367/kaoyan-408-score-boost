import { Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrescriptionTaskEnrichment, PriorityReasonCode, RecommendationInput } from '@kaoyan408/shared';
import {
  calculatePriority,
  enrichTaskDraftWithPrescription,
  filterEvidencedReasonCodes,
  INSUFFICIENT_REASON_NOTE,
  REASON_LABELS,
  resolveDaysToExamNumber,
  runRecommendation,
} from '@kaoyan408/shared';
import { PrismaService } from '../prisma/prisma.service';
import { todayKey } from './study-date';
import {
  archiveScoreCenterPlans,
  createScoreCenterPlan,
  loadEvidenceNodes,
  loadKnowledgeRelations,
  loadLatestFrequencySnapshots,
  loadMasteries,
  neutralMastery,
} from '../score-center/repository';
import { toLegacyStudyTaskIdentity } from './practice-set-recommendation.adapter';
import { RecommendationActionAdapterService } from './recommendation-action-adapter.service';
import { StudyPlanRepository } from './study-plan.repository';
import { TrainingPrescriptionService } from './training-prescription.service';
import {
  PLAN_ACTIVE_STATUS,
  PlanWriteGuardError,
  acquirePlanWriteLock,
  assertPlanOwnership,
  buildPlanWriteIntent,
  isPlanWriteGuardError,
  requireReliableGenerationIdentity,
  resolvePlanSourceForWrite,
} from './plan-write-guard';

// Sprint 3.2：Daily Plan Integration。
// 职责边界（契约见 docs/sprint3-recommendation-contract.md）：
// - 组装 RecommendationInput（学生事实 ← UserKnowledgeMastery/User/ReviewSchedule；
//   内容事实 ← loadEvidenceNodes/loadLatestFrequencySnapshots/loadKnowledgeRelations）
// - 调用 shared runRecommendation（禁止自行实现 priority/classifyAction/composeDailyPlan）
// - TASK_DRAFT → StudyPlan/StudyTask 持久化（归档+重建事务，与 legacy 逐字段一致）
// 依赖方向：ScoreCenterService / StudyService → 本服务 → shared 引擎；本服务不依赖 StudyService。

const MODEL_VERSION = 'score-center-v1';

/**
 * G1.1 — the `reason` column is a STUDENT-FACING string (it is rendered verbatim
 * by TodayMission / TodayPlan / DailyBrief / TodayLearningRoute). It used to be
 * `draft.reasonCodes.join('、')`, which leaked raw engine codes such as
 * `LOW_MASTERY、REPEATED_WRONG`, and fell back to the machine token
 * `recommendation:${action}` when the list was empty.
 *
 * G1 Release Hardening (owner decision A1, EVIDENCED_REASON-only): the string is
 * built from EVIDENCED reasons alone. A reason is evidence only when the system
 * observed it about this student; exam-frequency and trend statistics are real
 * facts about the exam but not about the student, so they may drive the ranking
 * and must not be presented as the reason. With no evidenced reason the string
 * says exactly that instead of borrowing credibility from a statistic.
 *
 * `reasonCodes` remains the machine-readable field on the same payload and keeps
 * every code, so nothing is lost downstream.
 */
function studentReasonText(reasonCodes: readonly string[] | null | undefined): string {
  const evidenced = filterEvidencedReasonCodes(reasonCodes as PriorityReasonCode[] | null | undefined);
  const labels = evidenced
    .map((code) => REASON_LABELS[code as keyof typeof REASON_LABELS] ?? null)
    .filter((label): label is string => Boolean(label));
  const unique = [...new Set(labels)];
  if (unique.length === 0) {
    return INSUFFICIENT_REASON_NOTE;
  }
  return unique.join('；');
}

export interface DailyPlanGenerationInput {
  /**
   * S1-I0 (INV-3 / API-5): OPTIONAL and IGNORED for timeline resolution. The
   * canonical exam timeline is the student's `User.examDate`, resolved
   * server-side; this field is retained only as a compatibility carrier for the
   * plan row, never as a source of truth.
   */
  targetExamDate?: Date;
  availableMinutes: 30 | 60 | 120 | 180;
  scheduledDate?: string;
  generationKey?: string;
  source?: string | null;
  version?: string | null;
}

// 学生目标事实（来自 User 行，字段名对齐 schema：stage ← studyStage）
interface UserGoalFacts {
  targetScore: number | null;
  currentScore: number | null;
  /** S1-I0: the canonical exam timeline fact. */
  examDate: Date | null;
  remainingDays: number | null;
  dailyHours: number | null;
  stage: string | null;
}

const ACTION_LABELS: Record<string, string> = {
  LEARN: '新学',
  REVIEW: '复习',
  PRACTICE: '练习',
  WRONG_QUESTION: '错题重做',
  MOCK: '模拟测试',
};

function priorityLabel(score: number): string {
  if (score >= 70) return '高';
  if (score >= 45) return '中';
  return '低';
}

function clampDifficulty(value: number): 1 | 2 | 3 | 4 | 5 {
  return Math.min(5, Math.max(1, Math.round(value))) as 1 | 2 | 3 | 4 | 5;
}

function startOfDay(date: Date): Date {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
}

function startOfUtcDay(date: Date): Date {
  const value = new Date(date);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}

@Injectable()
export class RecommendationService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly actionAdapter?: RecommendationActionAdapterService,
    @Optional() private readonly studyPlanRepository?: StudyPlanRepository,
    /**
     * LEARNING-LOOP-001 B2-b：处方富化来源。**追加在末尾且 @Optional** —— 大量测试
     * 用位置参数构造本服务，中部插参会整体错位（AGENTS.md 构造器注入规则）。
     */
    @Optional() private readonly trainingPrescription?: TrainingPrescriptionService,
  ) {}

  /**
   * LEARNING-LOOP-001 B2-b — 把处方转成富化事实。
   *
   * 处方不可用 / 未启用 / 没有目标节点 → 返回 null（不富化）。这里**不做任何替代
   * 计算**：题量与用时只能来自处方自身，缺失即不富化（RULE-06）。
   */
  private async resolvePrescriptionEnrichment(
    userId: string,
  ): Promise<PrescriptionTaskEnrichment | null> {
    if (!this.trainingPrescription?.enabled) return null;
    try {
      const prescription = await this.trainingPrescription.getTrainingPrescription(userId);
      if (!prescription.storeAvailable || !prescription.target) return null;
      return {
        targetNodeId: prescription.target.nodeId,
        steps: prescription.ladder.map((step) => ({
          stage: step.stage,
          status: step.status,
          questionCount: step.questionCount,
          minutes: step.minutes,
        })),
      };
    } catch {
      // 处方是**富化**而非必需输入：读取失败时保持计划生成可用，不因副作用失败。
      return null;
    }
  }

  /**
   * 组装契约输入并运行引擎（不持久化）。Sprint 3.3/3.4 的复用入口。
   * 候选宇宙与 legacy generateDailyPlan 一致：仅纳入有最新考频快照的活跃原子节点。
   */
  async runRecommendationForUser(
    userId: string,
    options: { availableMinutes: 30 | 60 | 120 | 180; targetExamDate?: Date; now?: Date } = { availableMinutes: 60 },
  ): Promise<{
    result: ReturnType<typeof runRecommendation>;
    nodeById: Map<string, { id: string; name: string; subject: string; importance: number; difficulty: number }>;
    breakdownByNode: Map<string, Record<string, number>>;
    accuracyRateByNode: Record<string, number>;
    /** 百分比 0..100；`null` = 尚无客观作答证据（RULE-06，不得折算成 55 或 0）。 */
    overallAccuracyRate: number | null;
    user: UserGoalFacts | null;
    daysToExam: number;
  }> {
    const now = options.now ?? new Date();
    const [user, nodes, snapshots, masteries, relations] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId } }),
      loadEvidenceNodes(this.prisma),
      loadLatestFrequencySnapshots(this.prisma),
      loadMasteries(this.prisma, userId),
      loadKnowledgeRelations(this.prisma),
    ]);

    const snapshotByNode = new Map(snapshots.map((snapshot) => [snapshot.knowledgeNodeId, snapshot]));
    const masteryByNode = new Map(masteries.map((mastery) => [mastery.knowledgeNodeId, mastery]));
    const nodeById = new Map(nodes.map((node) => [node.id, node]));

    // S1-I0 (INV-3): the exam timeline comes from ONE resolver. `examDate` is the
    // fact, `remainingDays` the legacy cache, and the fallback is applied here by
    // name rather than inline, so a default can never pass for a fact.
    // API-5: a caller-supplied `targetExamDate` is deliberately NOT used — the
    // canonical source is the student's own `examDate`, so no caller can inject a
    // different exam timeline into plan generation.
    const daysToExam = resolveDaysToExamNumber({
      examDate: user?.examDate ?? null,
      remainingDays: user?.remainingDays ?? null,
      now,
    });

    const prerequisites: Record<string, string[]> = {};
    for (const relation of relations) {
      const list = prerequisites[relation.fromId] ?? [];
      list.push(relation.toId);
      prerequisites[relation.fromId] = list;
    }

    // 候选宇宙：V11-M3 起不再静默排除无考频快照节点——按契约 §3 退化规则携带
    // 中性证据（频次 0、LOW 置信）进入候选，由引擎按薄弱度决定优先级；
    // 缺口本体由 GET /admin/data-quality 观测（B4）。
    const nodeStates = [];
    const evidence: Record<string, NonNullable<ReturnType<typeof buildEvidence>>> = {};
    const prerequisitesInUniverse: Record<string, string[]> = {};
    const prerequisiteMastery: Record<string, number> = {};

    for (const node of nodes) {
      const snapshot = snapshotByNode.get(node.id);
      const masteryRow = masteryByNode.get(node.id);
      const base = masteryRow
        ? {
            mastery: masteryRow.mastery,
            accuracy: masteryRow.accuracy,
            recentAccuracy: masteryRow.recentAccuracy,
            attempts: masteryRow.attempts,
            correctCount: masteryRow.correctCount,
            wrongCount: masteryRow.wrongCount,
          }
        : neutralMastery();
      nodeStates.push({
        knowledgeNodeId: node.id,
        ...base,
        retention: masteryRow?.retention ?? null,
        stabilityDays: masteryRow?.stabilityDays ?? null,
        lastReviewedAt: masteryRow?.lastReviewedAt?.toISOString() ?? null,
        pinned: masteryRow?.pinned ?? false,
      });
      evidence[node.id] = snapshot
        ? buildEvidence(node, snapshot)
        : neutralEvidence(node);
      const nodePrerequisites = (prerequisites[node.id] ?? []).filter((id) => nodeById.has(id));
      if (nodePrerequisites.length > 0) prerequisitesInUniverse[node.id] = nodePrerequisites;
    }
    for (const [nodeId, nodePrerequisites] of Object.entries(prerequisitesInUniverse)) {
      for (const prerequisiteId of nodePrerequisites) {
        const masteryValue = masteryByNode.get(prerequisiteId)?.mastery;
        if (masteryValue != null) prerequisiteMastery[prerequisiteId] = masteryValue;
      }
    }

    const input: RecommendationInput = {
      meta: { userId, now: now.toISOString(), generatedAt: now.toISOString() },
      student: {
        goal: {
          stage: user?.studyStage ?? null,
          targetScore: user?.targetScore ?? null,
          currentScore: user?.currentScore ?? null,
          remainingDays: user?.remainingDays ?? null,
          dailyHours: user?.dailyHours ?? null,
        },
        nodeStates,
        reviewSummary: await this.getReviewSummary(userId, now),
      },
      content: { evidence, prerequisites: prerequisitesInUniverse, prerequisiteMastery },
      config: { availableMinutes: options.availableMinutes, daysToExam },
    };

    const result = runRecommendation(input);
    // scoreBreakdown 持久化需要逐节点 breakdown（引擎 items 契约不含 breakdown，
    // 复用 calculatePriority 重算——同输入确定性成立）。
    const breakdownByNode = new Map<string, Record<string, number>>();
    for (const nodeState of nodeStates) {
      const nodeEvidence = evidence[nodeState.knowledgeNodeId];
      breakdownByNode.set(
        nodeState.knowledgeNodeId,
        calculatePriority(
          { ...nodeEvidence, knowledgePointId: nodeState.knowledgeNodeId },
          toUserKnowledgeState(nodeState),
          { daysToExam },
        ).breakdown,
      );
    }

    const accuracyRateByNode: Record<string, number> = {};
    for (const nodeState of nodeStates) {
      accuracyRateByNode[nodeState.knowledgeNodeId] = Math.round((nodeState.accuracy ?? 0) * 100);
    }
    const totalAttempts = nodeStates.reduce((sum, nodeState) => sum + nodeState.attempts, 0);
    const totalCorrect = nodeStates.reduce((sum, nodeState) => sum + nodeState.correctCount, 0);
    // RULE-06：无客观作答证据时是 null（未知）。此前这里伪造 55%，而 shared 引擎
    // 同期伪造 0%，adapter 又自带一份 `< 55` —— 同一事实三种说法。
    const overallAccuracyRate = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null;
    return { result, nodeById, breakdownByNode, accuracyRateByNode, overallAccuracyRate, user: user ? {
      targetScore: user.targetScore,
      currentScore: user.currentScore,
      // S1-I0 (INV-3): the canonical exam timeline FACT, resolved by the caller.
      examDate: user.examDate,
      remainingDays: user.remainingDays,
      dailyHours: user.dailyHours,
      stage: user.studyStage,
    } : null, daysToExam };
  }

  /**
   * Sprint 3.2：generateDailyPlan 的新计算路径。
   * 返回持久化后的 StudyPlan（含 tasks），响应 DTO 由调用方 toPlanDto 负责。
   */
  async generateDailyPlanFromState(
    userId: string,
    input: DailyPlanGenerationInput,
  ): Promise<PrismaValidationPlan> {
    const scheduledDate = input.scheduledDate ?? todayKey();
    // A0.1-R1 CR-02: the minimal write intent lives only on this call stack.
    // It is derived from the trusted server call (source + generation identity
    // + server-resolved date) — never persisted, never guessed from a client.
    const intent = buildPlanWriteIntent({
      userId,
      source: input.source,
      generationKey: input.generationKey,
      scheduledDate,
    });
    const { result, nodeById, breakdownByNode, user, daysToExam } = await this.runRecommendationForUser(userId, {
      availableMinutes: input.availableMinutes,
      targetExamDate: input.targetExamDate,
    });

    // S1-I0 (INV-3 / API-5): what gets persisted on the plan row is the CANONICAL
    // exam date — the student's own `examDate` — not whatever a caller passed in.
    // A student with no exam date persists `null`, which downstream code must read
    // as "unknown" rather than as a date.
    const canonicalExamDate = user?.examDate ?? null;

    // LEARNING-LOOP-001 B2-b（Owner 决策 A：只富化不新增）：处方目标节点**若已是**
    // 本次推荐候选，则用其阶梯中第一个可执行步修正题量与用时。不新增节点、不产生
    // 分数或理由码、不新增写入路径 —— 因此 `actionDrafts` 与任务的 1:1 绑定不变。
    const prescriptionEnrichment = await this.resolvePrescriptionEnrichment(userId);
    const taskDrafts = result.items
      .filter((item) => item.kind === 'TASK_DRAFT')
      .map((draft) => enrichTaskDraftWithPrescription(draft, prescriptionEnrichment));
    const enrichedTasks = taskDrafts.map((draft, index) => {
      const node = nodeById.get(draft.knowledgeNodeId);
      const canonicalIdentity = { knowledgeNodeId: draft.knowledgeNodeId };
      return {
        ...toLegacyStudyTaskIdentity(canonicalIdentity),
        subject: node?.subject ?? '',
        chapter: '',
        title: node?.name ?? draft.knowledgeNodeId,
        mode: ACTION_LABELS[draft.action] ?? draft.action,
        minutes: draft.estimatedMinutes,
        // 处方给出了阶梯题量就用它；否则退回按题型的既有默认值。
        questionCount: draft.questionCount ?? (draft.action === 'MOCK' ? 30 : 8),
        scheduledDate,
        priority: priorityLabel(draft.score),
        reason: studentReasonText(draft.reasonCodes),
        nextAction: ACTION_LABELS[draft.action] ?? draft.action,
        status: 'pending',
        priorityScore: draft.score,
        recommendationAction: draft.action,
        reasonCodes: draft.reasonCodes as unknown as Prisma.InputJsonValue,
        scoreBreakdown: (breakdownByNode.get(draft.knowledgeNodeId) ?? {}) as Prisma.InputJsonValue,
        generatedRank: index + 1,
      };
    });

    const useGenerationRepository = Boolean(
      intent.generationKey && this.studyPlanRepository && process.env.DATABASE_URL,
    );
    const expectedSource = intent.source;
    const actionDrafts = taskDrafts.map((draft) => ({
      userId,
      scheduledDate,
      generationKey: intent.generationKey,
      actionType: draft.action,
      targetType: 'KNOWLEDGE_NODE' as const,
      targetId: draft.knowledgeNodeId,
      reason: studentReasonText(draft.reasonCodes),
      evidenceRefs: [{
        kind: 'recommendation-result',
        id: `${userId}:${scheduledDate}`,
        knowledgeNodeId: draft.knowledgeNodeId,
      }],
    }));
    const actionCreationKeys = actionDrafts.map((draft) =>
      RecommendationActionAdapterService.resolveCreationKey(draft));

    const assertReusablePlan = (plan: unknown) => assertPlanOwnership(plan as Parameters<typeof assertPlanOwnership>[0], {
      userId,
      source: expectedSource,
      status: PLAN_ACTIVE_STATUS,
      ...(intent.generationKey ? { generationKey: intent.generationKey } : {}),
    });
    // A0.1-R2.1 CR-R2-01: a successful binding verification returns the exact
    // task rows it verified (re-read when the hit plan did not carry them).
    // The returned plan must include those real tasks; nothing is fabricated.
    const withVerifiedTasks = (
      plan: unknown,
      tasks: Array<Record<string, any>> | undefined,
    ): PrismaValidationPlan => (tasks === undefined
      ? plan as PrismaValidationPlan
      : { ...(plan as Record<string, unknown>), tasks } as unknown as PrismaValidationPlan);

    try {
      // A0.1: a larger timeout than Prisma's 5s default keeps the bounded lock
      // wait the only timeout a caller can observe (otherwise the transaction
      // client aborts with P2028 instead of the guard's 503).
      return await this.prisma.$transaction(async (tx) => {
        // A0.1: the per-user lifecycle lock is the FIRST protected read. Every
        // archive / create / bind below runs on this same transaction client.
        await acquirePlanWriteLock(tx, userId);

        if (useGenerationRepository) {
          requireReliableGenerationIdentity(intent.generationKey!, userId);
          const existingGenerationPlan = await this.studyPlanRepository!.findByGenerationKey(
            userId,
            intent.generationKey!,
            tx,
          );
          if (existingGenerationPlan) {
            // Idempotent reuse is legal only for a proven ACTIVE plan of this
            // user, this source and this generation identity — and only when
            // its persisted Action linkage is complete (CR-05).
            assertReusablePlan(existingGenerationPlan);
            let verifiedTasks: Array<Record<string, any>> | undefined;
            if (this.actionAdapter) {
              verifiedTasks = await this.actionAdapter.verifyGenerationPlanBinding(
                existingGenerationPlan as unknown as { id?: string; tasks?: Array<Record<string, any>> },
                userId,
                intent.generationKey!,
                tx,
              );
            }
            return withVerifiedTasks(existingGenerationPlan, verifiedTasks);
          }
        }

        const generationPlan = useGenerationRepository
          ? {
              userId,
              generationKey: intent.generationKey!,
              phase: 'score-center',
              targetScore: user?.targetScore ?? 115,
              remainingDays: user?.remainingDays ?? daysToExam,
              dailyHours: user?.dailyHours ?? 3.5,
              checkpoint: 'score-center',
              source: intent.source,
              modelVersion: input.version ?? MODEL_VERSION,
              targetExamDate: canonicalExamDate,
              availableMinutes: input.availableMinutes,
              stale: false,
              status: 'ACTIVE',
              tasks: enrichedTasks as unknown as Prisma.StudyTaskCreateWithoutPlanInput[],
            }
          : null;

        if (generationPlan && !this.actionAdapter) {
          await archiveScoreCenterPlans(tx, userId, intent);
          const plan = await this.studyPlanRepository!.createOrGetByGenerationKey(generationPlan, tx);
          assertReusablePlan(plan);
          return plan as PrismaValidationPlan;
        }

      // In-memory/demo mode intentionally retains the legacy plan writer. The
      // Action spine is a persisted compatibility path and must never assume a
      // Prisma delegate exists when DATABASE_URL is absent.
      if (!generationPlan && (!this.actionAdapter || !process.env.DATABASE_URL || taskDrafts.length === 0)) {
        // A0.1: the legacy writer may only persist score-center plans. A declared
        // foreign source (study agent) is refused before anything is archived.
        resolvePlanSourceForWrite(intent.source);
        await archiveScoreCenterPlans(tx, userId, intent);
        return createScoreCenterPlan(tx, userId, {
          targetScore: user?.targetScore ?? 115,
          remainingDays: user?.remainingDays ?? daysToExam,
          dailyHours: user?.dailyHours ?? 3.5,
          modelVersion: MODEL_VERSION,
          targetExamDate: canonicalExamDate,
          availableMinutes: input.availableMinutes,
          scheduledDate,
          source: intent.source,
        }, enrichedTasks);
      }

      const actions = [];
      for (const actionDraft of actionDrafts) {
        actions.push(await this.actionAdapter!.createOrGetAction(actionDraft, tx));
      }

      // A retry with the same creation keys returns the already bound plan. It
      // is important to check this before archiving, otherwise a harmless retry
      // would orphan the canonical Action → StudyTask link.
      const existingPlan = await this.actionAdapter!.findBoundPlan(
        actions.map((action) => action.id),
        userId,
        tx,
      );
      if (existingPlan) {
        assertReusablePlan(existingPlan);
        let verifiedTasks: Array<Record<string, any>> | undefined;
        if (this.actionAdapter) {
          verifiedTasks = await this.actionAdapter.verifyBoundPlanCompleteness(
            existingPlan as unknown as { id?: string; generationKey?: string | null; tasks?: unknown[] },
            actions.map((action) => action.id),
            userId,
            tx,
          );
        }
        return withVerifiedTasks(existingPlan, verifiedTasks);
      }

      await archiveScoreCenterPlans(tx, userId, intent);

      if (generationPlan) {
        const plan = await this.studyPlanRepository!.createOrGetByGenerationKey(generationPlan, tx);
        assertReusablePlan(plan);
        if (plan.tasks.length !== actions.length) {
          throw new PlanWriteGuardError(
            'PLAN_TASK_COUNT_MISMATCH',
            `StudyPlan task count ${plan.tasks.length} does not match RecommendationAction count ${actions.length}`,
            409,
          );
        }
        const tasks = [];
        for (let index = 0; index < plan.tasks.length; index += 1) {
          const task = plan.tasks[index];
          const bound = await this.actionAdapter!.bindStudyTask(actions[index].id, task.id, tx, { userId });
          if (!bound) {
            throw new PlanWriteGuardError(
              'PLAN_ACTION_BIND_CONFLICT',
              `RecommendationAction ${actions[index].id} could not bind StudyTask ${task.id}`,
              409,
            );
          }
          tasks.push({ ...task, action: { id: actions[index].id } });
        }
        return { ...plan, tasks } as PrismaValidationPlan;
      }

      const plan = await createScoreCenterPlan(tx, userId, {
        targetScore: user?.targetScore ?? 115,
        remainingDays: user?.remainingDays ?? daysToExam,
        dailyHours: user?.dailyHours ?? 3.5,
        modelVersion: MODEL_VERSION,
        targetExamDate: canonicalExamDate,
        availableMinutes: input.availableMinutes,
        scheduledDate,
        source: intent.source,
      }, []);

      const studyTask = (tx as Prisma.TransactionClient & { studyTask: any }).studyTask;
      const tasks = [];
      for (let index = 0; index < enrichedTasks.length; index += 1) {
        const task = await studyTask.create({ data: { ...enrichedTasks[index], planId: plan.id } });
        const bound = await this.actionAdapter!.bindStudyTask(actions[index].id, task.id, tx, { userId });
        if (!bound) {
          throw new PlanWriteGuardError(
            'PLAN_ACTION_BIND_CONFLICT',
            `RecommendationAction ${actions[index].id} could not bind StudyTask ${task.id}`,
            409,
          );
        }
        tasks.push({ ...task, action: { id: actions[index].id } });
      }
      return { ...plan, tasks } as PrismaValidationPlan;
      }, { maxWait: 5000, timeout: 15000 });
    } catch (error) {
      // A0.1: a safe rejection must never be swallowed or downgraded.
      if (isPlanWriteGuardError(error)) {
        if (error.code === 'PLAN_ACTION_CREATE_CONFLICT' && this.actionAdapter) {
          // Recovery runs on a FRESH connection: the failed transaction is dead.
          const bound = await this.actionAdapter.findBoundPlanByCreationKeys(actionCreationKeys, userId);
          if (bound) {
            assertReusablePlan(bound);
            const verifiedTasks = await this.actionAdapter.verifyBoundPlanCompleteness(
              bound as unknown as { id?: string; generationKey?: string | null; tasks?: unknown[] },
              actionCreationKeys,
              userId,
              undefined,
            );
            return withVerifiedTasks(bound, verifiedTasks);
          }
        }
        throw error;
      }
      if (useGenerationRepository && isUniqueConflict(error)) {
        const winner = await this.studyPlanRepository!.findByGenerationKey(userId, intent.generationKey!);
        if (winner) {
          assertReusablePlan(winner);
          if (this.actionAdapter) {
            const verifiedTasks = await this.actionAdapter.verifyGenerationPlanBinding(
              winner as unknown as { id?: string; tasks?: Array<Record<string, any>> },
              userId,
              intent.generationKey!,
              undefined,
            );
            return withVerifiedTasks(winner, verifiedTasks);
          }
          return winner as PrismaValidationPlan;
        }
      }
      throw error;
    }
  }

  private async getReviewSummary(userId: string, now: Date): Promise<{ dueCount: number; overdueCount: number }> {
    const [dueCount, overdueCount] = await Promise.all([
      this.prisma.reviewSchedule.count({ where: { userId, nextReviewAt: { lte: now } } }),
      this.prisma.reviewSchedule.count({ where: { userId, nextReviewAt: { lt: startOfUtcDay(now) } } }),
    ]);
    return { dueCount, overdueCount };
  }
}

/**
 * V11-M3 — neutral exam evidence for nodes without a frequency snapshot
 * (contract §3 degenerate rule, mirroring shared defaultEvidence but with the
 * node's real subject/importance/difficulty). The engine's own
 * LOW_EVIDENCE/zero-frequency path then ranks them honestly.
 */
function neutralEvidence(node: { subject: string; importance: number; difficulty: number }) {
  return {
    subject: node.subject,
    importance: node.importance,
    difficulty: node.difficulty,
    recent3Y: { frequency: 0 },
    recent5Y: { frequency: 0, primaryScore: 0 },
    allTimeEvidence: { frequency: 0 },
    trend: { direction: 'STABLE' as const, delta: 0 },
    evidenceConfidence: 'LOW' as const,
  };
}

function isUniqueConflict(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
}

function buildEvidence(
  node: { id: string; subject: string; importance: number; difficulty: number },
  snapshot: Awaited<ReturnType<typeof loadLatestFrequencySnapshots>>[number],
) {
  return {
    subject: node.subject,
    importance: node.importance,
    difficulty: node.difficulty,
    recent3Y: { frequency: snapshot.recent3Frequency },
    recent5Y: { frequency: snapshot.recent5Frequency, primaryScore: snapshot.primaryScore5y },
    allTimeEvidence: { frequency: snapshot.allTimeEvidence },
    trend: { direction: snapshot.trendDirection, delta: snapshot.trendDelta ?? 0 },
    evidenceConfidence: snapshot.evidenceConfidence,
  };
}

function toUserKnowledgeState(nodeState: {
  mastery: number;
  accuracy: number;
  recentAccuracy: number;
  attempts: number;
  correctCount: number;
  wrongCount: number;
  retention: number | null;
  pinned: boolean;
}) {
  return {
    mastery: nodeState.mastery,
    accuracy: nodeState.accuracy,
    recentAccuracy: nodeState.recentAccuracy,
    attempts: nodeState.attempts,
    correctCount: nodeState.correctCount,
    wrongCount: nodeState.wrongCount,
    confidence: nodeState.attempts > 0 ? Math.min(1, 1 - Math.exp(-nodeState.attempts / 12)) : 0,
    retention: nodeState.retention,
    pinned: nodeState.pinned,
  };
}

// createScoreCenterPlan 的返回类型（Prisma StudyPlan + tasks），以结构别名表达
type PrismaValidationPlan = Awaited<ReturnType<typeof createScoreCenterPlan>>;

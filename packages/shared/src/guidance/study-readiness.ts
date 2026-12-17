/**
 * LEARNING-LOOP-001 B2-c — 学习就绪状态机（纯函数）。
 *
 * 背景：`buildTodayMissionContract` 此前用 `pending[0] ?? null` 选主行动，
 * 没有任何状态判定。结果是零作答的新学生看到空白主行动位（`what: null`），
 * 而"今天做完了"的学生也看到空白 —— 两个最需要明确指引的时刻都没有内容。
 *
 * 设计：有序决策表，首个命中即返回（first-match-wins）。每个分支都必须携带
 * `reason` 与 `evidenceRefs`，使"为什么是这个建议"可追溯、可测试。
 * 不引入 LLM：判定必须确定、可复现、可回归。
 *
 * 语义硬边界：
 *   • `objectiveAttemptCount` 必须是**客观判题**作答数。自评（self_assessed）与
 *     AI 辅助自评（ai_assisted_self）按 P0-04 冻结语义不构成能力证据，因此
 *     **不得**用来把学生推出 NO_BASELINE。
 *   • 纯函数：不读时钟、不做 IO。`now` 与全部计数由调用方注入。
 *   • STUCK 带滞回：进入阈值与退出阈值不同，否则状态会在渲染间抖动。
 */

export type StudyReadinessState =
  | 'STUCK'
  | 'NO_BASELINE'
  | 'NO_PLAN_TODAY'
  | 'REVIEW_DUE'
  | 'NEAR_EXAM'
  | 'PRESCRIPTION'
  | 'HAS_TASK'
  | 'ALL_DONE';

export interface StudyReadinessStuckFacts {
  /** 当前题目连续答错次数。 */
  readonly consecutiveWrong: number;
  /** 当前题目无提交的持续秒数。 */
  readonly idleSeconds: number;
}

export interface StudyReadinessInput {
  readonly now: string;
  /**
   * 客观判题作答数（不含自评与 AI 辅助自评）。
   * `null` = 调用方拿不到客观口径计数 —— 此时**不得**用含自评的总数代替
   * （RULE-06：未知不折算成确定值），基于计数的 NO_BASELINE 分支不触发。
   * 注：`StudentContext.practice.totalCount` 是 `records.length`，未做客观过滤，
   * 因此不能作为本字段的来源。
   */
  readonly objectiveAttemptCount: number | null;
  readonly onboardingOutstanding: boolean;
  readonly pendingTasks: number;
  readonly completedTasks: number;
  readonly reviewDueCount: number;
  /** 处方阶梯中 status='READY' 的步数；`null` = 未知（PRESCRIPTION 分支不触发）。 */
  readonly prescriptionReadySteps: number | null;
  /** 考试日期（ISO 日期串）。null = 未知，不得伪造。 */
  readonly examDate: string | null;
  readonly stuck: StudyReadinessStuckFacts | null;
  /** 上一次判定结果，用于 STUCK 滞回。 */
  readonly previousState?: StudyReadinessState | null;
  readonly baselineThreshold?: number;
  readonly nearExamDays?: number;
  readonly stuckWrongThreshold?: number;
  readonly stuckIdleSeconds?: number;
}

export interface StudyReadinessResult {
  readonly state: StudyReadinessState;
  /** 面向学生的原因串，只陈述证据，不做能力判断。 */
  readonly reason: string;
  /** 该判定引用的证据字段名，供 UI 展开依据层与测试断言使用。 */
  readonly evidenceRefs: readonly string[];
}

const DEFAULTS = {
  baselineThreshold: 10,
  nearExamDays: 30,
  stuckWrongThreshold: 2,
  stuckIdleSeconds: 240,
} as const;

const DAY_MS = 86_400_000;

/** null = 无法确定（未知考试日期不得折算成一个数字）。 */
function daysUntilExam(examDate: string | null, now: string): number | null {
  if (!examDate) return null;
  const target = Date.parse(examDate);
  const current = Date.parse(now);
  if (Number.isNaN(target) || Number.isNaN(current)) return null;
  return Math.ceil((target - current) / DAY_MS);
}

export function resolveStudyReadinessState(input: StudyReadinessInput): StudyReadinessResult {
  const baselineThreshold = input.baselineThreshold ?? DEFAULTS.baselineThreshold;
  const nearExamDays = input.nearExamDays ?? DEFAULTS.nearExamDays;
  const stuckWrongThreshold = input.stuckWrongThreshold ?? DEFAULTS.stuckWrongThreshold;
  const stuckIdleSeconds = input.stuckIdleSeconds ?? DEFAULTS.stuckIdleSeconds;

  // 1. STUCK —— 当前正卡在一道题上时，其它建议都是噪音。
  //    滞回：已处于 STUCK 时，必须"连续答错归零且不空闲"才离开，避免抖动。
  if (input.stuck) {
    const entering = input.stuck.consecutiveWrong >= stuckWrongThreshold
      || input.stuck.idleSeconds >= stuckIdleSeconds;
    const wasStuck = input.previousState === 'STUCK';
    const cleared = input.stuck.consecutiveWrong === 0 && input.stuck.idleSeconds < stuckIdleSeconds;
    if (entering || (wasStuck && !cleared)) {
      const reason = input.stuck.consecutiveWrong >= stuckWrongThreshold
        ? `当前这道题你已连续答错 ${input.stuck.consecutiveWrong} 次`
        : `当前这道题已停留 ${Math.round(input.stuck.idleSeconds / 60)} 分钟没有提交`;
      return {
        state: 'STUCK',
        reason: `${reason}。先看讲解再继续，比再猜一次更有效。`,
        evidenceRefs: ['stuck.consecutiveWrong', 'stuck.idleSeconds'],
      };
    }
  }

  // 2. NO_BASELINE —— 系统还不认识你。此时任何"薄弱"结论都是编造的。
  if (input.onboardingOutstanding) {
    return {
      state: 'NO_BASELINE',
      reason: '入学诊断还没完成。先做诊断，系统才能按你的实际水平安排。',
      evidenceRefs: ['onboardingOutstanding'],
    };
  }
  if (input.objectiveAttemptCount !== null && input.objectiveAttemptCount < baselineThreshold) {
    return {
      state: 'NO_BASELINE',
      reason: `你只有 ${input.objectiveAttemptCount} 条客观判题作答记录，不足 ${baselineThreshold} 条。`
        + '先做几道题建立基线——现在系统不会告诉你哪里薄弱，因为它还不知道。',
      evidenceRefs: ['objectiveAttemptCount', 'baselineThreshold'],
    };
  }

  // 3. NO_PLAN_TODAY —— 有基线但今天还没有计划。
  if (input.pendingTasks === 0 && input.completedTasks === 0) {
    return {
      state: 'NO_PLAN_TODAY',
      reason: '今天还没有学习计划。生成后会按你的掌握度与到期复习排出今日任务。',
      evidenceRefs: ['pendingTasks', 'completedTasks'],
    };
  }

  // 4. REVIEW_DUE —— 到期复习有 deadline 语义，优先于学新内容。
  if (input.reviewDueCount > 0) {
    return {
      state: 'REVIEW_DUE',
      reason: `有 ${input.reviewDueCount} 题按记忆曲线今日到期。到期不复习，之前的练习会白做一部分。`,
      evidenceRefs: ['reviewDueCount'],
    };
  }

  // 5. NEAR_EXAM —— 临近考试时从"补弱"切到"整卷模拟"。
  const days = daysUntilExam(input.examDate, input.now);
  if (days !== null && days >= 0 && days <= nearExamDays) {
    return {
      state: 'NEAR_EXAM',
      reason: `距考试还有 ${days} 天。这个阶段整卷模拟比单点补弱更贴近考场。`,
      evidenceRefs: ['examDate', 'nearExamDays'],
    };
  }

  // 6. PRESCRIPTION —— 有可执行的处方阶梯步。
  //    要求仍有待办任务：它的语义是"解释今天的待办来自哪条阶梯"，而不是
  //    "做完了也继续做"。否则它会顶掉 ALL_DONE 的诚实收工（本模块显式要保护的行为）。
  if (input.pendingTasks > 0
    && input.prescriptionReadySteps !== null
    && input.prescriptionReadySteps > 0) {
    return {
      state: 'PRESCRIPTION',
      reason: `诊断给出了 ${input.prescriptionReadySteps} 个可执行的训练步骤，按阶梯推进。`,
      evidenceRefs: ['prescriptionReadySteps'],
    };
  }

  // 7. HAS_TASK —— 兜底：还有待办任务。
  if (input.pendingTasks > 0) {
    return {
      state: 'HAS_TASK',
      reason: `今天还有 ${input.pendingTasks} 个任务待完成。`,
      evidenceRefs: ['pendingTasks'],
    };
  }

  // 8. ALL_DONE —— 诚实收工。不为了填满页面而编造新任务。
  return {
    state: 'ALL_DONE',
    reason: `今天的 ${input.completedTasks} 个任务都完成了，到期复习也清了。今天够了。`,
    evidenceRefs: ['completedTasks', 'reviewDueCount'],
  };
}

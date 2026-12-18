/**
 * LEARNING-LOOP-001 B2-b — 处方 → 任务草稿的**富化**（纯函数）。
 *
 * Owner 决策 A（2026-12-17）：「只富化不新增」。
 *
 * 为什么只富化：`TaskDraft` 要求 `score: number` 与 `reasonCodes: PriorityReasonCode[]`，
 * 而处方只提供 `stage / questionCount / minutes / target / reason(自由文本)`。
 * 给处方节点编一个分数或理由码，就是用一层的证据伪装另一层（RULE-07/08）。
 * 因此本模块**只做一件事**：当处方目标节点**已经是**推荐引擎选出的 TASK_DRAFT 时，
 * 用处方阶梯里第一个可执行步修正它的题量与用时。
 *
 * 不新增节点、不产生分数、不产生理由码、不新增写入路径。
 * 处方目标通常就是最弱节点，因此多数情况下会命中当日推荐。
 *
 * Pure: 零 IO、零时钟、确定性。
 */

/** 富化所需的处方事实（消费方只取本模块需要的字段）。 */
export interface PrescriptionTaskEnrichment {
  /** 处方目标节点；null = 当前没有可处方的诊断发现。 */
  readonly targetNodeId: string | null;
  readonly steps: readonly {
    readonly stage: string;
    readonly status: 'READY' | 'UNAVAILABLE' | 'NO_CONTENT';
    readonly questionCount: number;
    readonly minutes: number | null;
  }[];
}

/** 可被富化的最小草稿形状（TaskDraft 结构上满足）。 */
export interface TaskDraftEnrichable {
  readonly knowledgeNodeId: string;
  readonly estimatedMinutes: number;
  /** 缺省时由下游按题型决定（MOCK 30 / 其他 8）。 */
  readonly questionCount?: number;
}

export interface TaskDraftEnriched extends TaskDraftEnrichable {
  readonly questionCount: number;
}

/**
 * 用处方阶梯修正一个任务草稿。
 *
 * 规则（逐条可测）：
 *   1. 无处方、无目标节点、或草稿不属于目标节点 → 原样返回（不产生 questionCount）。
 *   2. 取**第一个** `status === 'READY'` 且 `questionCount > 0` 的步；没有则原样返回。
 *   3. `questionCount` 与 `minutes` 取自该步；`minutes` 为 null 时保留草稿原值
 *      （不把"未给出"折算成 0）。
 *   4. 不改 action / title / score / reasonCodes —— 本模块无权重。
 */
export function enrichTaskDraftWithPrescription<T extends TaskDraftEnrichable>(
  draft: T,
  prescription: PrescriptionTaskEnrichment | null | undefined,
): T | (T & { questionCount: number }) {
  if (!prescription || !prescription.targetNodeId) return draft;
  if (draft.knowledgeNodeId !== prescription.targetNodeId) return draft;

  const executable = prescription.steps.find(
    (step) => step.status === 'READY' && step.questionCount > 0,
  );
  if (!executable) return draft;

  return {
    ...draft,
    questionCount: executable.questionCount,
    estimatedMinutes: executable.minutes ?? draft.estimatedMinutes,
  };
}

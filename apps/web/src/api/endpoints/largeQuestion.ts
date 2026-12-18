// LEARNING-LOOP-001 B1-c — 综合题采分点（只读）client。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.1 B1-c。
// 失败显式抛错——无静默兜底。
//
// 安全边界：后端 `GET /questions/:id/rubric` 返回的 RubricCriterion 含机读匹配
// 关键词字段，供离线评分器使用。渲染它等于泄露答案（学生可据此在复练中刷分），
// 因此在本模块的边界上即剥离，UI 层拿不到、也就无从渲染。
//
// 本批只提供只读展示。`POST /questions/:id/subjective-attempt` 会写入强学习证据
// （evidenceRecorded=true），而 scripts/integration-large-question-chain.mjs:429 已
// 把 F4 消费标记为 Owner Gate PENDING，故不在此接线。

import { API_BASE_URL, fetchWithAuth } from '../client';

export interface RubricCriterionView {
  readonly id: string;
  readonly description: string;
  readonly points: number;
  readonly required?: boolean;
  /** Human-facing：什么样的作答能拿到这一分。 */
  readonly evidenceHint: string;
}

export interface QuestionRubricView {
  readonly version: number;
  readonly totalPoints: number;
  readonly criteria: readonly RubricCriterionView[];
}

export interface RubricView {
  readonly questionId: string;
  readonly hasRubric: boolean;
  readonly rubric: QuestionRubricView | null;
  readonly rubricHash: string | null;
  readonly validation: { readonly valid: boolean; readonly errors: readonly string[] };
  readonly reason?: string;
}

interface RawRubricCriterion extends RubricCriterionView {
  readonly [key: string]: unknown;
}

interface RawRubricView extends Omit<RubricView, 'rubric'> {
  readonly rubric: (Omit<QuestionRubricView, 'criteria'> & {
    readonly criteria: readonly RawRubricCriterion[];
  }) | null;
}

export interface SubjectiveAttemptResponse {
  readonly questionId: string;
  readonly evidenceRecorded: boolean;
  readonly evidenceKey: string | null;
  readonly nextStep: string;
}

/**
 * LEARNING-LOOP-001 B1-c（Owner 决定：PROXY 弱证据）— 综合题作答留痕。
 *
 * 服务端把这次作答记为 `rubric_matched` / weak / **不影响掌握度**：分数来自规则对
 * rubric 评分点的关键词匹配，学生堆术语即可命中，不是已判分的客观表现。
 *
 * 失败显式抛错；调用方按「未留痕」处理，不阻塞学生交卷。
 */
export async function submitSubjectiveAttempt(
  questionId: string,
  answerText: string,
): Promise<SubjectiveAttemptResponse> {
  const response = await fetchWithAuth(`${API_BASE_URL}/questions/${questionId}/subjective-attempt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answerText }),
  });
  if (!response.ok) throw new Error(`作答留痕失败（${response.status}）`);
  return response.json() as Promise<SubjectiveAttemptResponse>;
}

export async function fetchRubric(questionId: string): Promise<RubricView> {
  const response = await fetchWithAuth(`${API_BASE_URL}/questions/${questionId}/rubric`);
  if (!response.ok) throw new Error(`评分点加载失败（${response.status}）`);
  const payload = await response.json() as RawRubricView;
  return {
    questionId: payload.questionId,
    hasRubric: payload.hasRubric,
    rubricHash: payload.rubricHash,
    validation: payload.validation,
    reason: payload.reason,
    rubric: payload.rubric
      ? {
        version: payload.rubric.version,
        totalPoints: payload.rubric.totalPoints,
        // 逐字段挑选：机读匹配关键词在此被丢弃，不进入 UI 层。
        criteria: payload.rubric.criteria.map((criterion) => ({
          id: criterion.id,
          description: criterion.description,
          points: criterion.points,
          required: criterion.required,
          evidenceHint: criterion.evidenceHint,
        })),
      }
      : null,
  };
}

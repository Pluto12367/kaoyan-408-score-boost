// LEARNING-LOOP-001 B2-c — 首页学习就绪状态机的两项事实（只读）。
// 设计 docs/learning-loop-redesign-2026-12-17.md §7.3。
//
// 服务端只返回前端无法可靠取得的部分：客观口径作答计数与 canonical 考试日期。
// 失败显式抛错 —— 调用方按"未知"（null）处理，不得把失败当成 0 或当成有值。

import { API_BASE_URL, fetchWithAuth } from '../client';

export interface StudyReadinessFactsResponse {
  /** 客观判题作答数；null = 不可用/未知。 */
  objectiveAttemptCount: number | null;
  /** YYYY-MM-DD；null = 学生未设置考试日期（不得伪造）。 */
  examDate: string | null;
}

export async function fetchStudyReadiness(): Promise<StudyReadinessFactsResponse> {
  const response = await fetchWithAuth(`${API_BASE_URL}/coach/study-readiness`);
  if (!response.ok) throw new Error(`学习就绪事实加载失败（${response.status}）`);
  return response.json() as Promise<StudyReadinessFactsResponse>;
}

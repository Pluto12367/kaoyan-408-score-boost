import { studyDateKey } from './study-date';
import type { ExamScoreHistorySnapshot } from './exam-score-history.snapshot';

export interface LegacyExamScoreHistoryItemDto {
  sessionId: string;
  date: string;
  /** Objective question denominator (unanswered objective questions included). */
  totalQuestions: number;
  /** Objective correct count only (self / AI-assisted self never counted). */
  correctCount: number;
  /** Objective accuracy percentage; a real 0% is preserved as 0. */
  accuracyRate: number;
  totalTimeMin: number;
}

export interface LegacyExamScoreHistoryDto {
  userId: string;
  totalExams: number;
  latestAccuracyRate: number | null;
  trend: number | null;
  trendLabel: string;
  objectiveAccuracyStatus: 'ready' | 'insufficient_data';
  objectiveAccuracyReason: string | null;
  history: LegacyExamScoreHistoryItemDto[];
}

export const INSUFFICIENT_OBJECTIVE_HISTORY_REASON = 'insufficient_data:no_objective_exam_records';
export const INSUFFICIENT_TREND_LABEL = '暂无可比较历史';

export function toLegacyExamScoreHistory(snapshot: ExamScoreHistorySnapshot): LegacyExamScoreHistoryDto {
  // P0-04-R1: only exams with a proven objective denominator enter numeric
  // history. Facts with totalQuestions === 0 carry no objective evidence and
  // must never be turned into a fabricated 0%.
  const history = snapshot.exams
    .filter((exam) => exam.totalQuestions > 0)
    .map((exam) => ({
      sessionId: exam.sessionId,
      date: studyDateKey(exam.lastActiveAt),
      totalQuestions: exam.totalQuestions,
      correctCount: exam.correctCount,
      accuracyRate: Math.round((exam.correctCount / exam.totalQuestions) * 100),
      totalTimeMin: Math.round(exam.totalActiveMs / 60000),
    }))
    .sort((left, right) => left.date.localeCompare(right.date) || left.sessionId.localeCompare(right.sessionId));

  const latest = history.at(-1);
  const previous = history.at(-2);
  let trend: number | null = null;
  if (latest && previous) trend = latest.accuracyRate - previous.accuracyRate;
  const hasValidObjectiveHistory = history.length > 0;
  let trendLabel = `insufficient_data：暂无有效客观考试记录`;
  if (hasValidObjectiveHistory) {
    trendLabel = trend === null ? INSUFFICIENT_TREND_LABEL : buildTrendLabel(trend);
  }

  return {
    userId: snapshot.userId,
    totalExams: history.length,
    latestAccuracyRate: latest?.accuracyRate ?? null,
    trend,
    trendLabel,
    objectiveAccuracyStatus: hasValidObjectiveHistory ? 'ready' : 'insufficient_data',
    objectiveAccuracyReason: hasValidObjectiveHistory ? null : INSUFFICIENT_OBJECTIVE_HISTORY_REASON,
    history,
  };
}

function buildTrendLabel(trend: number): string {
  if (trend > 0) return `较上次提升 ${trend} 个百分点`;
  if (trend < 0) return `较上次下降 ${Math.abs(trend)} 个百分点`;
  return '与上次持平';
}

import { isObjectiveQuestionType } from '@kaoyan408/shared';

type Item = { id: string; type: string };

export function stageQuestions<T extends Item>(pool: T[], limit: number): T[] {
  const selected = pool.slice(0, limit);
  if (selected.some(q => isObjectiveQuestionType(q.type))) return selected;
  const objective = pool.find(q => isObjectiveQuestionType(q.type));
  return objective && selected.length ? [...selected.slice(0, -1), objective] : [];
}

export function stageMetrics(questions: Item[], records: {questionId: string; correct: boolean}[]) {
  const answers = new Map(records.map(r => [r.questionId, r]));
  const objective = questions.filter(q => isObjectiveQuestionType(q.type));
  const attempted = objective.filter(q => answers.has(q.id));
  const correctCount = attempted.filter(q => answers.get(q.id)?.correct).length;
  const answeredCount = questions.filter(q => answers.has(q.id)).length;
  const totalQuestions = questions.length;
  const score = objective.length ? Math.round(100 * correctCount / objective.length) : null;
  return {
    score, totalQuestions, correctCount, answeredCount,
    unansweredCount: totalQuestions - answeredCount,
    completionRate: totalQuestions ? answeredCount / totalQuestions : null,
    objectiveQuestionCount: objective.length, objectiveCorrectCount: correctCount,
    objectiveAnsweredCount: attempted.length,
    selfAssessedCount: answeredCount - attempted.length,
    answeredAccuracyRate: attempted.length ? correctCount / attempted.length : null,
    objectiveAccuracyRate: attempted.length ? correctCount / attempted.length : null,
    qualification: score === null ? 'insufficient_data' : answeredCount === totalQuestions ? 'complete' : 'partial',
    reason: score === null ? '评分依据不足' : null,
  };
}

// Only the server issues v2 IDs, after validating the entire set at start.
// Never re-select today's questions to adjudicate an older snapshot.
export function eligibleStageSession(id: string) {
  return id.startsWith('stage-v2-');
}

export function stageHistoryMetrics(row: {
  questionIds: string[];
  questionSnapshot: unknown;
  answers: unknown;
  practiceRecords: { questionId: string; correct: boolean; selectedAnswer?: string | null }[];
}) {
  const missing = { score: null, reason: '评分依据不足', qualification: 'insufficient_data' };
  const { questionSnapshot: snapshot, questionIds: ids, practiceRecords: records } = row;
  if (!Array.isArray(snapshot) || snapshot.length !== ids.length || new Set(ids).size !== ids.length ||
      !ids.every(id => snapshot.some(q => q?.id === id && typeof q.type === 'string')) ||
      !row.answers || typeof row.answers !== 'object' || Array.isArray(row.answers)) return missing;
  const expected = new Map<string, string>();
  for (const [id, answer] of Object.entries(row.answers)) {
    if (!ids.includes(id) || typeof answer?.selectedAnswer !== 'string') return missing;
    if (answer.selectedAnswer.trim()) expected.set(id, answer.selectedAnswer);
  }
  if (!expected.size || expected.size !== records.length) return missing;
  for (const record of records) {
    if (!expected.has(record.questionId) || expected.get(record.questionId) !== record.selectedAnswer) return missing;
    expected.delete(record.questionId);
  }
  return stageMetrics(snapshot, records);
}

import { isObjectiveQuestionType } from '@kaoyan408/shared';

import { buildExamScoreHistorySnapshot, type ExamScoreHistorySnapshot } from './exam-score-history.snapshot';

import type { SessionType } from './learning-session.repository';

interface LearningSessionFacts {
  id: string;
  userId: string;
  // S2: widened to the shared session vocabulary; this projection still only
  // counts type==='paper' sessions, so probe sessions never enter score history.
  type: SessionType;
  completed: boolean;
  questionIds: string[];
  questionSnapshot?: Array<{ id?: string; type?: string }>;
  lastActiveAt: string;
  totalActiveMs: number;
}

interface PracticeRecordFacts {
  // Domain PracticeRecord carries sessionId?: string; null keeps snapshot-only sources assignable.
  sessionId?: string | null;
  correct: boolean;
  questionId?: string;
  gradingMode?: string | null;
}

interface ObjectiveEligibility {
  objectiveQuestionIds: string[];
  reason: string | null;
}

export class ExamScoreHistoryProjectionService {
  constructor(
    private readonly dependencies: {
      sessions: { loadAll: () => Promise<LearningSessionFacts[]> };
      practiceRecords: { listByUser: (userId: string) => Promise<PracticeRecordFacts[]> };
    },
  ) {}

  async getSnapshot(userId: string, asOf: Date = new Date()): Promise<ExamScoreHistorySnapshot> {
    if (!process.env.DATABASE_URL) return buildExamScoreHistorySnapshot({ userId, asOf });

    const [allSessions, userRecords] = await Promise.all([
      this.dependencies.sessions.loadAll(),
      this.dependencies.practiceRecords.listByUser(userId),
    ]);

    const exams = allSessions
      .filter((session) => session.userId === userId)
      .filter((session) => session.type === 'paper')
      .filter((session) => session.completed)
      .filter((session) => session.lastActiveAt <= toIso(asOf))
      .flatMap((session) => {
        const eligibility = resolveObjectiveEligibility(session);
        if (eligibility.reason !== null || eligibility.objectiveQuestionIds.length === 0) return [];
        const objectiveIdSet = new Set(eligibility.objectiveQuestionIds);
        const records = userRecords.filter((record) =>
          record.sessionId === session.id
          && typeof record.questionId === 'string'
          && objectiveIdSet.has(record.questionId)
          && isObjectiveGradingProvenance(record.gradingMode),
        );
        return [{
          sessionId: session.id,
          lastActiveAt: session.lastActiveAt,
          totalQuestions: objectiveIdSet.size,
          correctCount: records.filter((record) => record.correct).length,
          totalActiveMs: session.totalActiveMs,
        }];
      })
      .sort((left, right) => left.lastActiveAt.localeCompare(right.lastActiveAt) || left.sessionId.localeCompare(right.sessionId));

    return buildExamScoreHistorySnapshot({ userId, asOf, exams });
  }
}

/**
 * P0-04-R1: objective eligibility comes from a trusted typed question snapshot
 * (never from "all questionIds" as a blind objective denominator). Missing or
 * untyped snapshots are legacy/insufficient_data and never fabricated into 0%.
 */
function resolveObjectiveEligibility(session: LearningSessionFacts): ObjectiveEligibility {
  const snapshot = session.questionSnapshot ?? [];
  if (snapshot.length === 0) {
    return { objectiveQuestionIds: [], reason: 'insufficient_data:missing_question_snapshot' };
  }
  const hasTypedQuestion = snapshot.some((question) => typeof question?.type === 'string' && question.type.length > 0);
  if (!hasTypedQuestion) {
    return { objectiveQuestionIds: [], reason: 'insufficient_data:missing_question_snapshot_types' };
  }
  const typeById = new Map<string, string | undefined>();
  for (const question of snapshot) {
    if (typeof question?.id === 'string') typeById.set(question.id, question.type);
  }
  const objectiveQuestionIds = session.questionIds.filter((questionId) => isObjectiveQuestionType(typeById.get(questionId)));
  if (objectiveQuestionIds.length === 0) {
    return { objectiveQuestionIds: [], reason: 'insufficient_data:no_objective_questions' };
  }
  return { objectiveQuestionIds, reason: null };
}

function isObjectiveGradingProvenance(mode?: string | null): boolean {
  // Missing mode on a snapshot-proven objective question is legacy automatic
  // grading; explicit self / AI-assisted self / unknown sources never count.
  return mode == null || mode === 'objective' || mode === 'automatic';
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

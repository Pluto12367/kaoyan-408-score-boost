import { API_BASE_URL, fetchWithAuth } from '../client';
import type { ConfidenceLevel, MistakeReason } from '@kaoyan408/shared';
import type { PracticeSetResult, StageAssessmentResult } from '../types';

export interface SessionAnswer {
  selectedAnswer: string;
  timeSpentSec: number;
  selfScore?: number;
  maxScore?: number;
  confidence?: ConfidenceLevel;
  usedHint?: boolean;
  answerModified?: boolean;
  /** V14 ②（D-A 批准）：AI 辅助自评标注（估分建议被采用后随提交透传）。 */
  gradingMode?: 'ai_assisted_self';
}

export interface SessionView {
  id: string;
  type: 'practice_set' | 'stage_assessment' | 'paper';
  resourceId?: string;
  questionIds: string[];
  questions?: Array<{
    id: string;
    stem: string;
    options: string[];
    answer?: string;
    analysis?: string;
    knowledgePointIds: string[];
    type?: string;
  }>;
  answers: Record<string, SessionAnswer>;
  markedQuestions: string[];
  currentIndex: number;
  revision: number;
  totalQuestions: number;
  answeredCount: number;
  startedAt: string;
  lastActiveAt: string;
  totalActiveMs: number;
  completed: boolean;
  progressRate: number;
}

export interface ActiveSessionsResponse {
  sessions: SessionView[];
  count: number;
}

export interface SessionSubmitResult {
  sessionId: string;
  completed: true;
  totalQuestions: number;
  objectiveQuestionCount?: number;
  correctCount: number;
  objectiveCorrectCount?: number;
  accuracyRate: number | null;
  objectiveAccuracyRate?: number | null;
  objectiveAccuracyStatus?: 'ready' | 'insufficient_data';
  objectiveAccuracyReason?: string | null;
  totalActiveMs: number;
  synchronizationWarnings?: string[];
  workflowResult?: PracticeSetResult | StageAssessmentResult;
  records: Array<{ questionId: string; correct: boolean; mistakeReason: MistakeReason | null; timeSpentSec: number; gradingMode?: string; selfScore?: number; maxScore?: number; confidence?: ConfidenceLevel; usedHint?: boolean; answerModified?: boolean }>;
}

export async function startPracticeSession(input: {
  type: 'practice_set' | 'stage_assessment' | 'paper';
  questionIds: string[];
  resourceId?: string;
}): Promise<SessionView> {
  const response = await fetchWithAuth(`${API_BASE_URL}/sessions/practice/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`Session start failed with ${response.status}`);
  return response.json() as Promise<SessionView>;
}

export async function savePracticeProgress(sessionId: string, input: {
  revision: number;
  answers?: Record<string, SessionAnswer>;
  currentIndex?: number;
  markedQuestions?: string[];
  totalActiveMs?: number;
}, options: { keepalive?: boolean } = {}): Promise<SessionView> {
  const response = await fetchWithAuth(`${API_BASE_URL}/sessions/practice/${sessionId}/save`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    keepalive: options.keepalive,
  });
  if (!response.ok) throw new Error(`Session save failed with ${response.status}`);
  return response.json() as Promise<SessionView>;
}

export async function getPracticeSession(sessionId: string): Promise<SessionView> {
  const response = await fetchWithAuth(`${API_BASE_URL}/sessions/practice/${sessionId}`);
  if (!response.ok) throw new Error(`Session fetch failed with ${response.status}`);
  return response.json() as Promise<SessionView>;
}

export async function listActiveSessions(): Promise<ActiveSessionsResponse> {
  const response = await fetchWithAuth(`${API_BASE_URL}/sessions/active`);
  if (!response.ok) throw new Error(`Active sessions fetch failed with ${response.status}`);
  return response.json() as Promise<ActiveSessionsResponse>;
}

export async function submitPracticeSession(sessionId: string, input: {
  answers: Array<{ questionId: string; selectedAnswer: string; timeSpentSec: number; selfScore?: number; maxScore?: number; confidence?: ConfidenceLevel; usedHint?: boolean; answerModified?: boolean }>;
  totalActiveMs?: number;
}): Promise<SessionSubmitResult> {
  const response = await fetchWithAuth(`${API_BASE_URL}/sessions/practice/${sessionId}/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`Session submit failed with ${response.status}`);
  return response.json() as Promise<SessionSubmitResult>;
}

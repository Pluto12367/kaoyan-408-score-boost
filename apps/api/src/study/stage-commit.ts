import type { Prisma } from '@prisma/client';
import type { PersistedLearningSession } from './learning-session.repository';
import { eligibleStageSession, stageMetrics } from './stage-metrics';
import { studyDateKey } from './study-date';

type StageSession = Pick<PersistedLearningSession, 'id' | 'userId' | 'lastActiveAt' | 'questionSnapshot'>;
const prefix = 'STAGE_ASSESSMENT_ADJUSTED:';
export const stageDayKey = (s: StageSession) => prefix + studyDateKey(s.lastActiveAt);

// The unique (userId, eventKey) slot belongs to the first committed submission.
// Rollback releases the slot. Post-commit failures never transfer it to another attempt.
export async function reserveStageDay(tx: Prisma.TransactionClient, session: StageSession,
  records: {questionId: string; correct: boolean}[]) {
  if (!eligibleStageSession(session.id) || stageMetrics(session.questionSnapshot, records).qualification !== 'complete') return;
  await tx.userEvent.createMany({
    data: [{ userId: session.userId, eventKey: stageDayKey(session), type: 'STAGE_ADJUSTMENT_PENDING',
      payload: { sessionId: session.id } }],
    skipDuplicates: true,
  });
}

export async function applyReservedStage(tx: Prisma.TransactionClient, session: StageSession, nextStage: string) {
  const { userId, id: sessionId } = session;
  const eventKey = stageDayKey(session);
  // Serialize retries and prevent a delayed older day from undoing a newer adjustment.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  const slot = await tx.userEvent.findUnique({where: {userId_eventKey:{userId,eventKey}}});
  const payload = slot?.payload as {sessionId?:string; previousStage?:string} | null;
  if (!slot || payload?.sessionId !== sessionId) return { applied:false, reason:'already_applied_today' };
  if (slot.type === 'STAGE_ASSESSMENT_ADJUSTED') return { applied:true, reason:null, previousStage:payload.previousStage };
  const newer = await tx.userEvent.findFirst({where:{userId,type:'STAGE_ASSESSMENT_ADJUSTED',
    eventKey:{startsWith:prefix,gt:eventKey}},select:{id:true}});
  if (newer) return {applied:false,reason:'superseded'};
  const user = await tx.user.findUniqueOrThrow({where:{id:userId},select:{studyStage:true}});
  if (!user.studyStage) return {applied:false,reason:'missing_profile'};
  await tx.user.update({where:{id:userId},data:{studyStage:nextStage}});
  await tx.userEvent.update({where:{id:slot.id},data:{type:'STAGE_ASSESSMENT_ADJUSTED',
    payload:{sessionId,previousStage:user.studyStage,nextStage}}});
  return {applied:true,reason:null,previousStage:user.studyStage};
}

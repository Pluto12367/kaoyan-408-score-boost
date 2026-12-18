import { Module } from '@nestjs/common';
import { AiBridgeModule } from '../ai-bridge/ai-bridge.module';
import { AuthModule } from '../auth/auth.module';
import { QuestionsModule } from '../questions/questions.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PracticeRecordRepository } from './practice-record.repository';
import { AnswerReceiptRepository } from './answer-receipt.repository';
import { LearningProgressRepository } from './learning-progress.repository';
import { LearningProfileRepository } from './learning-profile.repository';
import { KnowledgePointRepository } from './knowledge-point.repository';
import { AssessmentHistoryRepository } from './assessment-history.repository';
import { PaperRepository } from './paper.repository';
import { SystemConfigRepository } from './system-config.repository';
import { RuntimeStateRepository } from './runtime-state.repository';
import { LearningSessionRepository } from './learning-session.repository';
import { ReviewScheduleRepository } from './review-schedule.repository';
import { ExamReviewPlanRepository } from './exam-review-plan.repository';
import { OnboardingPlanRepository } from './onboarding-plan.repository';
import { StudentStateProjectionService } from './student-state-projection.service';
import { StudentStateQueryService } from './student-state-query.service';
import { StudentStateReminderQueryService } from './student-state-reminder-query.service';
import { StudentStateSprintPlanQueryService } from './student-state-sprint-plan-query.service';
import { StudentStateTrialProgressQueryService } from './student-state-trial-progress-query.service';
import { StudentStateLearningCalendarQueryService } from './student-state-learning-calendar-query.service';
import { ActivityProjectionService } from './activity-projection.service';
import { PracticeProjectionService } from './practice-projection.service';
import { MasterySummaryProjectionService } from './mastery-summary-projection.service';
import { WrongQuestionProjectionService } from './wrong-question-projection.service';
import { WrongQuestionQueryService } from './wrong-question-query.service';
import { TodayPlanQueryService } from './today-plan-query.service';
import { TodayPlanProjectionService } from './today-plan-projection.service';
import { DashboardQueryService } from './dashboard-query.service';
import { DashboardProjectionService } from './dashboard-projection.service';
import { AssessmentProjectionService } from './assessment-projection.service';
import { StageAssessmentProjectionService } from './stage-assessment-projection.service';
import { StageAssessmentQueryService } from './stage-assessment-query.service';
import { AssessmentHistoryProjectionService } from './assessment-history-projection.service';
import { AssessmentHistoryQueryService } from './assessment-history-query.service';
import { ExamScoreHistoryProjectionService } from './exam-score-history.projection.service';
import { ExamScoreHistoryQueryService } from './exam-score-history.query.service';
import { ExamLossTrendService } from './exam-loss-trend.service';
import { StudyController } from './study.controller';
import { DailyBriefController } from './daily-brief.controller';
import { SpriteController } from './sprite.controller';
import { LearningSignalService } from '../adaptive/learning-signal.service';
import { StudyService } from './study.service';
import { AiTutorService } from './ai-tutor.service';
import { AiTutorLogRepository } from './ai-tutor-log.repository';
import { BetaMetricsService } from './beta-metrics.service';
import { TeacherStudentAuthorizationRepository } from './teacher-student-authorization.repository';
import { AdminUserRepository } from './admin-user.repository';
import { FeedbackRepository } from './feedback.repository';
import { UserEventRepository } from './user-event.repository';
import { ScoreCenterModule } from '../score-center/score-center.module';
import { RagModule } from '../rag/rag.module';
import { EffectivenessModule } from '../effectiveness/effectiveness.module';
import { CoachSessionRepository } from './coach-session.repository';
import { ExamAlignmentService } from './exam-alignment.service';
import { ExamDiagnosisService } from './exam-diagnosis.service';
import { ReviewShadowService } from './review-shadow.service';
import { TaskEvidenceService } from './task-evidence.service';
import { PracticePatternService } from './practice-pattern.service';
import { ErrorPatternService } from './error-pattern.service';
import { ErrorDiagnosisService } from './error-diagnosis.service';
import { TrainingPrescriptionService } from './training-prescription.service';
import { ForgettingRiskService } from './forgetting-risk.service';
import { ScoreRecoveryService } from './score-recovery.service';
import { RealExamBoardService } from './real-exam-board.service';
import { MemoryCardService } from './memory-card.service';
import { LearningEvidenceService } from './learning-evidence.service';
import { RecommendationExposureService } from './recommendation-exposure.service';
import { ReviewSemanticsShadowService } from './review-semantics-shadow.service';
import { ScoreOpportunityService } from './score-opportunity.service';
import { ScoreCalibrationService } from './score-calibration.service';
import { LargeQuestionService } from './large-question.service';
import { LargeQuestionController } from './large-question.controller';
import { ShadowDecisionChainService } from './shadow-decision-chain.service';
import { ReviewMasteryShadowService } from './review-mastery-shadow.service';
import { ReviewMasteryIntegrationService } from './review-mastery-integration.service';
import { LearningImpactService } from './learning-impact.service';
import { AdminDataQualityService } from './admin-data-quality.service';
import { SpriteMemoryRepository } from './sprite-memory.repository';
import { SpriteMemoryService } from './sprite-memory.service';
import { ScoreAnchorController } from '../score-anchor/score-anchor.controller';
import { ScoreAnchorService } from '../score-anchor/score-anchor.service';
import { ScoreLossService } from '../score-anchor/score-loss.service';
import { TransferProbeService, TransferProbeProjection } from '../transfer-probe/transfer-probe.service';
import { TransferProbeController } from '../transfer-probe/transfer-probe.controller';
import { LearningMemoryService } from '../agent/learning-memory.service';
import { LearningLoopTriggerService } from './learning-loop-trigger.service';
import { LearningLoopRepository } from './learning-loop.repository';
import { ContextualCoachService } from './contextual-coach.service';
import { ContextualCoachContextAssembler } from './contextual-coach-context-assembler.service';
import { OverviewReportProjectionService } from './overview-report-projection.service';
import { OverviewQueryService } from './overview-query.service';
import { RecommendationActionRepository } from './recommendation-action.repository';
import { RecommendationActionService } from './recommendation-action.service';
import { LearningSessionActionService } from './learning-session-action.service';
import { ActionOutcomeAuditRepository } from './action-outcome-audit.repository';
import { ActionOutcomeAuditService } from './action-outcome-audit.service';
import { ActionLearningSignalService } from './action-learning-signal.service';
import { RecommendationFeedbackService } from './recommendation-feedback.service';
import { StudentStateFeedbackAdapter } from './student-state-feedback.adapter';
import { StudentStateFeedbackRepository } from './student-state-feedback.repository';
import { ActionLearningSignalConsumerService } from './action-learning-signal-consumer.service';
import { ActionFeedbackTriggerService } from './action-feedback-trigger.service';
import { CanonicalEventWriterService } from './canonical-event-writer.service';
import { StudentContextQueryService } from './student-context.query.service';

@Module({
  imports: [AuthModule, QuestionsModule, PrismaModule, ScoreCenterModule, RagModule, EffectivenessModule, AiBridgeModule],
  controllers: [StudyController, DailyBriefController, SpriteController, LargeQuestionController, ScoreAnchorController, TransferProbeController],
  
  providers: [StudyService, LearningSignalService, RecommendationActionService, RecommendationActionRepository, LearningSessionActionService, ActionOutcomeAuditRepository, ActionOutcomeAuditService, ActionLearningSignalService, RecommendationFeedbackService, StudentStateFeedbackAdapter, StudentStateFeedbackRepository, ActionLearningSignalConsumerService, ActionFeedbackTriggerService, OverviewReportProjectionService, OverviewQueryService, StudentStateProjectionService, StudentStateQueryService, StudentStateReminderQueryService, StudentStateSprintPlanQueryService, StudentStateTrialProgressQueryService, StudentStateLearningCalendarQueryService, ActivityProjectionService, PracticeProjectionService, MasterySummaryProjectionService, WrongQuestionProjectionService, WrongQuestionQueryService, TodayPlanProjectionService, TodayPlanQueryService, DashboardProjectionService, DashboardQueryService, AssessmentProjectionService, StageAssessmentProjectionService, StageAssessmentQueryService, AssessmentHistoryProjectionService, AssessmentHistoryQueryService, ContextualCoachService, ContextualCoachContextAssembler, StudentContextQueryService, ExamScoreHistoryQueryService, {
    provide: ExamScoreHistoryProjectionService,
    useFactory: (sessions: LearningSessionRepository, practiceRecords: PracticeRecordRepository) =>
      new ExamScoreHistoryProjectionService({ sessions, practiceRecords }),    inject: [LearningSessionRepository, PracticeRecordRepository],
  }, ExamLossTrendService, ErrorDiagnosisService, TrainingPrescriptionService, ForgettingRiskService, ScoreRecoveryService, RealExamBoardService, MemoryCardService, AiTutorService, AiTutorLogRepository, BetaMetricsService, TeacherStudentAuthorizationRepository, AdminUserRepository, FeedbackRepository, UserEventRepository, CanonicalEventWriterService, LearningLoopRepository, LearningLoopTriggerService, PracticeRecordRepository, AnswerReceiptRepository, LearningProgressRepository, LearningProfileRepository, KnowledgePointRepository, AssessmentHistoryRepository, PaperRepository, SystemConfigRepository, RuntimeStateRepository, LearningSessionRepository, ReviewScheduleRepository, ExamReviewPlanRepository, OnboardingPlanRepository, CoachSessionRepository, LearningMemoryService, ExamAlignmentService, ExamDiagnosisService, ReviewShadowService, AdminDataQualityService, TaskEvidenceService, LearningImpactService, LearningEvidenceService, RecommendationExposureService, ReviewSemanticsShadowService, ScoreOpportunityService, ScoreCalibrationService, LargeQuestionService, ShadowDecisionChainService, ReviewMasteryShadowService, ReviewMasteryIntegrationService, SpriteMemoryRepository, SpriteMemoryService, ScoreAnchorService, ScoreLossService, TransferProbeService, TransferProbeProjection, PracticePatternService, ErrorPatternService],
})
export class StudyModule {}

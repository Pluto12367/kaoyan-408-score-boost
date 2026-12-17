/**
 * V9 Phase 1 — Daily Coach endpoint.
 *
 * GET /coach/daily-brief composes the today plan with the canonical
 * StudentContext into a single grounded briefing (see
 * docs/v9-phase1-daily-coach-design.md). Read-only; access mirrors
 * StudyController's resolveUserId pattern.
 */

import { Controller, ForbiddenException, Get, Query, UseGuards } from '@nestjs/common';
import type { UserProfile } from '@kaoyan408/shared';
import { buildTodayActions } from '@kaoyan408/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import { RoleGuard } from '../auth/role.guard';
import { Roles } from '../auth/roles.decorator';
import { studyDateKey } from './study-date';
import { buildDailyBrief } from './daily-brief';
import { buildProgressStory } from './progress-narrative';
import { StudentContextQueryService } from './student-context.query.service';
import { StudyService } from './study.service';
import { ScoreCenterService } from '../score-center/service';
import { EffectivenessService } from '../effectiveness/effectiveness.service';
import { LearningSignalService } from '../adaptive/learning-signal.service';
import { detectLearningRisks } from '../adaptive/learning-risk';
import { deriveProactiveInterventions } from '../adaptive/proactive-coach';
import { assignExperimentArm, deriveFeedbackInsights } from './coach-experiments';
import { FeedbackRepository } from './feedback.repository';
import { ReviewShadowService } from './review-shadow.service';
import { TaskEvidenceService } from './task-evidence.service';
import { LearningEvidenceService } from './learning-evidence.service';
import { RecommendationExposureService } from './recommendation-exposure.service';
import { ReviewSemanticsShadowService } from './review-semantics-shadow.service';
import { ScoreOpportunityService } from './score-opportunity.service';
import { ScoreCalibrationService } from './score-calibration.service';
import { ShadowDecisionChainService } from './shadow-decision-chain.service';
import { ReviewMasteryShadowService } from './review-mastery-shadow.service';
import { LearningImpactService } from './learning-impact.service';
import { PracticePatternService } from './practice-pattern.service';
import { ErrorPatternService } from './error-pattern.service';
import { ErrorDiagnosisService } from './error-diagnosis.service';
import { TrainingPrescriptionService } from './training-prescription.service';
import { ForgettingRiskService } from './forgetting-risk.service';
import { ScoreRecoveryService } from './score-recovery.service';
import { RealExamBoardService } from './real-exam-board.service';
import { MemoryCardService } from './memory-card.service';
import { BadRequestException } from '@nestjs/common';

@Controller()
export class DailyBriefController {
  constructor(
    private readonly studyService: StudyService,
    private readonly studentContext: StudentContextQueryService,
    private readonly scoreCenterService?: ScoreCenterService,
    private readonly effectiveness?: EffectivenessService,
    private readonly learningSignals?: LearningSignalService,
    private readonly feedbackRepository?: FeedbackRepository,
    private readonly reviewShadow?: ReviewShadowService,
    private readonly taskEvidence?: TaskEvidenceService,
    private readonly learningImpact?: LearningImpactService,
    private readonly learningEvidence?: LearningEvidenceService,
    private readonly recommendationExposure?: RecommendationExposureService,
    private readonly reviewSemanticsShadow?: ReviewSemanticsShadowService,
    private readonly scoreOpportunity?: ScoreOpportunityService,
    private readonly scoreCalibration?: ScoreCalibrationService,
    private readonly shadowDecisionChain?: ShadowDecisionChainService,
    private readonly reviewMasteryShadow?: ReviewMasteryShadowService,
    private readonly practicePatterns?: PracticePatternService,
    private readonly errorPatterns?: ErrorPatternService,
    private readonly errorDiagnosis?: ErrorDiagnosisService,
    private readonly trainingPrescription?: TrainingPrescriptionService,
    private readonly forgettingRisk?: ForgettingRiskService,
    private readonly scoreRecovery?: ScoreRecoveryService,
    private readonly realExamBoard?: RealExamBoardService,
    private readonly memoryCardService?: MemoryCardService,
  ) {}

  @Get('coach/daily-brief')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getDailyBrief(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    const [plan, context, memoryCardDueCount] = await Promise.all([
      this.studyService.getTodayPlan(userId),
      this.studentContext.getContext(userId),
      this.memoryCardService ? this.memoryCardService.getDueCount(userId) : Promise.resolve(null),
    ]);
    return buildDailyBrief({
      dateKey: studyDateKey(new Date()),
      remainingDays: context.exam.remainingDays,
      streak: context.momentum.studyStreak,
      recentAccuracy: {
        status: context.practice.recentAccuracy.status,
        value: context.practice.recentAccuracy.value,
      },
      review: { dueCount: context.review.dueCount, overdueCount: context.review.overdueCount },
      memoryCards: memoryCardDueCount == null ? null : { dueCount: memoryCardDueCount },
      tasks: plan.priorityTasks.map((task) => ({
        title: task.title,
        minutes: task.minutes,
        reason: task.reason,
        completed: Boolean(task.completed),
      })),
      completedTasks: plan.summary.completedTasks,
      totalTasks: plan.summary.totalTasks,
    });
  }

  /**
   * V9 Phase 5 — proactive coach: risks derived from the canonical student
   * context become at most 2 grounded interventions (headline + actions,
   * evidence-carrying). Pull-based: nothing is pushed; an empty result means
   * "no risk worth surfacing" and the UI stays quiet.
   */
  @Get('coach/proactive')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getProactiveCoach(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    const generatedAt = new Date().toISOString();
    if (!this.learningSignals) {
      return { userId, generatedAt, count: 0, interventions: [], hasRisks: false };
    }
    const { signals } = await this.learningSignals.getLearningSignals(userId);
    const risks = detectLearningRisks(signals);
    const interventions = deriveProactiveInterventions({ signals, risks, asOf: generatedAt }).slice(0, 2);
    return {
      userId,
      generatedAt,
      count: interventions.length,
      hasRisks: risks.length > 0,
      interventions,
    };
  }

  /**
   * V9 Phase 6 — deterministic A/B arm for the current user + experiment.
   * Sticky by hash; the endpoint only labels — features decide what varies.
   */
  @Get('coach/experiment-assignment')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  getExperimentAssignment(
    @CurrentUser() user: UserProfile,
    @Query('key') experimentKey?: string,
    @Query('arms') armsParam?: string,
  ) {
    const key = experimentKey?.trim() || 'default';
    const arms = (armsParam ?? '').split(',').map((arm) => arm.trim()).filter(Boolean);
    const arm = assignExperimentArm(user.id, key, arms.length >= 2 ? arms : ['control', 'variant']);
    return { key, arm };
  }

  /**
   * V9 Phase 6 — feedback reflow: scenes with repeated low ratings become
   * experiment candidates. A signal for the owner, never an auto-change.
   */
  @Get('coach/feedback-insight')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getFeedbackInsight() {
    const records = (await this.feedbackRepository?.list()) ?? [];
    const { candidates, all } = deriveFeedbackInsights(records.map((record) => ({
      scene: record.scene,
      rating: record.rating,
    })));
    return { generatedAt: new Date().toISOString(), total: records.length, candidates, all };
  }

  /**
   * LE-V10 F3 — review shadow baseline: how well the CURRENT scheduler
   * retains knowledge, from facts that already exist. Admin/teacher only;
   * the result carries its own sample-size honesty label.
   */
  @Get('coach/review-shadow')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getReviewShadow() {
    if (!this.reviewShadow) {
      return {
        generatedAt: new Date().toISOString(),
        shadow: null,
        reason: 'store_unavailable',
      };
    }
    const shadow = await this.reviewShadow.getReviewShadow();
    return {
      generatedAt: new Date().toISOString(),
      shadow,
      reason: shadow == null ? 'store_unavailable' : null,
    };
  }

  /**
   * V11-M2 — learning evidence for the student's recently completed tasks:
   * did capability actually change? Read-only projection over completion +
   * practice + mastery facts; self-only access.
   */
  @Get('coach/task-evidence')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getTaskEvidence(@CurrentUser() user: UserProfile) {
    if (!this.taskEvidence) {
      return { generatedAt: new Date().toISOString(), tasks: [], reason: 'store_unavailable' };
    }
    const result = await this.taskEvidence.getRecentCompletedTaskEvidence(user.id);
    if (result == null) {
      return { generatedAt: new Date().toISOString(), tasks: [], reason: 'store_unavailable' };
    }
    return result;
  }

  /**
   * V12-M1 — the learning evidence ledger.
   *
   * Answers, per recorded action, whether anything was actually OBSERVED:
   * activity markers (task completed / marked reviewed) are listed but are
   * explicitly not ability evidence. Self-only: evidence is personal data and
   * this endpoint never accepts a `userId` override.
   */
  @Get('coach/learning-evidence')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getLearningEvidence(@CurrentUser() user: UserProfile, @Query('limit') limit?: string) {
    if (!this.learningEvidence) {
      return {
        generatedAt: new Date().toISOString(),
        records: [],
        summary: null,
        reason: 'store_unavailable',
      };
    }
    const parsedLimit = limit != null && /^\d+$/.test(limit) ? Number(limit) : undefined;
    const result = await this.learningEvidence.list(user.id, { limit: parsedLimit });
    if (result == null) {
      return {
        generatedAt: new Date().toISOString(),
        records: [],
        summary: null,
        reason: 'store_unavailable',
      };
    }
    return result;
  }

  /**
   * V12-M2a — recommendation exposure funnel (EB-3).
   *
   * Separates "the engine generated a recommendation" from "the student saw
   * it". When exposure telemetry has never arrived the funnel says so and
   * reports no exposure number at all, instead of inventing a zero.
   * Self-only: recommendation history is personal data.
   */
  @Get('coach/recommendation-funnel')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRecommendationFunnel(
    @CurrentUser() user: UserProfile,
    @Query('windowDays') windowDays?: string,
    @Query('limit') limit?: string,
  ) {
    if (!this.recommendationExposure) {
      return { generatedAt: new Date().toISOString(), funnel: null, reason: 'store_unavailable' };
    }
    const result = await this.recommendationExposure.getFunnel(user.id, {
      windowDays: parsePositiveInt(windowDays),
      limit: parsePositiveInt(limit),
    });
    if (result == null) {
      return { generatedAt: new Date().toISOString(), funnel: null, reason: 'store_unavailable' };
    }
    return result;
  }

  /**
   * V12-M3 Phase B — review semantics shadow (NON-AUTHORITATIVE).
   *
   * Replays a student's observed review history under the PROPOSED unified
   * semantics (reviews feed the same EMA as practice) and compares it with what
   * is stored, plus a time-aware retention against the stored constant.
   * Read-only; switching production semantics needs owner approval.
   * teacher/admin only — this is a model-quality instrument, not student UI.
   */
  @Get('coach/review-semantics-shadow')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getReviewSemanticsShadow(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('windowDays') windowDays?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.reviewSemanticsShadow) {
      return { generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    const result = await this.reviewSemanticsShadow.getShadow(userId, {
      windowDays: parsePositiveInt(windowDays),
    });
    if (result == null) {
      return { generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    return { userId, ...result };
  }

  /**
   * V12-M4 — score opportunity shadow (NON-AUTHORITATIVE).
   *
   * "With limited time right now, which weak point is most worth training?"
   * The recommendation engine stays the authoritative ranking; this shadow adds
   * recoverability and benefit-per-unit-time, and refuses to emit a score when a
   * required factor has no real data behind it.
   * teacher/admin only — a model-quality instrument, not student UI.
   */
  @Get('coach/score-opportunity')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getScoreOpportunity(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('top') top?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.scoreOpportunity) {
      return { generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    const result = await this.scoreOpportunity.getOpportunities(userId, {
      top: parsePositiveInt(top),
    });
    if (result == null) {
      return { generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    return { userId, ...result };
  }

  /**
   * V12-M5 — real score calibration (EB-4, NON-AUTHORITATIVE).
   *
   * Pairs the score the system would have predicted before each recorded
   * assessment with the score actually recorded, then reports MAE / signed bias
   * / range coverage once the sample floor is met.
   *
   * Prediction, evidence and outcome stay three separate things: the response
   * carries the prediction range, the facts it rested on, and the real score —   * never a merged number. Below the floor the calibration reports
   * insufficient_data rather than a mean over too few pairs.
   * teacher/admin only — a model-quality instrument, not student UI.
   */
  @Get('coach/score-calibration')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getScoreCalibration(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.scoreCalibration) {
      return { generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    const result = await this.scoreCalibration.getCalibration(userId);
    if (result == null) {
      return { generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    return { userId, ...result };
  }

  /**
   * V12-M3 — Shadow Decision Chain (NON-AUTHORITATIVE).
   *
   * Carries the unified-mastery shadow all the way downstream: mastery →
   * priority → opportunity → recommendation ranking, with per-node attribution
   * back to the review that caused the divergence. Both paths run the SAME
   * production primitives on the SAME student-scoped universe.
   *
   * Reads only. No mastery, schedule, recommendation or event is written, and
   * production semantics are untouched — this produces the evidence for the
   * Phase C decision, not the decision.
   * teacher/admin only — a model-quality instrument, not student UI.
   */
  @Get('coach/shadow-decision-chain')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getShadowDecisionChain(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('windowDays') windowDays?: string,
    @Query('maxItems') maxItems?: string,
    @Query('shadowModel') shadowModel?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.shadowDecisionChain) {
      return { generatedAt: new Date().toISOString(), chain: null, reason: 'store_unavailable' };
    }
    const chain = await this.shadowDecisionChain.getChain(userId, {
      windowDays: parsePositiveInt(windowDays),
      maxItems: parsePositiveInt(maxItems),
      // 'candidate' selects the direction-preserving candidate; anything else
      // keeps the production transition. The candidate is a comparison input,
      // never a default.
      shadowModel: shadowModel === 'candidate' ? 'direction_preserving' : 'production',
    });
    if (chain == null) {
      return { generatedAt: new Date().toISOString(), chain: null, reason: 'store_unavailable' };
    }
    // The chain already carries userId; spreading it avoids declaring it twice.
    return { ...chain };
  }

  /**
   * V12-M3 — Review → Unified Mastery Shadow (NON-AUTHORITATIVE).
   *
   * The product gap this closes: `applyReview` never reaches the ability
   * estimate, so an observed redo outcome (STRONG evidence per V12-M1) is
   * invisible to mastery. This endpoint runs the whole missing link as a shadow:
   *
   *   Review Attempt → Evidence Receipt → Evidence Projection
   *     → per-event mastery trajectory
   *     → priority / opportunity / recommendation ranking (reused chain)
   *
   * Every artefact is marked non-authoritative. No table is written, the
   * authoritative writer is never called, and mastery semantics are not
   * switched — this produces the evidence for an owner decision, not the
   * decision.
   *
   * teacher/admin only — a model-quality instrument, not student UI.
   */
  @Get('coach/review-mastery-shadow')
  @UseGuards(RoleGuard)
  @Roles('teacher', 'admin')
  async getReviewMasteryShadow(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('windowDays') windowDays?: string,
    @Query('shadowModel') shadowModel?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.reviewMasteryShadow) {
      return { userId, generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    const result = await this.reviewMasteryShadow.getShadow(userId, {
      windowDays: parsePositiveInt(windowDays),
      shadowModel: shadowModel === 'candidate' ? 'direction_preserving' : 'production',
    });
    if (result == null) {
      return { userId, generatedAt: new Date().toISOString(), result: null, reason: 'store_unavailable' };
    }
    // `result` is always present, so the unavailable and available shapes agree
    // and a caller never has to distinguish "missing" from "flattened".
    return { userId, result };
  }

  /** V11-M4.2 — mastery calibration shadow: stored mastery vs observed accuracy. */
  @Get('coach/mastery-calibration')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getMasteryCalibration(@CurrentUser() user: UserProfile) {
    if (!this.learningImpact) {
      return { generatedAt: new Date().toISOString(), entries: [], reason: 'store_unavailable' };
    }
    const result = await this.learningImpact.getMasteryCalibration(user.id);
    if (result == null) {
      return { generatedAt: new Date().toISOString(), entries: [], reason: 'store_unavailable' };
    }
    return result;
  }

  /** V11-M4.3 — outcome tracking: did recent recommendations help? */
  @Get('coach/outcome-tracking')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getOutcomeTracking(@CurrentUser() user: UserProfile) {
    if (!this.learningImpact) {
      return { generatedAt: new Date().toISOString(), interventions: [], reason: 'store_unavailable' };
    }
    const result = await this.learningImpact.getOutcomeTracking(user.id);
    if (result == null) {
      return { generatedAt: new Date().toISOString(), interventions: [], reason: 'store_unavailable' };
    }
    return result;
  }

  /**
   * G1.6 — behaviour-pattern read model feeding the wrong-usage guardrails
   * (task §8 A–G). READ-ONLY and self-only; detection and thresholds live in
   * the shared pure module so the API cannot drift from the UI. Returns
   * `storeAvailable: false` instead of inventing signals when there is no store.
   */
  @Get('coach/practice-patterns')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getPracticePatterns(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.practicePatterns) {
      return {
        userId,
        generatedAt: new Date().toISOString(),
        storeAvailable: false,
        reason: 'store_unavailable',
        windowDays: 14,
        signals: [],
        basis: { attempts: 0, sessions: 0, probeExpired: 0, probeEvents: 0, assessments: 0 },
      };
    }
    return this.practicePatterns.getPracticePatterns(userId);
  }

  /** V13-A1 — read-only "why wrong" projection over OBSERVED attempt facts. */
  @Get('coach/error-patterns')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getErrorPatterns(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('days') days?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.errorPatterns) {
      return {
        userId,
        generatedAt: new Date().toISOString(),
        storeAvailable: false,
        reason: 'store_unavailable',
        window: { days: 7, from: null, to: null },
        totals: { wrongCount: 0, attributedCount: 0, nodeUnattributedCount: 0, unclassifiedCount: 0 },
        attemptsCounted: 0,
        patterns: [],
        byReason: [],
      };
    }
    const parsed = days ? Number.parseInt(days, 10) : NaN;
    return this.errorPatterns.getErrorPatterns(userId, { days: Number.isNaN(parsed) ? undefined : parsed });
  }

  /** V13-A2 — "what to diagnose first": wrong evidence × ScoreLoss, prioritized. */
  @Get('coach/error-diagnosis')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getErrorDiagnosis(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('days') days?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.errorDiagnosis) {
      return {
        userId,
        generatedAt: new Date().toISOString(),
        storeAvailable: false,
        reason: 'store_unavailable',
        window: { days: 7, from: null, to: null },
        summary: { wrongCount: 0, observedLostScore: 0, proxyLostScore: 0, pricedQuestions: 0, unpricedQuestions: 0 },
        dataStatus: 'EMPTY',
        findings: [],
      };
    }
    const parsed = days ? Number.parseInt(days, 10) : NaN;
    return this.errorDiagnosis.getErrorDiagnosis(userId, { days: Number.isNaN(parsed) ? undefined : parsed });
  }

  /** V13 PHASE 5 — executable training ladder for the top diagnostic finding. */
  @Get('coach/training-prescription')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getTrainingPrescription(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('days') days?: string,
    @Query('nodeId') nodeId?: string,
    @Query('questionSubtype') questionSubtype?: string,
    @Query('reasonCode') reasonCode?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    const parsed = days ? Number.parseInt(days, 10) : NaN;
    if (!this.trainingPrescription) {
      return {
        userId,
        generatedAt: new Date().toISOString(),
        storeAvailable: false,
        reasonUnavailable: 'store_unavailable',
        dataStatus: 'EMPTY',
        target: null,
        reason: '存储不可用，无法生成处方。',
        difficultyAnchor: null,
        reviewEmphasis: false,
        ladder: [],
      };
    }
    return this.trainingPrescription.getTrainingPrescription(userId, {
      days: Number.isNaN(parsed) ? undefined : parsed,
      nodeId,
      questionSubtype,
      reasonCode,
    });
  }

  /**
   * LEARNING-LOOP-001 B2-c 接线 — 首页学习就绪状态机需要的两项事实。
   *
   * 只返回前端无法可靠取得的部分：客观口径作答计数（不能复用未按 gradingMode
   * 过滤的 `practice.totalCount`）与 canonical 考试日期（`UserProfile` 不含）。
   * 只读投影，零写方。无库时两项均为 null（未知，不折算成 0）。
   */
  @Get('coach/study-readiness')
  @UseGuards(RoleGuard)
  @Roles('student')
  getStudyReadiness(@CurrentUser() user: UserProfile) {
    return this.studentContext.getReadinessFacts(user.id);
  }

  /**
   * V14 ③（Owner 批准 D-T-1/2，2026-09-27）— 「今天做什么」：处方 + 到期复习 + 错题到期
   * 合并为 ≤limit 条带原因串的动作。只读投影（D-T-1）——不建 StudyTask、零写方；
   * reason 只引用证据字段原文，可溯源。
   */
  @Get('coach/today-actions')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getTodayActions(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('limit') limit?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    const parsedLimit = limit ? Number.parseInt(limit, 10) : NaN;
    const effectiveLimit = Number.isNaN(parsedLimit) ? 3 : parsedLimit;

    const [prescription, diagnosis, memoryCardDueCount] = await Promise.all([
      this.trainingPrescription
        ? this.trainingPrescription.getTrainingPrescription(userId)
        : Promise.resolve(null),
      this.errorDiagnosis ? this.errorDiagnosis.getErrorDiagnosis(userId) : Promise.resolve(null),
      this.memoryCardService ? this.memoryCardService.getDueCount(userId) : Promise.resolve(null),
    ]);
    const dueReviews = this.studyService.getDueReviews(userId);
    const wrongSummary = this.studyService.getWrongQuestionSummary(userId);
    const finding = diagnosis?.findings?.[0] ?? null;

    return buildTodayActions({
      limit: effectiveLimit,
      memoryCards: { dueCount: memoryCardDueCount },
      prescription: prescription && prescription.storeAvailable
        ? {
          dataStatus: prescription.dataStatus,
          target: prescription.target
            ? {
              nodeId: prescription.target.nodeId,
              questionSubtype: prescription.target.questionSubtype,
              reasonLabel: prescription.target.reasonLabel,
            }
            : null,
          ladder: prescription.ladder.map((step) => ({
            order: step.order,
            stage: step.stage,
            label: step.label,
            status: step.status,
            questionCount: step.questionCount,
            reason: step.reason,
            questionIds: step.questionIds,
          })),
          reason: prescription.reason,
        }
        : null,
      dueReviews: { count: dueReviews.dueCount, questions: dueReviews.items.slice(0, 2) },
      wrongSummary: {
        pendingCount: Number(wrongSummary.pendingCount ?? 0),
        newestAt: null,
      },
      finding: finding
        ? {
          nodeId: finding.nodeId,
          questionSubtype: finding.questionSubtype,
          reasonLabel: finding.reasonLabel,
          count: finding.count,
          observedLostScore: finding.observedLostScore,
        }
        : null,
    });
  }

  /** PHASE 9 — "失分追回来了吗": loss evidence × re-attempt outcomes (read-only). */
  @Get('coach/score-recovery')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getScoreRecovery(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('days') days?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.scoreRecovery) {
      return {
        userId,
        generatedAt: new Date().toISOString(),
        storeAvailable: false,
        reason: 'store_unavailable',
        dataStatus: 'EMPTY',
        summary: { questions: 0 },
        rows: [],
        nodes: [],
      };
    }
    const parsed = days ? Number.parseInt(days, 10) : NaN;
    return this.scoreRecovery.getScoreRecovery(userId, { days: Number.isNaN(parsed) ? undefined : parsed });
  }

  /**
   * V14 ①（D-V 批准 2026-09-27）— 提分账本声明（两层口径 + D-V-2 样本门槛）。
   * RULE-11：输出是"失分被追回的测量"，绝不称 Verified Score Gain。
   */
  @Get('coach/recovery-evidence')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRecoveryEvidence(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('days') days?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    const parsed = days ? Number.parseInt(days, 10) : NaN;
    if (!this.scoreRecovery) {
      return {
        userId, generatedAt: new Date().toISOString(), storeAvailable: false, reason: 'store_unavailable',
        windowDays: 30, claims: [], proxyClaims: [],
        summary: { observedRecovered: 0, proxyRecovered: 0, unpricedRecovered: 0, recoveredCandidates: 0, insufficient: true, minSamples: 3 },
        footnote: '挽回分 = 失分被后续正确作答追回的测量值，不是成绩预测。',
      };
    }
    return this.scoreRecovery.getRecoveryEvidence(userId, { days: Number.isNaN(parsed) ? undefined : parsed });
  }

  /** PHASE 7 — "会了但快忘了": decay risk over learned nodes (read-only). */
  @Get('coach/forgetting-risk')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getForgettingRisk(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.forgettingRisk) {
      return {
        userId,
        generatedAt: new Date().toISOString(),
        storeAvailable: false,
        reason: 'store_unavailable',
        dataStatus: 'EMPTY',
        summary: { learnedNodes: 0, atRiskCount: 0, overdueCount: 0, dueSoonCount: 0, insufficientDataCount: 0 },
        rows: [],
      };
    }
    return this.forgettingRisk.getForgettingRisk(userId);
  }

  private resolveUserId(user: UserProfile, viewUserId?: string): string {
    if (!viewUserId || viewUserId === user.id) return user.id;
    if (user.role === 'admin') return viewUserId;
    if (user.role === 'teacher') {
      this.studyService.assertTeacherAuthorizedForStudent(user.id, viewUserId);
      return viewUserId;
    }
    throw new ForbiddenException('You can only access your own data');
  }

  /** V9 Phase 3 — coach-voiced week-over-week progress story. */
  @Get('coach/progress-narrative')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getProgressNarrative(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
  ) {
    const userId = this.resolveUserId(user, viewUserId);
    const [context, trend, interventions] = await Promise.all([
      this.studentContext.getContext(userId),
      this.scoreCenterService?.getMasteryTrend(userId, 14) ?? null,
      this.effectiveness?.getInterventions(userId) ?? null,
    ]);
    const story = buildProgressStory({
      masterySeries: trend?.overall ?? [],
      accuracyTrend: {
        status: context.practice.recentAccuracy.status,
        value: context.practice.recentAccuracy.value,
        baseline: context.practice.recentAccuracy.baseline,
      },
      gatesPassed: interventions
        ? interventions.events.filter((view) => view.outcomeCorrelation.matched).length
        : 0,
      resolvedCount: context.review.resolvedCount,
      streak: context.momentum.studyStreak,
    });
    return { userId, generatedAt: new Date().toISOString(), ...story };
  }

  /** V14-R4-A — per-year real-exam battle board (self-scope read projection). */
  @Get('coach/real-exam-board')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamBoard(
    @CurrentUser() user: UserProfile,
    @Query('userId') viewUserId?: string,
    @Query('year') year?: string,
  ) {
    const parsedYear = Number.parseInt(year ?? '', 10);
    if (!year || !Number.isInteger(parsedYear) || parsedYear < 2009 || parsedYear > 2100) {
      throw new BadRequestException('year must be an integer between 2009 and 2100');
    }
    const userId = this.resolveUserId(user, viewUserId);
    if (!this.realExamBoard) {
      return { year: parsedYear, storeAvailable: false, slots: [], summary: { total: 0, answeredCount: 0, correctCount: 0, wrongCount: 0, totalScore: 0 }, novelKps: [], returningKps: [] };
    }
    return this.realExamBoard.getBoard(userId, parsedYear);
  }

  /** V14-R4-A — real-exam dashboard (public statistics, no personal data). */
  @Get('coach/real-exam-dashboard')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamDashboard() {
    if (!this.realExamBoard) {
      return { storeAvailable: false, years: [], totalQuestions: 0, knowledgePointsTested: 0, knowledgePointsTotal: 0, coveragePct: null, topKps: [] };
    }
    return this.realExamBoard.getDashboard();
  }

  /** V14-R4-A — exam-frequency map (four levels by years tested). */
  @Get('coach/real-exam-frequency')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamFrequency(@Query('subject') subject?: string) {
    const trimmed = subject?.trim() || undefined;
    if (!this.realExamBoard) {
      return { storeAvailable: false, subject: trimmed ?? null, levels: { high: 0, mid: 0, low: 0, cold: 0 }, rows: [] };
    }
    return this.realExamBoard.getFrequency(trimmed);
  }

  /** V14-R4-A — syllabus nodes never covered by any real exam (大纲漏网). */
  @Get('coach/real-exam-uncovered')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamUncovered() {
    if (!this.realExamBoard) {
      return { storeAvailable: false, total: 0, nodes: [] };
    }
    return this.realExamBoard.getUncovered();
  }

  /** V14-R4-C — 章节命题图谱（章节×年份分值矩阵，PRIMARY 标签口径）。 */
  @Get('coach/real-exam-chapters')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamChapters() {
    if (!this.realExamBoard) {
      return { storeAvailable: false, yearAxis: [], chapters: [] };
    }
    return this.realExamBoard.getChapterMap();
  }

  /** V14-R4-C — 命题轨迹（曾高频且近 3 年沉默的考点）。 */
  @Get('coach/real-exam-trajectory')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamTrajectory() {
    if (!this.realExamBoard) {
      return { storeAvailable: false, currentYear: new Date().getFullYear(), rows: [] };
    }
    return this.realExamBoard.getTrajectory();
  }

  /** V14-R4-C — 难题榜（真题全站实测错误率 TOP，样本 ≥2）。 */
  @Get('coach/real-exam-hard')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getRealExamHard() {
    if (!this.realExamBoard) {
      return { storeAvailable: false, minAttempts: 2, total: 0, rows: [] };
    }
    return this.realExamBoard.getHardQuestions();
  }
}

/** Parse a query-string integer defensively; anything else means "use default". */
function parsePositiveInt(value: string | undefined): number | undefined {
  if (value == null || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

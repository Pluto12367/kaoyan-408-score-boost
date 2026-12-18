import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildTrainingPrescription,
  estimateRetention,
  REVIEW_INTERVAL_DAYS,
  type ErrorDiagnosisRow,
  type PrescriptionAvailability,
  type PrescriptionAvailabilityIds,
  type TrainingPrescription,
} from '@kaoyan408/shared';
import { ErrorDiagnosisService } from './error-diagnosis.service';

/**
 * V13 PHASE 5 — Training Prescription service (read-only).
 *
 * Takes the top Diagnostic Finding (or an explicitly selected one) and builds
 * an executable ladder against the REAL question bank:
 *
 *   finding → mastery state + real content availability → ladder
 *
 * Content availability is counted through the SAME two-tier node resolution the
 * rest of the system uses (direct QuestionKnowledgeNodeTag rows + the
 * QuestionKnowledgePoint → KnowledgePointNodeMap bridge), so the counts reflect
 * production-shaped data, not a single tagging style.
 *
 * Boundaries: read-only; no task/action creation (recommendation behaviour is
 * Owner-Gated); no mastery writes; variant capability is probed honestly and a
 * missing capability produces an explicit UNAVAILABLE step.
 */

export interface TrainingPrescriptionView extends TrainingPrescription {
  readonly userId: string;
  readonly generatedAt: string;
  readonly storeAvailable: boolean;
  readonly reasonUnavailable?: string;
}

const MAX_TAG_ROWS = 2000;

@Injectable()
export class TrainingPrescriptionService {
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly errorDiagnosis?: ErrorDiagnosisService,
  ) {}

  get enabled(): boolean {
    return Boolean(process.env.DATABASE_URL && this.prisma && this.errorDiagnosis?.enabled);
  }

  async getTrainingPrescription(
    userId: string,
    options: { days?: number; nodeId?: string; questionSubtype?: string; reasonCode?: string } = {},
    now: Date = new Date(),
  ): Promise<TrainingPrescriptionView> {
    const generatedAt = now.toISOString();
    if (!this.enabled) {
      return {
        userId,
        generatedAt,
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

    const diagnosis = await this.errorDiagnosis!.getErrorDiagnosis(userId, { days: options.days }, now);
    const selected = this.selectFinding(diagnosis.findings, options);
    if (!selected) {
      const empty = buildTrainingPrescription({
        now: generatedAt,
        windowDays: diagnosis.window.days,
        finding: null,
        masteryState: null,
        available: { basic: 0, medium: 0, hard: 0, sameSubtype: 0 },
        variantAvailable: false,
        reviewIntervalDays: REVIEW_INTERVAL_DAYS,
      });
      return { userId, generatedAt, storeAvailable: true, ...empty };
    }

    const [masteryRow, availability] = await Promise.all([
      this.prisma!.userKnowledgeMastery.findUnique({
        where: { userId_knowledgeNodeId: { userId, knowledgeNodeId: selected.nodeId } },
        // NOTE (2026-09-18): retention is computed LIVE from the review facts.
        // The stored `retention` column only ever holds 1 (applyReview) or null
        // (never reviewed) — see score-center/repository.ts:200-201 — so
        // reading it made the review-emphasis branch unreachable in production.
        // The shared `estimateRetention` formula is the same one
        // forgetting-risk / the priority engine are meant to read.
        select: { mastery: true, recentAccuracy: true, attempts: true, lastReviewedAt: true, stabilityDays: true },
      }),
      this.countAvailable(selected.nodeId, selected.questionSubtype),
    ]);
    const masteryState = masteryRow
      ? {
          mastery: masteryRow.mastery,
          recentAccuracy: masteryRow.recentAccuracy,
          attempts: masteryRow.attempts,
          retention: masteryRow.lastReviewedAt && masteryRow.stabilityDays != null
            ? estimateRetention(masteryRow.lastReviewedAt, masteryRow.stabilityDays, now)
            : null,
        }
      : null;

    const prescription = buildTrainingPrescription({
      now: generatedAt,
      windowDays: diagnosis.window.days,
      finding: selected,
      masteryState,
      available: availability.counts,
      availableIds: availability.ids,
      // Honest capability probe: AI variants require a configured provider and
      // teacher confirmation before a student can answer them.
      variantAvailable: Boolean(process.env.AI_API_KEY),
      reviewIntervalDays: REVIEW_INTERVAL_DAYS,
    });
    return { userId, generatedAt, storeAvailable: true, ...prescription };
  }

  private selectFinding(
    findings: readonly ErrorDiagnosisRow[],
    options: { nodeId?: string; questionSubtype?: string; reasonCode?: string },
  ): ErrorDiagnosisRow | null {
    if (options.nodeId) {
      return findings.find((row) =>
        row.nodeId === options.nodeId
        && (!options.questionSubtype || row.questionSubtype === options.questionSubtype)
        && (!options.reasonCode || row.reasonCode === options.reasonCode)) ?? null;
    }
    return findings[0] ?? null;
  }

  /** Real, current-bank counts + the IDs behind them for the finding's node. */
  private async countAvailable(
    nodeId: string,
    questionSubtype: string,
  ): Promise<{ counts: PrescriptionAvailability; ids: PrescriptionAvailabilityIds }> {
    const prisma = this.prisma!;
    const emptyIds: PrescriptionAvailabilityIds = { basic: [], medium: [], hard: [], sameSubtype: [] };
    const [directTags, bridgeMaps] = await Promise.all([
      prisma.questionKnowledgeNodeTag.findMany({
        where: { knowledgeNodeId: nodeId },
        take: MAX_TAG_ROWS,
        select: { questionId: true },
      }),
      prisma.knowledgePointNodeMap.findMany({
        where: { knowledgeNodeId: nodeId },
        take: MAX_TAG_ROWS,
        select: { knowledgePointId: true },
      }),
    ]);
    const viaKnowledgePoints = bridgeMaps.length > 0
      ? await prisma.questionKnowledgePoint.findMany({
        where: { knowledgePointId: { in: [...new Set(bridgeMaps.map((row) => row.knowledgePointId))] } },
        take: MAX_TAG_ROWS,
        select: { questionId: true },
      })
      : [];
    const questionIds = [...new Set([
      ...directTags.map((row) => row.questionId),
      ...viaKnowledgePoints.map((row) => row.questionId),
    ])];
    if (questionIds.length === 0) {
      return { counts: { basic: 0, medium: 0, hard: 0, sameSubtype: 0 }, ids: emptyIds };
    }

    const questions = await prisma.question.findMany({
      where: { id: { in: questionIds }, isCurrent: true },
      take: MAX_TAG_ROWS,
      select: { id: true, difficulty: true, questionSubtype: true },
    });
    const matchesSubtype = (subtype: string | null) =>
      questionSubtype === 'unknown' || subtype === questionSubtype;
    const counts: PrescriptionAvailability = { basic: 0, medium: 0, hard: 0, sameSubtype: 0 };
    const ids: { basic: string[]; medium: string[]; hard: string[]; sameSubtype: string[] } = {
      basic: [], medium: [], hard: [], sameSubtype: [],
    };
    for (const question of questions) {
      if (!matchesSubtype(question.questionSubtype)) continue;
      counts.sameSubtype += 1;
      ids.sameSubtype.push(question.id);
      if (question.difficulty === 'BASIC') { counts.basic += 1; ids.basic.push(question.id); }
      else if (question.difficulty === 'MEDIUM') { counts.medium += 1; ids.medium.push(question.id); }
      else if (question.difficulty === 'HARD') { counts.hard += 1; ids.hard.push(question.id); }
    }
    return { counts, ids };
  }
}

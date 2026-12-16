import { isPublicDeployEnv } from '../auth/auth-environment';
import { Injectable } from '@nestjs/common';
import {
  Difficulty,
  QuestionType,
  Subject as PrismaSubject,
  UserRole,
} from '@prisma/client';
import type {
  KnowledgePoint,
  ConfidenceLevel,
  MistakeReason,
  PracticeRecord,
  Question,
  UserProfile,
} from '@kaoyan408/shared';
import { computeContentFingerprint } from '@kaoyan408/shared/questionImport.server';
import { normalizeMistakeReason } from '@kaoyan408/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class PracticeRecordRepository {
  constructor(private readonly prisma: PrismaService) {}

  get enabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  async initialize(input: {
    user: UserProfile;
    knowledgePoints: KnowledgePoint[];
    questions: Question[];
    seedRecords: PracticeRecord[];
  }): Promise<PracticeRecord[]> {
    if (isPublicDeployEnv()) {
      if (!this.enabled) throw new Error('PostgreSQL is required for study records');
      return this.listAll();
    }
    if (!this.enabled) return input.seedRecords;

    await this.prisma.user.upsert({
      where: { id: input.user.id },
      create: {
        id: input.user.id,
        name: input.user.name,
        role: UserRole.STUDENT,
        targetSchool: input.user.targetSchool,
        targetScore: input.user.targetScore,
        currentScore: input.user.currentScore,
        dailyHours: input.user.dailyHours,
        remainingDays: input.user.remainingDays,
      },
      update: {
        name: input.user.name,
        targetSchool: input.user.targetSchool,
        targetScore: input.user.targetScore,
        currentScore: input.user.currentScore,
        dailyHours: input.user.dailyHours,
        remainingDays: input.user.remainingDays,
      },
    });

    for (const point of input.knowledgePoints) {
      await this.prisma.knowledgePoint.upsert({
        where: { id: point.id },
        create: {
          id: point.id,
          subject: mapSubject(point.id),
          chapter: point.chapter,
          title: point.title,
          importance: point.importance,
          frequency: point.frequency,
          prerequisites: point.prerequisites,
        },
        update: {
          subject: mapSubject(point.id),
          chapter: point.chapter,
          title: point.title,
          importance: point.importance,
          frequency: point.frequency,
          prerequisites: point.prerequisites,
        },
      });
    }

    for (const question of input.questions) {
      await this.prisma.$transaction(async (tx) => {
        const existing = await tx.question.findUnique({ where: { id: question.id }, select: { id: true } });
        if (existing) return;
        await tx.question.create({
          data: {
            id: question.id,
            family: { create: {} },
            versionNumber: 1,
            isCurrent: true,
            contentFingerprint: computeContentFingerprint(question),
            stem: question.stem,
            options: question.options,
            answer: question.answer,
            analysis: question.analysis,
            difficulty: mapDifficulty(question.difficulty),
            type: mapQuestionType(question.type),
            source: question.source,
            year: question.year,
            expectedTimeSec: question.expectedTimeSec,
            knowledgePoints: {
              create: question.knowledgePointIds.map((knowledgePointId) => ({ knowledgePointId })),
            },
          },
        });
      });
    }

    // Seed records are demo data tied to the built-in question catalog. When
    // the database already contains an imported bank (for example when a fresh
    // database is populated with `npm run questions:import` before the first
    // API boot), the built-in questions may not exist, so those seed records
    // must be skipped instead of failing the startup with a foreign key error.
    const seedQuestionIds = new Set(input.questions.map((question) => question.id));
    for (const record of input.seedRecords) {
      if (!seedQuestionIds.has(record.questionId)) continue;
      await this.prisma.practiceRecord.upsert({
        where: { id: record.id },
        create: toPrismaRecord(record),
        update: {},
      });
    }

    return this.listAll();
  }

  async save(record: PracticeRecord, tx?: Prisma.TransactionClient): Promise<PracticeRecord> {
    if (!this.enabled) return record;

    const db = tx ?? this.prisma;
    const saved = await db.practiceRecord.create({ data: toPrismaRecord(record) });
    return {
      ...record,
      id: saved.id,
      submittedAt: saved.submittedAt.toISOString(),
    };
  }

  async listByUser(userId: string): Promise<PracticeRecord[]> {
    if (!this.enabled) return [];

    const records = await this.prisma.practiceRecord.findMany({
      where: { userId },
      orderBy: { submittedAt: 'asc' },
    });
    return records.map(toDomainRecord);
  }

  async listAll(): Promise<PracticeRecord[]> {
    if (!this.enabled) return [];

    const records = await this.prisma.practiceRecord.findMany({
      orderBy: { submittedAt: 'asc' },
    });
    return records.map(toDomainRecord);
  }
}

function toDomainRecord(record: {
  id: string;
  userId: string;
  questionId: string;
  knowledgePointId: string;
  selectedAnswer: string | null;
  correct: boolean;
  timeSpentSec: number;
  expectedTimeSec: number;
  mistakeReason: string | null;
  submittedAt: Date;
  sessionId: string | null;
  actionId?: string | null;
  gradingMode: string;
  selfScore: number | null;
  maxScore: number | null;
  confidence: string | null;
  usedHint: boolean;
  answerModified: boolean;
  variantQuestionId: string | null;
  knowledgePointIds: string[];
}): PracticeRecord {
  return {
      id: record.id,
      userId: record.userId,
      questionId: record.questionId,
      knowledgePointId: record.knowledgePointId,
      selectedAnswer: record.selectedAnswer ?? undefined,
      correct: record.correct,
      timeSpentSec: record.timeSpentSec,
      expectedTimeSec: record.expectedTimeSec,
      mistakeReason: mapMistakeReason(record.mistakeReason),
      submittedAt: record.submittedAt.toISOString(),
      sessionId: record.sessionId ?? undefined,
      actionId: record.actionId ?? undefined,
      // V14 ②（D-A 批准）：ai_assisted_self 随链透传（DB 列为 String，无枚举约束）。
      gradingMode: record.gradingMode === 'self_assessed' || record.gradingMode === 'ai_assisted_self'
        ? record.gradingMode
        : 'objective',
      selfScore: record.selfScore ?? undefined,
      maxScore: record.maxScore ?? undefined,
      confidence: mapConfidence(record.confidence),
      usedHint: record.usedHint,
      answerModified: record.answerModified,
      variantQuestionId: record.variantQuestionId ?? undefined,
      knowledgePointIds: record.knowledgePointIds.length ? record.knowledgePointIds : undefined,
    };
}

export function toPrismaRecord(record: PracticeRecord) {
  return {
    id: record.id,
    userId: record.userId,
    questionId: record.questionId,
    knowledgePointId: record.knowledgePointId,
    selectedAnswer: record.selectedAnswer,
    correct: record.correct,
    timeSpentSec: record.timeSpentSec,
    expectedTimeSec: record.expectedTimeSec,
    mistakeReason: record.mistakeReason,
    submittedAt: new Date(record.submittedAt),
      sessionId: record.sessionId,
      actionId: record.actionId ?? null,
    gradingMode: record.gradingMode ?? 'objective',
    selfScore: record.selfScore,
    maxScore: record.maxScore,
    confidence: record.confidence,
    usedHint: record.usedHint,
    answerModified: record.answerModified,
    variantQuestionId: record.variantQuestionId,
    knowledgePointIds: record.knowledgePointIds ?? [],
  };
}

function mapSubject(knowledgePointId: string): PrismaSubject {
  if (knowledgePointId.startsWith('ds-')) return PrismaSubject.DATA_STRUCTURE;
  if (knowledgePointId.startsWith('co-')) return PrismaSubject.COMPUTER_ORGANIZATION;
  if (knowledgePointId.startsWith('os-')) return PrismaSubject.OPERATING_SYSTEM;
  return PrismaSubject.COMPUTER_NETWORK;
}

function mapDifficulty(difficulty: Question['difficulty']): Difficulty {
  if (difficulty === '基础') return Difficulty.BASIC;
  if (difficulty === '困难') return Difficulty.HARD;
  return Difficulty.MEDIUM;
}

function mapQuestionType(type: Question['type']): QuestionType {
  if (type === '综合题') return QuestionType.COMPREHENSIVE;
  if (type === '判断题') return QuestionType.JUDGEMENT;
  return QuestionType.SINGLE_CHOICE;
}

const CONFIDENCE_LEVELS = ['确定', '不确定', '完全不会'] as const;

function mapConfidence(value: string | null): ConfidenceLevel | undefined {
  if (value && (CONFIDENCE_LEVELS as readonly string[]).includes(value)) return value as ConfidenceLevel;
  return undefined;
}

function mapMistakeReason(value: string | null): MistakeReason | null {
  return normalizeMistakeReason(value);
}

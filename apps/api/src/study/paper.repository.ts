import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Question } from '@kaoyan408/shared';
import { PrismaService } from '../prisma/prisma.service';

export interface PersistedPaper {
  id: string;
  title: string;
  paperType: PersistedPaperType;
  questionCount: number;
  knowledgePointIds: string[];
  questions: Question[];
  estimatedMinutes: number;
  createdBy: string;
  createdAt: string;
}

export type PersistedPaperType = '模拟卷' | '阶段卷' | '专项卷';

export const PAPER_PUBLICATION_KEY_PREFIX = 'paper-publication:v1:';
export const PAPER_PUBLICATION_SCOPE = 'all_students';

export interface TrustedPaperCreator {
  id: string;
  role: 'teacher' | 'admin';
}

export interface PaperPublicationRecord {
  version: 1;
  paperId: string;
  creatorId: string;
  creatorRole: 'teacher' | 'admin';
  createdAt: string;
  status: 'draft' | 'published' | 'revoked';
  publisherId: string | null;
  publishedAt: string | null;
  scope: 'all_students' | null;
  revokedBy: string | null;
  revokedAt: string | null;
  revision: number;
}

export function paperPublicationKey(paperId: string): string {
  return `${PAPER_PUBLICATION_KEY_PREFIX}${paperId}`;
}

export function isTrustedPaperCreatorRole(role: unknown): role is 'teacher' | 'admin' {
  return role === 'teacher' || role === 'admin';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

/** Fail-closed parser for the single RuntimeState publication authority row. */
export function parsePaperPublicationRecord(value: unknown): PaperPublicationRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return null;
  if (!isNonEmptyString(raw.paperId)) return null;
  if (!isNonEmptyString(raw.creatorId)) return null;
  if (!isTrustedPaperCreatorRole(raw.creatorRole)) return null;
  if (!isIsoDate(raw.createdAt)) return null;
  if (raw.status !== 'draft' && raw.status !== 'published' && raw.status !== 'revoked') return null;
  if (!Number.isInteger(raw.revision) || (raw.revision as number) < 1) return null;

  const publisherId = raw.publisherId;
  const publishedAt = raw.publishedAt;
  const scope = raw.scope;
  const revokedBy = raw.revokedBy;
  const revokedAt = raw.revokedAt;

  if (raw.status === 'draft') {
    if (publisherId !== null || publishedAt !== null || scope !== null || revokedBy !== null || revokedAt !== null) return null;
  } else {
    if (!isNonEmptyString(publisherId) || publisherId !== raw.creatorId) return null;
    if (!isIsoDate(publishedAt)) return null;
    if (scope !== PAPER_PUBLICATION_SCOPE) return null;
    if (raw.status === 'published') {
      if (revokedBy !== null || revokedAt !== null) return null;
    } else {
      if (!isNonEmptyString(revokedBy)) return null;
      if (!isIsoDate(revokedAt)) return null;
    }
  }

  return {
    version: 1,
    paperId: raw.paperId,
    creatorId: raw.creatorId,
    creatorRole: raw.creatorRole,
    createdAt: raw.createdAt,
    status: raw.status,
    publisherId: publisherId as string | null,
    publishedAt: publishedAt as string | null,
    scope: scope as 'all_students' | null,
    revokedBy: revokedBy as string | null,
    revokedAt: revokedAt as string | null,
    revision: raw.revision as number,
  };
}

function trustedDraftRecord(
  paper: PersistedPaper,
  creator: TrustedPaperCreator,
  createdAt: string,
): PaperPublicationRecord {
  return {
    version: 1,
    paperId: paper.id,
    creatorId: creator.id,
    creatorRole: creator.role,
    createdAt,
    status: 'draft',
    publisherId: null,
    publishedAt: null,
    scope: null,
    revokedBy: null,
    revokedAt: null,
    revision: 1,
  };
}

@Injectable()
export class PaperRepository {
  private readonly inMemoryPublications = new Map<string, PaperPublicationRecord>();

  constructor(private readonly prisma: PrismaService) {}

  get enabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  async loadAll(): Promise<PersistedPaper[]> {
    if (!this.enabled) return [];
    const rows = await this.prisma.paper.findMany({
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => this.toPersistedPaper(row));
  }

  async loadById(id: string): Promise<PersistedPaper | null> {
    if (!this.enabled) return null;
    const row = await this.prisma.paper.findUnique({ where: { id } });
    return row ? this.toPersistedPaper(row) : null;
  }

  private toPersistedPaper(row: {
    id: string;
    title: string;
    paperType: string;
    questionCount: number;
    knowledgePointIds: unknown;
    questions: unknown;
    estimatedMinutes: number;
    createdBy: string;
    createdAt: Date;
  }): PersistedPaper {
    return {
      id: row.id,
      title: row.title,
      paperType: row.paperType as PersistedPaperType,
      questionCount: row.questionCount,
      knowledgePointIds: Array.isArray(row.knowledgePointIds) ? row.knowledgePointIds as string[] : [],
      questions: Array.isArray(row.questions) ? row.questions as unknown as Question[] : [],
      estimatedMinutes: row.estimatedMinutes,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async save(
    paper: PersistedPaper,
    creator?: { id?: string; role?: string } | null,
  ): Promise<void> {
    const trustedCreator: TrustedPaperCreator | null = creator && isNonEmptyString(creator.id) && isTrustedPaperCreatorRole(creator.role)
      ? { id: creator.id, role: creator.role }
      : null;
    const createdAt = new Date().toISOString();
    if (!this.enabled) {
      if (trustedCreator) {
        this.inMemoryPublications.set(paperPublicationKey(paper.id), trustedDraftRecord(paper, trustedCreator, createdAt));
      }
      return;
    }
    const data = {
      title: paper.title,
      paperType: paper.paperType,
      questionCount: paper.questionCount,
      knowledgePointIds: paper.knowledgePointIds,
      questions: paper.questions as unknown as Prisma.InputJsonValue,
      estimatedMinutes: paper.estimatedMinutes,
      createdBy: paper.createdBy,
      createdAt: new Date(paper.createdAt),
    };
    await this.prisma.$transaction(async (tx) => {
      // Create-only: an ID collision fails the entire transaction and can never
      // overwrite an existing historical paper.
      await tx.paper.create({
        data: { id: paper.id, ...data },
      });
      if (trustedCreator) {
        const record = trustedDraftRecord(paper, trustedCreator, createdAt);
        await tx.runtimeState.create({
          data: {
            key: paperPublicationKey(paper.id),
            value: record as unknown as Prisma.InputJsonValue,
          },
        });
      }
    });
  }

  async loadPublication(paperId: string): Promise<unknown> {
    if (!this.enabled) return this.inMemoryPublications.get(paperPublicationKey(paperId)) ?? null;
    const row = await this.prisma.runtimeState.findUnique({ where: { key: paperPublicationKey(paperId) } });
    return row?.value ?? null;
  }

  async loadPublications(paperIds: string[]): Promise<Map<string, unknown>> {
    const result = new Map<string, unknown>();
    if (paperIds.length === 0) return result;
    if (!this.enabled) {
      for (const paperId of paperIds) {
        const value = this.inMemoryPublications.get(paperPublicationKey(paperId));
        if (value !== undefined) result.set(paperId, value);
      }
      return result;
    }
    if (typeof this.prisma.runtimeState.findMany === 'function') {
      const rows = await this.prisma.runtimeState.findMany({
        where: { key: { in: paperIds.map((id) => paperPublicationKey(id)) } },
      });
      const byKey = new Map(rows.map((row) => [row.key, row.value]));
      for (const paperId of paperIds) {
        const value = byKey.get(paperPublicationKey(paperId));
        if (value !== undefined) result.set(paperId, value);
      }
      return result;
    }
    for (const paperId of paperIds) {
      const value = await this.loadPublication(paperId);
      if (value !== null && value !== undefined) result.set(paperId, value);
    }
    return result;
  }

  /**
   * Atomically locks, reads and (when requested) writes one per-paper
   * publication row. The advisory lock key includes the Paper ID; the lock is
   * transaction-scoped and shared by publish/revoke/submission serialization.
   */
  async withPaperPublicationState<T>(
    paperId: string,
    operation: (
      current: unknown,
      nowIso: string,
    ) => Promise<{ result: T; write: boolean; value?: unknown }> | { result: T; write: boolean; value?: unknown },
  ): Promise<T> {
    const key = paperPublicationKey(paperId);
    if (!this.enabled) {
      const outcome = await operation(
        this.inMemoryPublications.get(key) ? structuredClone(this.inMemoryPublications.get(key)) : null,
        new Date().toISOString(),
      );
      if (outcome.write) {
        if (outcome.value === undefined) throw new Error('paper publication state write requires a value');
        this.inMemoryPublications.set(key, structuredClone(outcome.value as PaperPublicationRecord));
      }
      return outcome.result;
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}::text))::text`;
      const row = await tx.runtimeState.findUnique({ where: { key } });
      const outcome = await operation(row?.value ?? null, new Date().toISOString());
      if (outcome.write) {
        if (outcome.value === undefined) throw new Error('paper publication state write requires a value');
        const value = outcome.value as unknown as Prisma.InputJsonValue;
        await tx.runtimeState.upsert({
          where: { key },
          create: { key, value },
          update: { value },
        });
      }
      return outcome.result;
    }, { maxWait: 30000, timeout: 30000 });
  }

  /**
   * Holds the same transaction-scoped advisory lock across an external
   * multi-repository submission/session operation. The protected business
   * writes use their existing connections; any concurrent revoke must wait for
   * this transaction to finish before changing the publication row.
   */
  async withPaperPublicationLock<T>(paperId: string, operation: () => Promise<T>): Promise<T> {
    if (!this.enabled) return operation();
    const key = paperPublicationKey(paperId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}::text))::text`;
      return operation();
    }, { maxWait: 30000, timeout: 120000 });
  }
}

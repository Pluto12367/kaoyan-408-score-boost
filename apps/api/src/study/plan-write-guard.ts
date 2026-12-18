/**
 * A0.1 — Recommendation plan lifecycle safety guard.
 *
 * Stateless, shared protection functions for every writer that mutates a
 * student's recommendation plan lifecycle (archive → create → Action bind).
 *
 * Scope boundaries (deliberate):
 *   • no Nest provider registration, no Prisma model, no runtime dependency;
 *   • no second plan-state machine — the only statuses touched are the existing
 *     `ACTIVE` / `ARCHIVED` strings already written by the score-center writer;
 *   • no `requestKey` / `businessDate` — those belong to a later phase and must
 *     not be invented here to "restore availability".
 *
 * Fail-closed rule (A0.1-R1): an archive candidate must carry a supported,
 * user-scoped generation identity whose business date and operation match the
 * caller's trusted write intent. Legacy key-less plans are no longer archivable;
 * a complete candidate set containing one unsafe row rejects the whole archive.
 * Ownership is never guessed from `createdAt`, task dates or client input.
 */
import type { Prisma } from '@prisma/client';

/** How long a plan writer may wait for the per-user advisory lock. */
export const PLAN_WRITE_LOCK_TIMEOUT_MS = 3000;

/** The only plan source this module is allowed to archive / create. */
export const SCORE_CENTER_PLAN_SOURCE = 'score-center';
export const STUDY_AGENT_PLAN_SOURCE = 'study-agent';

export const PLAN_ACTIVE_STATUS = 'ACTIVE';
export const PLAN_ARCHIVED_STATUS = 'ARCHIVED';

export type PlanWriteGuardCode =
  | 'PLAN_WRITE_TX_REQUIRED'
  | 'PLAN_WRITE_LOCK_USER_REQUIRED'
  | 'PLAN_WRITE_INTENT_INVALID'
  | 'PLAN_OWNERSHIP_CONFLICT'
  | 'PLAN_SOURCE_CONFLICT'
  | 'PLAN_STATE_CONFLICT'
  | 'PLAN_GENERATION_IDENTITY_INVALID'
  | 'PLAN_ARCHIVE_CANDIDATE_UNSAFE'
  | 'PLAN_ARCHIVE_COUNT_MISMATCH'
  | 'PLAN_ACTION_CREATE_CONFLICT'
  | 'PLAN_ACTION_OWNERSHIP_CONFLICT'
  | 'PLAN_ACTION_TASK_OWNERSHIP_CONFLICT'
  | 'PLAN_ACTION_BIND_CONFLICT'
  | 'PLAN_ACTION_ASSOCIATION_CONFLICT'
  | 'PLAN_TASK_COUNT_MISMATCH'
  | 'PLAN_LOCK_CONTENTION';

/**
 * HTTP meaning of each safe rejection. 409 = the request conflicts with stored
 * facts (retry cannot help without a different request); 503 = transient lock
 * contention (a later retry can succeed); 500 = programmer error (a global
 * client or a blank user id was passed to a transaction-scoped helper).
 */
const HTTP_STATUS_BY_CODE: Record<PlanWriteGuardCode, 409 | 500 | 503> = {
  PLAN_WRITE_TX_REQUIRED: 500,
  PLAN_WRITE_LOCK_USER_REQUIRED: 500,
  PLAN_WRITE_INTENT_INVALID: 409,
  PLAN_OWNERSHIP_CONFLICT: 409,
  PLAN_SOURCE_CONFLICT: 409,
  PLAN_STATE_CONFLICT: 409,
  PLAN_GENERATION_IDENTITY_INVALID: 409,
  PLAN_ARCHIVE_CANDIDATE_UNSAFE: 409,
  PLAN_ARCHIVE_COUNT_MISMATCH: 409,
  PLAN_ACTION_CREATE_CONFLICT: 409,
  PLAN_ACTION_OWNERSHIP_CONFLICT: 409,
  PLAN_ACTION_TASK_OWNERSHIP_CONFLICT: 409,
  PLAN_ACTION_BIND_CONFLICT: 409,
  PLAN_ACTION_ASSOCIATION_CONFLICT: 409,
  PLAN_TASK_COUNT_MISMATCH: 409,
  PLAN_LOCK_CONTENTION: 503,
};

/** A safe, distinguishable rejection raised by the plan lifecycle guard. */
export class PlanWriteGuardError extends Error {
  readonly code: PlanWriteGuardCode;

  readonly status: 409 | 500 | 503;

  readonly detail: string | null;

  constructor(code: PlanWriteGuardCode, message?: string, status?: 409 | 500 | 503, detail?: string | null) {
    super(message ?? code);
    this.name = 'PlanWriteGuardError';
    this.code = code;
    this.status = status ?? HTTP_STATUS_BY_CODE[code];
    this.detail = detail ?? null;
  }
}

export function isPlanWriteGuardError(error: unknown): error is PlanWriteGuardError {
  return error instanceof PlanWriteGuardError
    && typeof (error as PlanWriteGuardError).code === 'string';
}

/** HTTP status a controller may use for this error, or null when unrelated. */
export function planWriteGuardHttpStatus(error: unknown): 409 | 500 | 503 | null {
  return isPlanWriteGuardError(error) ? error.status : null;
}

// ---------------------------------------------------------------------------
// transaction + lock
// ---------------------------------------------------------------------------

/** The narrow transaction surface this module is allowed to use. */
export type PlanWriteTransaction = {
  $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  studyPlan: {
    findMany: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
  };
};

/**
 * Rejects the global Prisma client and missing clients. A Prisma interactive
 * transaction client does not expose `$transaction`; the global client does.
 * Requiring the transaction shape here is what keeps the guard from silently
 * writing outside the caller's transaction.
 */
export function requirePlanWriteTransaction(tx: unknown): PlanWriteTransaction {
  if (!tx || typeof tx !== 'object') {
    throw new PlanWriteGuardError(
      'PLAN_WRITE_TX_REQUIRED',
      'plan write guard requires an interactive transaction client',
    );
  }
  const candidate = tx as Record<string, unknown>;
  if (typeof candidate.$transaction === 'function') {
    throw new PlanWriteGuardError(
      'PLAN_WRITE_TX_REQUIRED',
      'plan write guard refuses the global Prisma client; pass the transaction client instead',
    );
  }
  if (typeof candidate.$queryRaw !== 'function') {
    throw new PlanWriteGuardError(
      'PLAN_WRITE_TX_REQUIRED',
      'plan write guard requires a $queryRaw-capable transaction client',
    );
  }
  return tx as PlanWriteTransaction;
}

/**
 * Takes the single per-user lifecycle lock for this transaction.
 *
 * The key is the raw authorized user id (`hashtext(userId)`), so every writer —
 * manual, learning-loop, agent or recommendation — contends on the same key for
 * a given user. Callers must run this before the first protected read.
 */
export async function acquirePlanWriteLock(
  tx: unknown,
  userId: string,
  options: { lockTimeoutMs?: number } = {},
): Promise<void> {
  const client = requirePlanWriteTransaction(tx);
  const lockUserId = requireNonEmptyString(userId, 'PLAN_WRITE_LOCK_USER_REQUIRED', 'userId');
  const lockTimeoutMs = normalizeLockTimeout(options.lockTimeoutMs);

  try {
    // `set_config(..., true)` is LOCAL: it ends with this transaction, so the
    // lock wait is bounded without leaking a session-wide setting.
    await client.$queryRaw`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`;
    await client.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockUserId}::text))::text`;
  } catch (error) {
    if (isLockContentionError(error)) {
      throw new PlanWriteGuardError(
        'PLAN_LOCK_CONTENTION',
        `plan lifecycle lock for user ${lockUserId} was not acquired within ${lockTimeoutMs}ms`,
        503,
      );
    }
    // Every other database error keeps its original identity — a missing table
    // or a syntax error must never be reported as "try again later".
    throw error;
  }
}

const LOCK_CONTENTION_SQL_STATES = new Set(['55P03', '57014']);

/**
 * True only for lock/statement timeout SQL states. Prisma wraps raw-query
 * failures as `P2010` with the PostgreSQL code under `meta.code`, so both the
 * bare code and the wrapping shape are inspected.
 */
export function isLockContentionError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    const codes: string[] = [];
    for (const key of ['code', 'sqlState']) {
      const value = record[key];
      if (typeof value === 'string') codes.push(value);
    }
    const message = typeof record.message === 'string' ? record.message : '';
    let metaMessage = '';
    const meta = record.meta;
    if (meta && typeof meta === 'object') {
      const metaCode = (meta as Record<string, unknown>).code;
      if (typeof metaCode === 'string') codes.push(metaCode);
      const rawMetaMessage = (meta as Record<string, unknown>).message;
      if (typeof rawMetaMessage === 'string') metaMessage = rawMetaMessage;
      queue.push(meta);
    }
    for (const code of codes) {
      // 55P03 lock_not_available is unambiguously a lock wait failure.
      if (code === '55P03') return true;
      if (code === '57014') {
        // GU-08 keeps the statement/lock timeout wording as contention. A
        // 57014 caused by an explicit user cancel ("due to user request") or
        // by any other cancel reason is NOT a user-lock competition and must
        // keep its original error identity.
        const text = `${message} ${metaMessage}`;
        if (/canceling statement due to (lock|statement) timeout/i.test(text)) return true;
      }
    }
    if (record.cause) queue.push(record.cause);
  }
  return false;
}

// ---------------------------------------------------------------------------
// generation identity contract (mirrors apps/api/src/study/generation-key.ts
// and the AGENT key produced by agent-tools.ts; no key format is changed here)
// ---------------------------------------------------------------------------

export type PlanWriteOperation = 'MANUAL' | 'LEARNING_LOOP' | 'AGENT';

export type GenerationIdentityKind = 'LEARNING_LOOP' | 'MANUAL' | 'AI_COACH' | 'AGENT';

export type ParsedGenerationIdentity = {
  namespace: GenerationIdentityKind;
  userId: string;
  /** The business date encoded by the trusted identity contract. */
  date: string;
  version?: string;
  requestKey?: string;
  contextHash?: string;
  /** Replacement authorization this identity carries, when one exists in A0.1. */
  operation?: PlanWriteOperation;
  /** The only plan source this identity format is allowed to persist. */
  source: string;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A strict real-calendar `YYYY-MM-DD` check (2026-02-30 is rejected). */
export function isValidBusinessDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map((part) => Number.parseInt(part, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year
    && probe.getUTCMonth() === month - 1
    && probe.getUTCDate() === day;
}

/**
 * Parses a persisted generation identity against the real contract:
 *   LEARNING_LOOP:{userId}:{scheduledDate}:{version}
 *   MANUAL:{userId}:{scheduledDate}:{requestKey}
 *   AI_COACH:{userId}:{scheduledDate}:{contextHash}:{version}
 *   AGENT:{userId}:{scheduledDate}:{version}
 * Unknown namespaces, wrong field counts/positions, blank segments and
 * impossible calendar dates all return null. User ids are never searched for
 * anywhere inside the string — the field position is part of the contract.
 */
export function parseGenerationIdentity(value: unknown): ParsedGenerationIdentity | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.trim() !== value) return null;
  const segments = value.split(':');
  if (segments.some((segment) => segment.length === 0 || segment.trim() !== segment)) return null;
  const [namespace, userId, date] = segments;
  if (!userId || !isValidBusinessDate(date)) return null;

  if (namespace === 'LEARNING_LOOP' || namespace === 'AGENT') {
    if (segments.length !== 4 || !segments[3]) return null;
    return {
      namespace,
      userId,
      date,
      version: segments[3],
      operation: namespace === 'LEARNING_LOOP' ? 'LEARNING_LOOP' : 'AGENT',
      source: namespace === 'LEARNING_LOOP' ? SCORE_CENTER_PLAN_SOURCE : STUDY_AGENT_PLAN_SOURCE,
    };
  }
  if (namespace === 'MANUAL') {
    if (segments.length !== 4 || !segments[3]) return null;
    return {
      namespace,
      userId,
      date,
      requestKey: segments[3],
      operation: 'MANUAL',
      source: SCORE_CENTER_PLAN_SOURCE,
    };
  }
  if (namespace === 'AI_COACH') {
    if (segments.length !== 5 || !segments[3] || !segments[4]) return null;
    // Recognized existing format, but A0.1 defines no replacement operation for
    // it: such an identity can prove shape only, never archive authorization.
    return {
      namespace,
      userId,
      date,
      contextHash: segments[3],
      version: segments[4],
      source: SCORE_CENTER_PLAN_SOURCE,
    };
  }
  return null;
}

/**
 * A generation identity is trustworthy only when it matches a supported
 * contract AND its user field is the authorized user. Returns the key when
 * valid, throws PLAN_GENERATION_IDENTITY_INVALID otherwise.
 */
export function requireReliableGenerationIdentity(generationKey: unknown, userId: string): string {
  const expectedUser = requireNonEmptyString(userId, 'PLAN_GENERATION_IDENTITY_INVALID', 'userId');
  const parsed = parseGenerationIdentity(generationKey);
  if (!parsed || parsed.userId !== expectedUser) {
    throw new PlanWriteGuardError(
      'PLAN_GENERATION_IDENTITY_INVALID',
      'generation identity is not a supported, user-scoped contract value',
      409,
    );
  }
  return generationKey as string;
}

/**
 * A0.1-R2 CR-04-R1: structural parsing and dangerous replacement permission are
 * separate questions. Only the versions the real callers use today may replace
 * an existing plan: Learning Loop and Agent write `v1`; MANUAL is requestKey
 * based (not a version) and AI_COACH carries no authorized replacement at all.
 * An unknown/damaged version is structurally parseable but never authorized.
 */
const AUTHORIZED_REPLACEMENT_VERSIONS: Record<PlanWriteOperation, readonly string[] | null> = {
  MANUAL: null,
  LEARNING_LOOP: ['v1'],
  AGENT: ['v1'],
};

export function isAuthorizedReplacementIdentity(
  parsed: ParsedGenerationIdentity | null | undefined,
): boolean {
  if (!parsed || !parsed.operation) return false;
  if (parsed.namespace !== parsed.operation) return false;
  const allowed = AUTHORIZED_REPLACEMENT_VERSIONS[parsed.operation];
  if (allowed === null) return parsed.namespace === 'MANUAL';
  return typeof parsed.version === 'string' && allowed.includes(parsed.version);
}

// ---------------------------------------------------------------------------
// trusted write intent (lives only on the call stack — never persisted)
// ---------------------------------------------------------------------------

export type PlanWriteIntent = {
  userId: string;
  operation: PlanWriteOperation;
  /** Server-authoritative business date this write is allowed to replace. */
  scheduledDate: string;
  source: string;
  generationKey?: string;
};

export type PlanWriteIntentInput = {
  userId: string;
  source?: string | null;
  generationKey?: string | null;
  /** Already-resolved server date (`input.scheduledDate ?? todayKey()`). */
  scheduledDate: string;
};

/**
 * Builds and validates the minimal write intent from the trusted server call.
 *
 * Derivation is never a default-to-MANUAL guess:
 *   • absent source means the legacy score-center caller → MANUAL, no key;
 *   • a key must parse against the real contract, name this user, match its
 *     declared source and agree with the scheduled date;
 *   • an unsupported source (or an Agent call without its AGENT key) is refused.
 */
export function buildPlanWriteIntent(input: PlanWriteIntentInput): PlanWriteIntent {
  const userId = requireNonEmptyString(input.userId, 'PLAN_WRITE_INTENT_INVALID', 'userId');
  if (!isValidBusinessDate(input.scheduledDate)) {
    throw new PlanWriteGuardError('PLAN_WRITE_INTENT_INVALID', 'scheduledDate is not a valid business date', 409);
  }
  const normalizedSource = input.source === undefined || input.source === null
    ? SCORE_CENTER_PLAN_SOURCE
    : input.source;
  if (typeof normalizedSource !== 'string' || normalizedSource.trim().length === 0) {
    throw new PlanWriteGuardError('PLAN_SOURCE_CONFLICT', 'plan source is blank', 409);
  }
  const hasGenerationKey = input.generationKey !== undefined && input.generationKey !== null;
  if (!hasGenerationKey) {
    if (normalizedSource !== SCORE_CENTER_PLAN_SOURCE) {
      throw new PlanWriteGuardError(
        'PLAN_SOURCE_CONFLICT',
        `${normalizedSource} requires its own generation identity and cannot be written through the score-center lifecycle`,
        409,
      );
    }
    return { userId, operation: 'MANUAL', scheduledDate: input.scheduledDate, source: normalizedSource };
  }

  const parsed = parseGenerationIdentity(input.generationKey);
  if (!parsed) {
    throw new PlanWriteGuardError(
      'PLAN_GENERATION_IDENTITY_INVALID',
      'generation identity is not a supported generation-key contract value',
      409,
    );
  }
  if (parsed.userId !== userId) {
    throw new PlanWriteGuardError(
      'PLAN_GENERATION_IDENTITY_INVALID',
      'generation identity does not name the authorized user in its user field',
      409,
    );
  }
  if (parsed.source !== normalizedSource) {
    throw new PlanWriteGuardError(
      'PLAN_GENERATION_IDENTITY_INVALID',
      `generation identity namespace ${parsed.namespace} cannot be used with source ${normalizedSource}`,
      409,
    );
  }
  if (!parsed.operation) {
    throw new PlanWriteGuardError(
      'PLAN_GENERATION_IDENTITY_INVALID',
      `generation identity ${parsed.namespace} carries no authorized plan-write operation`,
      409,
    );
  }
  if (parsed.date !== input.scheduledDate) {
    throw new PlanWriteGuardError(
      'PLAN_GENERATION_IDENTITY_INVALID',
      `generation identity date ${parsed.date} does not match the authorized business date ${input.scheduledDate}`,
      409,
    );
  }
  return {
    userId,
    operation: parsed.operation,
    scheduledDate: parsed.date,
    source: parsed.source,
    generationKey: input.generationKey as string,
  };
}

// ---------------------------------------------------------------------------
// plan identity
// ---------------------------------------------------------------------------

export type PlanIdentity = {
  id?: string | null;
  userId?: string | null;
  source?: string | null;
  status?: string | null;
  generationKey?: string | null;
};

export type PlanOwnershipExpectation = {
  userId: string;
  /** When present, the stored source must match exactly. */
  source?: string | null;
  /** When present, the stored status must match exactly. */
  status?: string | null;
  /**
   * When present, the stored generation identity must match exactly and be a
   * reliable (contract-valid, user-scoped) key. Never synthesised for legacy rows.
   */
  generationKey?: string | null;
};

/**
 * Proves a plan row belongs to the authorized user and, when expected, to the
 * requested source/state/generation identity. Rejects missing rows too: a
 * caller must never treat "not found" as "reusable".
 */
export function assertPlanOwnership(
  plan: PlanIdentity | null | undefined,
  expected: PlanOwnershipExpectation,
): void {
  const expectedUser = requireNonEmptyString(expected.userId, 'PLAN_OWNERSHIP_CONFLICT', 'userId');
  if (!plan || typeof plan !== 'object') {
    throw new PlanWriteGuardError('PLAN_OWNERSHIP_CONFLICT', 'plan row is missing', 409);
  }
  if (typeof plan.id !== 'string' || plan.id.length === 0) {
    throw new PlanWriteGuardError('PLAN_OWNERSHIP_CONFLICT', 'plan row has no identity', 409);
  }
  if (plan.userId !== expectedUser) {
    throw new PlanWriteGuardError(
      'PLAN_OWNERSHIP_CONFLICT',
      `plan ${plan.id} belongs to another user`,
      409,
    );
  }
  if (expected.source !== undefined && (plan.source ?? null) !== expected.source) {
    throw new PlanWriteGuardError(
      'PLAN_SOURCE_CONFLICT',
      `plan ${plan.id} was written by source ${String(plan.source)} but ${String(expected.source)} was required`,
      409,
    );
  }
  if (expected.status !== undefined && (plan.status ?? null) !== expected.status) {
    throw new PlanWriteGuardError(
      'PLAN_STATE_CONFLICT',
      `plan ${plan.id} is ${String(plan.status)} but ${String(expected.status)} was required`,
      409,
    );
  }
  if (expected.generationKey !== undefined) {
    requireReliableGenerationIdentity(expected.generationKey, expectedUser);
    if ((plan.generationKey ?? null) !== expected.generationKey) {
      throw new PlanWriteGuardError(
        'PLAN_GENERATION_IDENTITY_INVALID',
        `plan ${plan.id} does not carry the requested generation identity`,
        409,
      );
    }
  }
}

/**
 * The legacy writer always persists `score-center`. A caller that declares any
 * other source (for example the study agent) must be refused instead of being
 * silently stored as an ordinary recommendation that later archiving may touch.
 */
export function resolvePlanSourceForWrite(source: string | null | undefined): string {
  if (source === undefined || source === null) return SCORE_CENTER_PLAN_SOURCE;
  if (typeof source !== 'string' || source.trim().length === 0) {
    throw new PlanWriteGuardError('PLAN_SOURCE_CONFLICT', 'plan source is blank', 409);
  }
  if (source !== SCORE_CENTER_PLAN_SOURCE) {
    throw new PlanWriteGuardError(
      'PLAN_SOURCE_CONFLICT',
      `${source} plans cannot be written through the score-center lifecycle`,
      409,
    );
  }
  return source;
}

// ---------------------------------------------------------------------------
// archive candidate set (A0.1-R1: intent-bound, fail-closed)
// ---------------------------------------------------------------------------

/**
 * Proves every archive candidate before any update.
 *
 * A candidate is safe only when ALL of the following hold:
 *   • it is the authorized user's ACTIVE row, with source equal to the intent;
 *   • its generationKey parses against the supported contract (key-less legacy
 *     rows are NOT provable and are refused — no date is guessed from tasks);
 *   • the identity names the same user, source, operation and business date as
 *     the trusted write intent (no manual ↔ automatic swap, no cross-date swap).
 *
 * The complete candidate set matters: one unprovable row rejects the whole
 * archive, so a narrowed write can never hide an unsafe plan.
 */
export function assertArchiveCandidates(
  candidates: readonly (PlanIdentity | null | undefined)[] | null | undefined,
  intent: PlanWriteIntent,
): void {
  const expectedUser = requireNonEmptyString(intent?.userId, 'PLAN_ARCHIVE_CANDIDATE_UNSAFE', 'userId');
  if (!intent || !intent.operation || !isValidBusinessDate(intent.scheduledDate) || !intent.source) {
    throw new PlanWriteGuardError('PLAN_ARCHIVE_CANDIDATE_UNSAFE', 'write intent is not valid', 409);
  }
  if (!Array.isArray(candidates)) {
    throw new PlanWriteGuardError('PLAN_ARCHIVE_CANDIDATE_UNSAFE', 'archive candidates were not read', 409);
  }
  const reject = (id: string, reason: string): never => {
    throw new PlanWriteGuardError('PLAN_ARCHIVE_CANDIDATE_UNSAFE', `archive candidate ${id}: ${reason}`, 409);
  };
  // The current operation's own identity must also carry replacement
  // authorization: an unknown version (even when it equals the candidate's
  // unknown version) cannot authorize archiving.
  if (intent.generationKey !== undefined) {
    const intentIdentity = parseGenerationIdentity(intent.generationKey);
    if (!isAuthorizedReplacementIdentity(intentIdentity)) {
      reject('(intent)', 'the requested generation version has no authorized replacement permission');
    }
  } else if (intent.operation !== 'MANUAL') {
    reject('(intent)', 'a key-less intent may only perform a MANUAL operation');
  }
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string' || candidate.id.length === 0) {
      reject('(unknown)', 'archive candidate has no identity');
    }
    const row = candidate as PlanIdentity;
    if (row.userId !== expectedUser) reject(row.id as string, 'belongs to another user');
    if (row.source !== intent.source) reject(row.id as string, 'source differs from the trusted write intent');
    if (row.status !== PLAN_ACTIVE_STATUS) reject(row.id as string, 'is not ACTIVE');
    const parsed = parseGenerationIdentity(row.generationKey);
    if (!parsed) reject(row.id as string, 'has no supported, provable generation identity');
    if (!parsed) return; // unreachable — satisfies the compiler after `never` helper
    if (parsed.userId !== expectedUser) reject(row.id as string, 'identity names another user');
    if (parsed.source !== row.source) reject(row.id as string, 'identity namespace and persisted source disagree');
    if (!parsed.operation || parsed.operation !== intent.operation) {
      reject(row.id as string, `operation ${parsed.namespace} is not replaceable by ${intent.operation}`);
    }
    if (!parsed.operation || !isAuthorizedReplacementIdentity(parsed)) {
      reject(row.id as string, `generation version of ${parsed.namespace} has no authorized replacement permission`);
    }
    if (parsed.date !== intent.scheduledDate) {
      reject(row.id as string, `business date ${parsed.date} differs from the authorized date ${intent.scheduledDate}`);
    }
  }
}

/** The conditional update must affect exactly the proven candidate set. */
export function assertConditionalArchiveCount(expected: number, actual: number): void {
  if (!Number.isInteger(expected) || expected < 0) {
    throw new PlanWriteGuardError('PLAN_ARCHIVE_COUNT_MISMATCH', 'expected archive count is invalid', 409);
  }
  if (!Number.isInteger(actual) || actual !== expected) {
    throw new PlanWriteGuardError(
      'PLAN_ARCHIVE_COUNT_MISMATCH',
      `archive updated ${String(actual)} rows but ${expected} candidates were proven safe`,
      409,
    );
  }
}

// ---------------------------------------------------------------------------
// internal helpers
// ---------------------------------------------------------------------------

function requireNonEmptyString<T extends PlanWriteGuardCode>(value: unknown, code: T, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PlanWriteGuardError(code, `${name} must be a non-empty string`);
  }
  return value;
}

function normalizeLockTimeout(value: number | undefined): number {
  if (value === undefined) return PLAN_WRITE_LOCK_TIMEOUT_MS;
  if (!Number.isFinite(value) || value <= 0) return PLAN_WRITE_LOCK_TIMEOUT_MS;
  return Math.floor(value);
}

/** Structural alias kept for readers of `DbClient` in the score-center repo. */
export type PlanWriteDbClient = Prisma.TransactionClient;

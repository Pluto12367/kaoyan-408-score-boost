import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { createRecommendationActionKey } from './action-creation-key';
import { PlanWriteGuardError } from './plan-write-guard';

export type RecommendationActionDraft = {
  userId: string;
  scheduledDate: string;
  generationKey?: string;
  actionType: string;
  targetType: 'KNOWLEDGE_NODE' | 'KNOWLEDGE_POINT' | 'QUESTION';
  targetId: string;
  reason: string;
  evidenceRefs: Prisma.InputJsonValue;
};

@Injectable()
export class RecommendationActionAdapterService {
  constructor(private readonly prisma: PrismaService) {}

  static creationKey(input: RecommendationActionDraft) {
    return `${input.userId}:${input.scheduledDate}:${input.actionType}:${input.targetType}:${input.targetId}`;
  }

  /**
   * The one place that decides which creation key an Action draft uses: a
   * generation-scoped key when a generation identity is present, the legacy
   * date-scoped key otherwise. Both shapes are preserved verbatim.
   */
  static resolveCreationKey(input: RecommendationActionDraft) {
    return input.generationKey !== undefined
      ? createRecommendationActionKey(input.generationKey, input.actionType, input.targetType, input.targetId)
      : RecommendationActionAdapterService.creationKey(input);
  }

  private delegate(db: PrismaService | Prisma.TransactionClient) {
    return (db as PrismaService & { recommendationAction: any }).recommendationAction;
  }

  async createOrGetAction(input: RecommendationActionDraft, tx?: Prisma.TransactionClient) {
    const db = tx ?? this.prisma;
    if (!process.env.DATABASE_URL && !tx) return null;
    // S2: TRANSFER_PROBE is a first-class action type (formal design) and must
    // pass through unchanged; the legacy coercion below only normalizes the
    // recommendation engine's own action vocabulary.
    const actionType = input.actionType === 'TRANSFER_PROBE'
      ? 'TRANSFER_PROBE'
      : input.actionType === 'REVIEW' || input.actionType === 'WRONG_QUESTION'
        ? 'REVIEW'
        : 'PRACTICE';
    const creationKey = RecommendationActionAdapterService.resolveCreationKey(input);
    try {
      return await this.delegate(db).upsert({
        where: { userId_creationKey: { userId: input.userId, creationKey } },
        create: { userId: input.userId, actionType, targetType: input.targetType, targetId: input.targetId, reason: input.reason || 'recommendation', evidenceRefs: input.evidenceRefs, creationKey, status: 'CREATED', version: 0 },
        update: {},
      });
    } catch (error) {
      // A0.1-R1 CR-06: the two calling modes differ.
      //  • with a TransactionClient, PostgreSQL marks the transaction aborted
      //    after a unique violation: leave immediately, never query it again;
      //    the caller recovers the winner in a fresh context.
      //  • without a transaction, the standalone upsert runs in its own valid
      //    context, so the winning row can be read back and reused — but only
      //    when userId and creationKey both match.
      if ((error as { code?: string })?.code === 'P2002') {
        if (!tx) {
          const retry = await this.delegate(this.prisma).findUnique({
            where: { userId_creationKey: { userId: input.userId, creationKey } },
          });
          if (retry && retry.userId === input.userId && retry.creationKey === creationKey) {
            return retry;
          }
        }
        throw new PlanWriteGuardError(
          'PLAN_ACTION_CREATE_CONFLICT',
          `recommendation action ${creationKey} was created concurrently`,
          409,
        );
      }
      throw error;
    }
  }

  /**
   * A0.1: binds an Action to its StudyTask and proves both sides belong to the
   * authorized user. The optional `ownership` scope is used by the recommendation
   * writer; shared consumers (e.g. the transfer probe) keep the legacy boolean
   * contract by omitting it.
   */
  async bindStudyTask(
    actionId: string,
    studyTaskId: string,
    tx?: Prisma.TransactionClient,
    ownership?: { userId: string },
  ) {
    const db = tx ?? this.prisma;
    if (!process.env.DATABASE_URL && !tx) return false;
    const userId = ownership?.userId;
    if (userId) {
      const action = await this.delegate(db).findUnique({
        where: { id: actionId },
        select: { userId: true, studyTaskId: true },
      });
      if (!action || action.userId !== userId) {
        throw new PlanWriteGuardError(
          'PLAN_ACTION_OWNERSHIP_CONFLICT',
          `recommendation action ${actionId} does not belong to user ${userId}`,
          409,
        );
      }
      if (action.studyTaskId && action.studyTaskId !== studyTaskId) {
        throw new PlanWriteGuardError(
          'PLAN_ACTION_BIND_CONFLICT',
          `recommendation action ${actionId} is already bound to another task`,
          409,
        );
      }
      const task = await (db as Prisma.TransactionClient & { studyTask: any }).studyTask.findUnique({
        where: { id: studyTaskId },
        select: { plan: { select: { userId: true } } },
      });
      if (!task || task.plan?.userId !== userId) {
        throw new PlanWriteGuardError(
          'PLAN_ACTION_TASK_OWNERSHIP_CONFLICT',
          `study task ${studyTaskId} does not belong to user ${userId}`,
          409,
        );
      }
    }
    const result = await this.delegate(db).updateMany({
      where: { id: actionId, studyTaskId: null, ...(userId ? { userId } : {}) },
      data: { studyTaskId },
    });
    if (result.count === 1) return true;
    const current = await this.delegate(db).findUnique({ where: { id: actionId }, select: { studyTaskId: true } });
    if (current?.studyTaskId === studyTaskId) return true;
    if (userId) {
      throw new PlanWriteGuardError(
        'PLAN_ACTION_BIND_CONFLICT',
        `recommendation action ${actionId} could not bind study task ${studyTaskId}`,
        409,
      );
    }
    return false;
  }

  /**
   * Returns the already materialized plan when every action in a recommendation
   * batch is bound to the same task plan. This is the read side of the
   * (userId, creationKey) idempotency boundary and avoids creating duplicate
   * StudyTask rows on a retried daily-plan request.
   */
  async findBoundPlan(actionIds: string[], userId: string, tx?: Prisma.TransactionClient) {
    if (actionIds.length === 0) return null;
    const db = tx ?? this.prisma;
    if (!process.env.DATABASE_URL && !tx) return null;
    const actions = await this.delegate(db).findMany({
      where: { id: { in: actionIds }, userId },
      select: {
        id: true,
        studyTaskId: true,
        studyTask: {
          select: {
            planId: true,
            plan: {
              include: {
                tasks: {
                  orderBy: { generatedRank: 'asc' },
                  include: { action: { select: { id: true } } },
                },
              },
            },
          },
        },
      },
    });
    return this.resolveSingleBoundPlan(actions, actionIds.length, userId);
  }

  /**
   * A0.1 recovery read for a concurrent action-creation conflict. It must run on
   * a FRESH client (outside the aborted transaction) and proves the same
   * completeness rules as `findBoundPlan`.
   */
  async findBoundPlanByCreationKeys(creationKeys: string[], userId: string, tx?: Prisma.TransactionClient) {
    if (creationKeys.length === 0) return null;
    const db = tx ?? this.prisma;
    if (!process.env.DATABASE_URL && !tx) return null;
    const actions = await this.delegate(db).findMany({
      where: { userId, creationKey: { in: [...new Set(creationKeys)] } },
      select: {
        id: true,
        studyTaskId: true,
        studyTask: {
          select: {
            planId: true,
            plan: {
              include: {
                tasks: {
                  orderBy: { generatedRank: 'asc' },
                  include: { action: { select: { id: true } } },
                },
              },
            },
          },
        },
      },
    });
    return this.resolveSingleBoundPlan(actions, new Set(creationKeys).size, userId);
  }

  /**
   * A reusable binding needs ALL actions, on the SAME plan, owned by the SAME
   * user. Partial binding or a foreign plan is never accepted as a complete
   * reuse basis.
   */
  private resolveSingleBoundPlan(actions: any[], expectedCount: number, userId: string) {
    if (actions.length !== expectedCount) return null;
    if (actions.some((action) => !action.studyTask?.plan)) return null;
    if (actions.some((action) => action.studyTask.plan.userId !== userId)) return null;
    const planIds = new Set(actions.map((action) => action.studyTask.planId));
    if (planIds.size !== 1) return null;
    return actions[0].studyTask.plan;
  }

  private associationConflict(planId: unknown, reason: string): never {
    throw new PlanWriteGuardError(
      'PLAN_ACTION_ASSOCIATION_CONFLICT',
      `plan ${String(planId)}: ${reason}`,
      409,
    );
  }

  /**
   * Resolves the persisted task set of a plan for binding verification.
   *
   * A missing / unloaded / malformed `tasks` field is NOT an empty plan: the
   * stored tasks are re-read by exact plan id + owning user in the same
   * context. If that cannot be confirmed, reuse is rejected.
   */
  private async resolveVerificationTasks(
    plan: { id?: string; tasks?: unknown } | null | undefined,
    userId: string,
    db: PrismaService | Prisma.TransactionClient,
  ): Promise<Array<Record<string, any>>> {
    let tasks: unknown = plan?.tasks;
    if (!Array.isArray(tasks)) {
      if (!plan || typeof plan.id !== 'string' || plan.id.length === 0) {
        this.associationConflict(plan?.id, 'plan tasks are not loaded and the plan id is unavailable');
      }
      const delegate = (db as PrismaService & { studyTask?: any }).studyTask;
      if (!delegate || typeof delegate.findMany !== 'function') {
        this.associationConflict(plan?.id, 'plan tasks are not loaded and cannot be re-read');
      }
      let loaded: unknown;
      try {
        loaded = await delegate.findMany({
          where: { planId: plan!.id, plan: { userId } },
          orderBy: { generatedRank: 'asc' },
        });
      } catch {
        this.associationConflict(plan?.id, 'plan tasks could not be re-read');
      }
      if (!Array.isArray(loaded)) {
        this.associationConflict(plan?.id, 'plan tasks could not be confirmed');
      }
      tasks = loaded;
    }
    const rows = tasks as Array<Record<string, any>>;
    const seen = new Set<string>();
    for (const task of rows) {
      if (!task || typeof task !== 'object' || typeof task.id !== 'string' || task.id.length === 0) {
        this.associationConflict(plan?.id, 'task shape is invalid');
      }
      if (seen.has(task.id)) this.associationConflict(plan?.id, `duplicate task id ${task.id}`);
      seen.add(task.id);
    }
    return rows;
  }

  /**
   * A0.1-R1/R2 CR-05: proves the persisted Action linkage of a plan found
   * through its generation identity before it may be returned as a replay.
   *
   * Let T = task IDs of this plan, B = Actions actually bound to those tasks,
   * G = Actions persisted for this user under the EXACT generation identity.
   *   • B = G = ∅ → the historically legal no-Action plan (no binding evidence
   *     in either direction); reuse is allowed;
   *   • otherwise B and G must be the same Action-ID set (including equals
   *     length — same size with different members is NOT enough), and B must
   *     map one-to-one onto T with the same user and the task's knowledge node;
   *   • an Action of this generation bound to another plan, or a bound Action
   *     from another generation, breaks the set equality and is rejected.
   * For an empty T the G query still runs: a generation-scoped Action bound
   * elsewhere or left unbound is a conflict, not a legal empty plan.
   * The verification never creates, rebinds or back-fills an Action.
   */
  async verifyGenerationPlanBinding(
    plan: { id?: string; tasks?: unknown } | null | undefined,
    userId: string,
    generationKey: string,
    tx?: Prisma.TransactionClient,
  ): Promise<Array<Record<string, any>>> {
    // Inside the generation-hit branch the caller passes its transaction; the
    // post-conflict recovery reads on a fresh client (tx omitted), where a
    // read-only verification is safe because the failed transaction is gone.
    const db = tx ?? this.prisma;
    const tasks = await this.resolveVerificationTasks(plan, userId, db);
    const taskIds = tasks.map((task) => task.id as string);
    const taskById = new Map(tasks.map((task) => [task.id as string, task]));
    const select = { id: true, userId: true, studyTaskId: true, targetType: true, targetId: true, creationKey: true };

    // G — exact persisted identity. The boundary is the full `ACTION:{ke}:`
    // prefix (ending with `:`), so `...:v1` never matches `...:v10`.
    const generated: any[] = await this.delegate(db).findMany({
      where: { userId, creationKey: { startsWith: `ACTION:${generationKey}:` } },
      select,
    });
    // B — every Action actually bound to a task of this plan (any user, so a
    // foreign binding is visible and fails set equality).
    const bound: any[] = taskIds.length === 0 ? [] : await this.delegate(db).findMany({
      where: { studyTaskId: { in: taskIds } },
      select,
    });
    if (!Array.isArray(generated) || !Array.isArray(bound)) {
      this.associationConflict(plan?.id, 'Action bindings could not be read');
    }
    if (bound.length === 0 && generated.length === 0) return tasks;

    const boundIds = new Set<string>(bound.map((action) => String(action.id)));
    const generatedIds = new Set<string>(generated.map((action) => String(action.id)));
    const sameSet = bound.length === generated.length
      && boundIds.size === bound.length
      && generatedIds.size === generated.length
      && boundIds.size === generatedIds.size
      && [...boundIds].every((id) => generatedIds.has(id));
    const boundTaskIds = new Set(bound.map((action) => String(action.studyTaskId)));
    if (!sameSet || bound.length !== tasks.length || boundTaskIds.size !== tasks.length) {
      this.associationConflict(
        plan?.id,
        `bound Actions (${bound.length}) and generation Actions (${generated.length}) do not match the ${tasks.length} tasks one-to-one`,
      );
    }
    for (const action of bound) {
      if (action.userId !== userId) {
        this.associationConflict(plan?.id, `bound action ${String(action.id)} belongs to another user`);
      }
      const task = taskById.get(String(action.studyTaskId));
      if (!task || action.targetType !== 'KNOWLEDGE_NODE' || action.targetId !== task.knowledgeNodeId) {
        this.associationConflict(plan?.id, `bound action ${String(action.id)} does not target its task's knowledge node`);
      }
    }
    for (const action of generated) {
      if (action.userId !== userId) {
        this.associationConflict(plan?.id, `generation action ${String(action.id)} belongs to another user`);
      }
      if (!action.studyTaskId || !taskIds.includes(String(action.studyTaskId))) {
        this.associationConflict(plan?.id, `generation action ${String(action.id)} is not bound inside this plan`);
      }
    }
    // A0.1-R2.1 CR-R2-01: the exact, verified task rows are handed back so the
    // caller can return a complete plan instead of the original object that
    // may have had `tasks` missing/unloaded.
    return tasks;
  }

  /**
   * A0.1-R2: completeness check for a plan reused through its bound Actions.
   * A generation-scoped plan goes through the same bidirectional T/B/G check as
   * the direct generation-hit branch (including missing-task re-read). A
   * key-less legacy plan keeps the prior task/action count check.
   */
  async verifyBoundPlanCompleteness(
    plan: { id?: string; generationKey?: string | null; tasks?: unknown[] } | null | undefined,
    actionIds: string[],
    userId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<Array<Record<string, any>>> {
    if (plan?.generationKey) {
      return this.verifyGenerationPlanBinding(plan, userId, plan.generationKey, tx);
    }
    // A0.1-R2.1: a key-less bound plan with unloaded tasks is re-read by exact
    // plan id + owning user, the same as the generation-scoped path. Tasks that
    // are already a valid array are used as-is (no extra query).
    const tasks = await this.resolveVerificationTasks(plan, userId, tx ?? this.prisma);
    if (tasks.length !== new Set(actionIds).size) {
      throw new PlanWriteGuardError(
        'PLAN_TASK_COUNT_MISMATCH',
        `plan ${String(plan?.id)} carries ${tasks.length} tasks for ${new Set(actionIds).size} bound Actions`,
        409,
      );
    }
    return tasks;
  }
}

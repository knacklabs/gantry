import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import type {
  LiveTurnLeaseFence,
  LiveAdmissionWorkItem,
  LiveAdmissionWorkItemRepository,
} from '../../../../domain/ports/live-turns.js';
import * as pgSchema from '../schema/schema.js';
import { CanonicalMessageOpsService } from '../services/canonical-message-ops-service.js';
import type {
  CanonicalDb,
  CanonicalExecutor,
} from './canonical-graph-repository.postgres.js';
import { PostgresCanonicalMessageRepository } from './canonical-message-repository.postgres.js';
import { QUIET_WINDOW_REASON } from './live-admission-work-item-repository.postgres.js';
import { toLiveAdmissionWorkItem } from './live-turn-row.postgres.js';
import { activeRunLeaseFence } from './run-lease-fence.postgres.js';

// A recovered turn keeps its run id. The lease distinguishes its new owner
// from the old worker even when they take exactly the same messages.
function ownerFence(input: { consumedBy: string; fence?: LiveTurnLeaseFence }) {
  if (!input.fence) return undefined;
  return activeRunLeaseFence({
    runId: input.consumedBy.slice('turn:'.length).split('/command:')[0]!,
    fence: input.fence,
    now: sql`clock_timestamp()`,
  });
}

export async function takeInput(
  db: CanonicalDb,
  input: Parameters<LiveAdmissionWorkItemRepository['takeInput']>[0],
): Promise<LiveAdmissionWorkItem[]> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`live_admission_active_backlog:${input.scope.appId}`}))`,
    );
    const candidates = await tx
      .select()
      .from(items)
      .where(
        and(
          eq(items.appId, input.scope.appId),
          eq(items.conversationId, input.scope.conversationId),
          input.scope.threadId === null
            ? isNull(items.threadId)
            : eq(items.threadId, input.scope.threadId),
          input.scope.agentId === null
            ? isNull(items.agentId)
            : eq(items.agentId, input.scope.agentId),
          sql`${items.providerAccountId} IS NOT DISTINCT FROM ${input.scope.providerAccountId}`,
          isNull(items.consumedAt),
          ownerFence(input),
          input.excludeWaiting
            ? sql`NOT (${items.state} = 'deferred' AND ${items.deferredReason} IS NOT DISTINCT FROM ${QUIET_WINDOW_REASON} AND coalesce(${items.deferUntil} > clock_timestamp(), false))`
            : undefined,
        ),
      )
      .orderBy(asc(items.receiveOrder), asc(items.id))
      .limit(Math.max(1, Math.floor(input.limit)))
      .for('update');
    if (candidates.length === 0) return [];
    if (input.peek) return candidates.map(toLiveAdmissionWorkItem);
    const messages = input.stopAfter
      ? await new CanonicalMessageOpsService(
          new PostgresCanonicalMessageRepository(tx),
        ).getMessagesByIds(
          input.scope,
          candidates.map((row) => row.messageId),
        )
      : [];
    if (input.stopAfter) {
      if (messages.length !== candidates.length)
        throw new Error('Taken input has no scoped message row');
      const end = messages.findIndex(input.stopAfter);
      if (end >= 0) candidates.splice(end + 1);
    }
    const rows = await tx
      .update(items)
      .set({
        consumedAt: sql`clock_timestamp()`,
        consumedBy: input.consumedBy,
        attemptCount: input.countAttempt
          ? sql`${items.attemptCount} + 1`
          : undefined,
      })
      .where(
        inArray(
          items.id,
          candidates.map(({ id }) => id),
        ),
      )
      .returning();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return candidates.map(({ id }, index) => ({
      ...toLiveAdmissionWorkItem(byId.get(id)!),
      ...(messages[index] ? { message: messages[index] } : {}),
    }));
  });
}

export async function commitInput(
  db: CanonicalDb,
  input: Parameters<LiveAdmissionWorkItemRepository['commitInput']>[0],
): Promise<boolean> {
  if (!input.ids.length) return false;
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  return db.transaction(async (tx) => {
    const owned = and(
      inArray(items.id, [...input.ids]),
      eq(items.consumedBy, input.consumedBy),
      isNotNull(items.consumedAt),
      isNull(items.committedAt),
    );
    const rows = await tx
      .select({ id: items.id })
      .from(items)
      .where(and(owned, ownerFence(input)))
      .orderBy(asc(items.receiveOrder))
      .for('update');
    if (rows.length !== input.ids.length) return false;
    await tx
      .update(items)
      .set({ committedAt: sql`clock_timestamp()` })
      .where(owned);
    return true;
  });
}

export async function releaseInput(
  db: CanonicalExecutor,
  input: Parameters<LiveAdmissionWorkItemRepository['releaseInput']>[0],
): Promise<number> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const followUpPrefix = `${input.consumedBy}/command:`;
  const rows = await db
    .update(items)
    .set({
      consumedAt: null,
      consumedBy: null,
      state: 'queued',
      endedAt: null,
      claimToken: null,
      claimWorkerInstanceId: null,
      claimExpiresAt: null,
      deferUntil: null,
      deferredReason: null,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(
      and(
        input.includeFollowUps
          ? or(
              eq(items.consumedBy, input.consumedBy),
              sql`left(${items.consumedBy}, ${followUpPrefix.length}) = ${followUpPrefix}`,
            )
          : eq(items.consumedBy, input.consumedBy),
        isNotNull(items.consumedAt),
        isNull(items.committedAt),
        ownerFence(input),
      ),
    )
    .returning({ id: items.id });
  return rows.length;
}

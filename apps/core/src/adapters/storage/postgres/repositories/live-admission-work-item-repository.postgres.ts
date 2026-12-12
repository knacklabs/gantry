import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  min,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import type { InboundStopScope } from '../../../../domain/ports/inbound-events.js';
import type {
  LiveAdmissionWorkItem,
  LiveAdmissionWorkItemEnqueueResult,
  LiveAdmissionWorkItemRepository,
} from '../../../../domain/ports/live-turns.js';
import { getProvider } from '../../../../channels/provider-registry.js';
import { nowIso as currentIso } from '../../../../shared/time/datetime.js';
import * as pgSchema from '../schema/schema.js';
import type {
  CanonicalDb,
  CanonicalExecutor,
} from './canonical-graph-repository.postgres.js';

import {
  toLiveAdmissionWorkItem,
  type LiveAdmissionWorkItemRow,
} from './live-turn-row.postgres.js';
type EnqueueLiveAdmissionWorkItemInput = Parameters<
  LiveAdmissionWorkItemRepository['enqueueLiveAdmissionWorkItem']
>[0];

const QUIET_WINDOW_MS = 1_500;
const NEAR_LIMIT_QUIET_WINDOW_MS = 4_000;
const QUIET_WINDOW_CAP_SECONDS = 6;
const QUIET_WINDOW_REASON = 'quiet_window';

/**
 * How long a new message waits for the rest of its batch: 4 s when the text is
 * at least 90% of the platform's length limit (probably split), otherwise
 * 1.5 s. Session commands skip it; the caller decides that.
 */
export function quietWindowMs(text: string, providerId: string): number {
  const limit = getProvider(providerId)?.maxInboundTextLength;
  return limit !== undefined && text.length >= limit * 0.9
    ? NEAR_LIMIT_QUIET_WINDOW_MS
    : QUIET_WINDOW_MS;
}

const LIVE_ADMISSION_RETENTION_DELETE_BATCH_SIZE = 5_000;
const LIVE_ADMISSION_RETENTION_MAX_BATCHES_PER_SWEEP = 4;
const LIVE_ADMISSION_RETENTION_LOCK_KEY =
  'live_admission_terminal_retention_sweep';

export async function enqueueLiveAdmissionWorkItem(
  db: CanonicalDb,
  input: EnqueueLiveAdmissionWorkItemInput,
  maxLiveAdmissionBacklog: number,
): Promise<LiveAdmissionWorkItemEnqueueResult> {
  return db.transaction((tx) =>
    enqueueLiveAdmissionWorkItemWithExecutor(
      tx,
      input,
      maxLiveAdmissionBacklog,
    ),
  );
}

export async function enqueueLiveAdmissionWorkItemWithExecutor(
  db: CanonicalExecutor,
  input: EnqueueLiveAdmissionWorkItemInput & { stopped?: boolean },
  maxLiveAdmissionBacklog: number,
): Promise<LiveAdmissionWorkItemEnqueueResult> {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`live_admission_active_backlog:${input.appId}`}))`,
  );
  const existing = await findLiveAdmissionWorkItemByIdempotencyKey(
    db,
    input.idempotencyKey,
  );
  const replayed =
    existing ?? (await findLiveAdmissionWorkItemById(db, input.id));
  if (replayed) {
    return { outcome: 'replayed', item: replayed };
  }
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const [active] = await db
    .select({ count: count() })
    .from(items)
    .where(
      and(
        eq(items.appId, input.appId),
        inArray(items.state, ['queued', 'claimed', 'deferred']),
      ),
    );
  if (!input.stopped && (active?.count ?? 0) >= maxLiveAdmissionBacklog) {
    return { outcome: 'overloaded' };
  }
  const now = input.now ?? currentIso();
  const windowMs = input.stopped ? 0 : (input.quietWindowMs ?? 0);
  // The conversation's batch: items still in their quiet window. A new
  // message restarts the wait for all of them, capped 6 s after the first.
  const waiting = and(
    eq(items.appId, input.appId),
    eq(items.conversationId, input.conversationId),
    input.threadId == null
      ? isNull(items.threadId)
      : eq(items.threadId, input.threadId),
    input.agentId == null
      ? isNull(items.agentId)
      : eq(items.agentId, input.agentId),
    sql`${items.providerAccountId} IS NOT DISTINCT FROM ${input.providerAccountId ?? null}`,
    eq(items.state, 'deferred'),
    eq(items.deferredReason, QUIET_WINDOW_REASON),
    isNull(items.consumedAt),
  );
  const row: typeof items.$inferInsert = {
    id: input.id,
    appId: input.appId,
    agentId: input.agentId ?? null,
    agentSessionId: input.agentSessionId ?? null,
    conversationId: input.conversationId,
    threadId: input.threadId ?? null,
    providerAccountId: input.providerAccountId ?? null,
    queueJid: input.queueJid,
    messageId: input.messageId,
    messageCursor: input.messageCursor,
    inboundEventId: input.inboundOrigin?.eventId ?? null,
    inboundSeq: input.inboundOrigin?.seq ?? null,
    inboundProviderId: input.inboundOrigin?.providerId ?? null,
    inboundConnectionId: input.inboundOrigin?.connectionId ?? null,
    inboundRawChannelId: input.inboundOrigin?.rawChannelId ?? null,
    inboundRawThreadId: input.inboundOrigin?.rawThreadId ?? null,
    senderUserId: input.senderUserId ?? null,
    senderDisplayName: input.senderDisplayName ?? null,
    idempotencyKey: input.idempotencyKey,
    state: input.stopped ? 'canceled' : windowMs > 0 ? 'deferred' : 'queued',
    consumedAt: input.stopped ? now : null,
    consumedBy: input.stopped ? 'inbound_stop' : null,
    sourceKind: 'message',
    triggerDecisionJson: input.triggerDecision ?? {},
    claimWorkerInstanceId: null,
    claimToken: null,
    claimExpiresAt: null,
    fencingVersion: 0,
    retryCount: 0,
    failureCount: 0,
    deferUntil: null,
    deferredReason: windowMs > 0 ? QUIET_WINDOW_REASON : null,
    updatedAt: now,
    claimedAt: null,
    endedAt: input.stopped ? now : null,
  };
  const turns = pgSchema.liveTurnsPostgres;
  // The agent is working only once a turn's runner registered; a claimed turn
  // may still keep its batch as history without running it. A turn runs one
  // queue, so its key pins the same chat, thread, agent and account.
  const receivedDuringTurn = sql`case when exists (select 1 from ${turns}
    where ${turns.appId} = ${input.appId}
    and ${turns.pendingMessageJson}->>'queueJid' = ${input.queueJid}
    and ${turns.state} in ('running', 'awaiting_interaction', 'setup_required'))
    then '{"receivedDuringTurn": true}'::jsonb else '{}'::jsonb end`;
  const inserted = await db
    .insert(pgSchema.liveAdmissionWorkItemsPostgres)
    .values({
      ...row,
      triggerDecisionJson: sql`${JSON.stringify(row.triggerDecisionJson)}::jsonb || ${receivedDuringTurn}`,
      deferUntil:
        windowMs > 0
          ? sql`least(clock_timestamp() + make_interval(secs => ${windowMs / 1000}), coalesce((select min(${items.createdAt}) from ${items} where ${waiting}), clock_timestamp()) + make_interval(secs => ${QUIET_WINDOW_CAP_SECONDS}))`
          : null,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted.length > 0) {
    const item = inserted[0]!;
    if (windowMs > 0) {
      await db
        .update(items)
        .set({ deferUntil: item.deferUntil })
        .where(and(waiting, ne(items.id, item.id)));
    }
    return { outcome: 'enqueued', item: toLiveAdmissionWorkItem(item) };
  }
  const conflicting = await findLiveAdmissionWorkItemByIdempotencyKey(
    db,
    input.idempotencyKey,
  );
  const conflictReplay =
    conflicting ?? (await findLiveAdmissionWorkItemById(db, input.id));
  if (!conflictReplay) {
    throw new Error('Live admission work item conflict was not replayable.');
  }
  return { outcome: 'replayed', item: conflictReplay };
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
      .select({ id: items.id })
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
          input.excludeWaiting
            ? sql`NOT (${items.state} = 'deferred' AND ${items.deferredReason} IS NOT DISTINCT FROM ${QUIET_WINDOW_REASON} AND coalesce(${items.deferUntil} > clock_timestamp(), false))`
            : undefined,
        ),
      )
      .orderBy(asc(items.receiveOrder), asc(items.id))
      .limit(Math.max(1, Math.floor(input.limit)))
      .for('update', { skipLocked: true });
    if (candidates.length === 0) return [];
    const rows = await tx
      .update(items)
      .set({ consumedAt: sql`clock_timestamp()`, consumedBy: input.consumedBy })
      .where(
        inArray(
          items.id,
          candidates.map(({ id }) => id),
        ),
      )
      .returning();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return candidates.map(({ id }) => toLiveAdmissionWorkItem(byId.get(id)!));
  });
}

export async function listUnconsumedLiveAdmissionQueueJids(
  db: CanonicalDb,
  input: { appId: string },
): Promise<string[]> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .selectDistinct({ queueJid: items.queueJid })
    .from(items)
    .where(and(eq(items.appId, input.appId), isNull(items.consumedAt)))
    .orderBy(asc(items.queueJid));
  return rows.map(({ queueJid }) => queueJid);
}

export async function releaseInput(
  db: CanonicalDb,
  input: {
    consumedBy: string;
    includeFollowUps?: boolean;
    followUpsOnly?: boolean;
  },
): Promise<number> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const followUpPrefix = `${input.consumedBy}/command:`;
  const rows = await db
    .update(items)
    .set({ consumedAt: null, consumedBy: null })
    .where(
      and(
        input.followUpsOnly
          ? sql`left(${items.consumedBy}, ${followUpPrefix.length}) = ${followUpPrefix}`
          : input.includeFollowUps
            ? or(
                eq(items.consumedBy, input.consumedBy),
                sql`left(${items.consumedBy}, ${followUpPrefix.length}) = ${followUpPrefix}`,
              )
            : eq(items.consumedBy, input.consumedBy),
        isNotNull(items.consumedAt),
      ),
    )
    .returning({ id: items.id });
  return rows.length;
}

export async function consumeInputItem(
  db: CanonicalDb,
  input: { id: string; consumedBy: string; expectedConsumedBy?: string },
): Promise<boolean> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .update(items)
    .set({ consumedAt: sql`clock_timestamp()`, consumedBy: input.consumedBy })
    .where(
      and(
        eq(items.id, input.id),
        input.expectedConsumedBy
          ? or(
              eq(items.consumedBy, input.expectedConsumedBy),
              isNull(items.consumedAt),
            )
          : isNull(items.consumedAt),
      ),
    )
    .returning({ id: items.id });
  return rows.length === 1;
}

// The caller holds the app admission lock. Only unconsumed predecessors in
// this exact source and destination are canceled; intake order is unchanged.
export async function cancelWaitingInboundPredecessors(
  tx: CanonicalExecutor,
  scope: InboundStopScope,
  seq: number,
): Promise<void> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  await tx
    .update(items)
    .set({
      consumedAt: sql`clock_timestamp()`,
      consumedBy: 'inbound_stop',
      state: 'canceled',
      endedAt: sql`clock_timestamp()`,
      updatedAt: sql`clock_timestamp()`,
      claimToken: null,
      claimWorkerInstanceId: null,
      claimExpiresAt: null,
      deferUntil: null,
      deferredReason: null,
    })
    .where(
      and(
        eq(items.appId, scope.appId),
        eq(items.conversationId, scope.conversationId),
        sql`${items.threadId} IS NOT DISTINCT FROM ${scope.threadId}`,
        sql`${items.agentId} IS NOT DISTINCT FROM ${scope.agentId}`,
        sql`${items.providerAccountId} IS NOT DISTINCT FROM ${scope.providerAccountId}`,
        eq(items.inboundProviderId, scope.providerId),
        eq(items.inboundConnectionId, scope.connectionId),
        eq(items.inboundRawChannelId, scope.rawChannelId),
        sql`${items.inboundRawThreadId} IS NOT DISTINCT FROM ${scope.rawThreadId}`,
        lt(items.inboundSeq, seq),
        isNull(items.consumedAt),
      ),
    );
}

export async function consumeAll(
  db: CanonicalDb,
  input: Parameters<LiveAdmissionWorkItemRepository['consumeAll']>[0],
): Promise<number> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .update(items)
    .set({ consumedAt: sql`clock_timestamp()`, consumedBy: input.consumedBy })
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
        // Whatever its admission state: a batch whose window ended while it
        // waited for capacity is still a batch that hasn't started.
        input.waitingBefore === undefined
          ? undefined
          : lt(items.receiveOrder, input.waitingBefore),
      ),
    )
    .returning({ id: items.id });
  return rows.length;
}

export async function claimLiveAdmissionWorkItems(
  db: CanonicalDb,
  input: {
    appId: string;
    workerInstanceId: string;
    claimToken: string;
    claimExpiresAt: string;
    limit: number;
    now?: string;
  },
): Promise<LiveAdmissionWorkItem[]> {
  const now = input.now ?? currentIso();
  const limit = Math.max(1, Math.floor(input.limit));
  const candidateLimit = limit * 4;
  return db.transaction(async (tx) => {
    const items = pgSchema.liveAdmissionWorkItemsPostgres;
    const candidates = await tx.execute<{ id: string }>(sql`
      WITH queued AS (
        SELECT ${items.id} AS id, ${items.createdAt} AS created_at
        FROM ${items}
        WHERE ${items.appId} = ${input.appId}
          AND ${items.state} = 'queued'
        ORDER BY ${items.createdAt} ASC, ${items.id} ASC
        LIMIT ${candidateLimit}
        FOR UPDATE SKIP LOCKED
      ),
      due_deferred AS (
        SELECT ${items.id} AS id, ${items.createdAt} AS created_at
        FROM ${items}
        WHERE ${items.appId} = ${input.appId}
          AND ${items.state} = 'deferred'
          AND ${items.deferUntil} <= ${now}
        ORDER BY ${items.deferUntil} ASC, ${items.createdAt} ASC, ${items.id} ASC
        LIMIT ${candidateLimit}
        FOR UPDATE SKIP LOCKED
      ),
      null_deferred AS (
        SELECT ${items.id} AS id, ${items.createdAt} AS created_at
        FROM ${items}
        WHERE ${items.appId} = ${input.appId}
          AND ${items.state} = 'deferred'
          AND ${items.deferUntil} IS NULL
        ORDER BY ${items.createdAt} ASC, ${items.id} ASC
        LIMIT ${candidateLimit}
        FOR UPDATE SKIP LOCKED
      ),
      expired_claimed AS (
        SELECT ${items.id} AS id, ${items.createdAt} AS created_at
        FROM ${items}
        WHERE ${items.appId} = ${input.appId}
          AND ${items.state} = 'claimed'
          AND ${items.claimExpiresAt} IS NOT NULL
          AND ${items.claimExpiresAt} <= ${now}
        ORDER BY ${items.claimExpiresAt} ASC, ${items.createdAt} ASC, ${items.id} ASC
        LIMIT ${candidateLimit}
        FOR UPDATE SKIP LOCKED
      ),
      candidates AS (
        SELECT id, created_at FROM queued
        UNION ALL
        SELECT id, created_at FROM due_deferred
        UNION ALL
        SELECT id, created_at FROM null_deferred
        UNION ALL
        SELECT id, created_at FROM expired_claimed
      )
      SELECT id
      FROM candidates
      ORDER BY created_at ASC, id ASC
      LIMIT ${limit}
    `);
    const ids = candidates.rows.map((candidate) => candidate.id);
    if (ids.length === 0) return [];
    const rows = await tx
      .update(items)
      .set({
        state: 'claimed',
        claimWorkerInstanceId: input.workerInstanceId,
        claimToken: input.claimToken,
        claimExpiresAt: input.claimExpiresAt,
        fencingVersion: sql`${items.fencingVersion} + 1`,
        retryCount: sql`${items.retryCount} + 1`,
        deferUntil: null,
        deferredReason: null,
        claimedAt: now,
        updatedAt: now,
      })
      .where(inArray(items.id, ids))
      .returning();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids
      .map((id) => byId.get(id))
      .filter((row): row is LiveAdmissionWorkItemRow => Boolean(row))
      .map(toLiveAdmissionWorkItem);
  });
}

export async function nextLiveAdmissionDueAt(
  db: CanonicalDb,
  input: { appId: string },
): Promise<string | null> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const [row] = await db
    .select({ dueAt: min(items.deferUntil) })
    .from(items)
    .where(and(eq(items.appId, input.appId), eq(items.state, 'deferred')));
  return row?.dueAt ?? null;
}

export async function renewLiveAdmissionWorkItemClaim(
  db: CanonicalDb,
  input: {
    id: string;
    claimToken: string;
    workerInstanceId: string;
    claimExpiresAt: string;
    now?: string;
  },
): Promise<boolean> {
  const now = input.now ?? currentIso();
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .update(items)
    .set({
      claimExpiresAt: input.claimExpiresAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(items.id, input.id),
        eq(items.state, 'claimed'),
        eq(items.claimToken, input.claimToken),
        eq(items.claimWorkerInstanceId, input.workerInstanceId),
      ),
    )
    .returning({ id: items.id });
  return rows.length > 0;
}

export async function deferLiveAdmissionWorkItem(
  db: CanonicalDb,
  input: {
    id: string;
    claimToken: string;
    workerInstanceId: string;
    reason: 'queued_capacity' | 'listener_degraded' | 'retry';
    deferUntil: string;
    countFailure?: boolean;
    now?: string;
  },
): Promise<boolean> {
  const now = input.now ?? currentIso();
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .update(items)
    .set({
      state: 'deferred',
      claimWorkerInstanceId: null,
      claimToken: null,
      claimExpiresAt: null,
      failureCount: input.countFailure
        ? sql`${items.failureCount} + 1`
        : sql`${items.failureCount}`,
      deferUntil: input.deferUntil,
      deferredReason: input.reason,
      updatedAt: now,
    })
    .where(
      and(
        eq(items.id, input.id),
        eq(items.state, 'claimed'),
        eq(items.claimToken, input.claimToken),
        eq(items.claimWorkerInstanceId, input.workerInstanceId),
      ),
    )
    .returning({ id: items.id });
  return rows.length > 0;
}

export async function settleLiveAdmissionWorkItem(
  db: CanonicalDb,
  input: {
    id: string;
    claimToken: string;
    workerInstanceId: string;
    state: Extract<
      LiveAdmissionWorkItem['state'],
      'completed' | 'failed' | 'canceled'
    >;
    now?: string;
  },
): Promise<boolean> {
  const now = input.now ?? currentIso();
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .update(items)
    .set({
      state: input.state,
      updatedAt: now,
      endedAt: now,
    })
    .where(
      and(
        eq(items.id, input.id),
        eq(items.state, 'claimed'),
        eq(items.claimToken, input.claimToken),
        eq(items.claimWorkerInstanceId, input.workerInstanceId),
      ),
    )
    .returning({ id: items.id });
  return rows.length > 0;
}

export async function deleteExpiredTerminalLiveAdmissionWorkItems(
  db: CanonicalDb,
  cutoffIso: string,
): Promise<{ deleted: number; more: boolean }> {
  let deleted = 0;
  // Bounded per invocation so a large first-deploy backlog cannot stall the
  // scheduler maintenance pass; the caller re-runs while `more` is true.
  for (let i = 0; i < LIVE_ADMISSION_RETENTION_MAX_BATCHES_PER_SWEEP; i++) {
    const batchCount = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${LIVE_ADMISSION_RETENTION_LOCK_KEY}))`,
      );
      const items = pgSchema.liveAdmissionWorkItemsPostgres;
      const result = await tx.execute<{ id: string }>(sql`
        WITH expired AS (
          SELECT ${items.id}
          FROM ${items}
          WHERE ${items.state} IN ('completed', 'failed', 'canceled')
            AND ${items.consumedAt} IS NOT NULL
            AND coalesce(${items.endedAt}, ${items.updatedAt}) < ${cutoffIso}
          ORDER BY coalesce(${items.endedAt}, ${items.updatedAt}) ASC, ${items.id} ASC
          LIMIT ${LIVE_ADMISSION_RETENTION_DELETE_BATCH_SIZE}
        )
        DELETE FROM ${items}
        WHERE ${items.id} IN (SELECT id FROM expired)
          AND ${items.state} IN ('completed', 'failed', 'canceled')
          AND ${items.consumedAt} IS NOT NULL
          AND coalesce(${items.endedAt}, ${items.updatedAt}) < ${cutoffIso}
        RETURNING ${items.id}
      `);
      return result.rows.length;
    });
    deleted += batchCount;
    if (batchCount < LIVE_ADMISSION_RETENTION_DELETE_BATCH_SIZE) {
      return { deleted, more: false };
    }
  }
  return { deleted, more: true };
}

async function findLiveAdmissionWorkItemByIdempotencyKey(
  db: CanonicalExecutor,
  idempotencyKey: string,
): Promise<LiveAdmissionWorkItem | null> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db
    .select()
    .from(items)
    .where(eq(items.idempotencyKey, idempotencyKey))
    .limit(1);
  const row = rows[0];
  return row ? toLiveAdmissionWorkItem(row) : null;
}

async function findLiveAdmissionWorkItemById(
  db: CanonicalExecutor,
  id: string,
): Promise<LiveAdmissionWorkItem | null> {
  const items = pgSchema.liveAdmissionWorkItemsPostgres;
  const rows = await db.select().from(items).where(eq(items.id, id)).limit(1);
  const row = rows[0];
  return row ? toLiveAdmissionWorkItem(row) : null;
}

// Caller holds the admission lock, before any canonical message replacement.
export async function findLiveAdmissionReplay(
  db: CanonicalExecutor,
  id: string,
  idempotencyKey: string,
): Promise<LiveAdmissionWorkItem | null> {
  return (
    (await findLiveAdmissionWorkItemByIdempotencyKey(db, idempotencyKey)) ??
    findLiveAdmissionWorkItemById(db, id)
  );
}

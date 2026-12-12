import { randomUUID } from 'node:crypto';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { normalizeProviderId } from '../../../../channels/provider-registry.js';
import {
  type InboundEvent,
  type InboundConnectionScope,
  type SlackTimeline,
  type StagedInboundEventRepository,
  type InboundSaveResult,
  type InboundInteractionSave,
  type InboundSweepInput,
  type InboundClaimInput,
  type InboundClaimGuard,
  type InboundClaimedEvent,
  type InboundWriteResult,
  type InboundEventRepository,
  type InboundDestination,
  type InboundRouteReceipt,
  type InboundStopReceipt,
  type InboundStopInput,
  type InboundReceiptResult,
  type InboundHeldDeleteScope,
  INBOUND_EVENT_RETRY_GAPS_MS,
  INBOUND_EVENT_BUDGET_MS,
  INBOUND_EVENT_CLAIM_MS,
} from '../../../../domain/ports/inbound-events.js';
import { toIso } from '../../../../shared/time/datetime.js';
import { inboundEventsPostgres as events } from '../schema/inbound-events.js';
import type {
  CanonicalDb,
  CanonicalTx,
} from './canonical-graph-repository.postgres.js';

import {
  lockConnection,
  reconcileSlackReplay,
  readSlackReplay,
  advanceSlackReplay,
  checkHistorySave,
  expirable,
} from './inbound-replay.postgres.js';
import { advanceInboundStopCutoff } from './canonical-router-state-repository.postgres.js';
import { cancelWaitingInboundPredecessors } from './live-admission-work-item-repository.postgres.js';
import { findInboundStopTarget } from './live-turn-repository.postgres.js';
import { appendLiveTurnCommandInTransaction } from './live-turn-command-row.postgres.js';

const identifier = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const ordinaryEventInputSchema = z.strictObject({
  appId: identifier,
  providerId: identifier.refine(
    (value) => value !== 'app' && normalizeProviderId(value) === value,
  ),
  connectionId: identifier,
  kind: z.enum(['message', 'slash']),
  eventKey: identifier,
  rawChannelId: identifier,
  rawThreadId: identifier.nullable(),
  rawMessageId: identifier.nullable(),
  payload: z.json(),
  control: z
    .strictObject({
      actorId: identifier,
      text: z.string(),
      entities: z.json().nullable(),
      routeSelector: identifier.nullable(),
    })
    .nullable(),
});
const inboundEventInputSchema = z.discriminatedUnion('kind', [
  ordinaryEventInputSchema,
  ordinaryEventInputSchema.extend({
    kind: z.literal('malformed'),
    rawChannelId: z.union([identifier, z.literal('')]),
    control: z.null(),
    reason: z.enum(['missing_identity', 'invalid_scope', 'invalid_message']),
  }),
]);

const receiptSchema = z.object({
  providerAccountId: identifier,
  agentId: identifier,
  conversationId: identifier,
  threadId: identifier.nullable(),
  outcome: z.enum([
    'admitted',
    'dropped',
    'stopped',
    'answered',
    'control',
    'refused',
  ]),
  targetTurnId: identifier.nullable(),
  commandId: identifier.nullable(),
});
function sameDestination(a: InboundDestination, b: InboundDestination) {
  return (
    a.providerAccountId === b.providerAccountId &&
    a.agentId === b.agentId &&
    a.conversationId === b.conversationId &&
    a.threadId === b.threadId
  );
}

function fromRow(row: typeof events.$inferSelect): InboundEvent {
  return {
    ...row,
    receivedAt: toIso(row.receivedAt),
    claimExpiresAt: row.claimExpiresAt ? toIso(row.claimExpiresAt) : null,
    deadlineAt: row.deadlineAt ? toIso(row.deadlineAt) : null,
    nextAttemptAt: row.nextAttemptAt ? toIso(row.nextAttemptAt) : null,
    settledAt: row.settledAt ? toIso(row.settledAt) : null,
  };
}

export class PostgresInboundEventRepository implements StagedInboundEventRepository {
  constructor(private readonly db: CanonicalDb) {}

  reconcileSlackReplay(
    scope: InboundConnectionScope,
    timelines: readonly SlackTimeline[],
    seed: string,
  ) {
    return reconcileSlackReplay(this.db, scope, timelines, seed);
  }

  readSlackReplay(scope: InboundConnectionScope, timeline: SlackTimeline) {
    return readSlackReplay(this.db, scope, timeline);
  }

  advanceSlackReplay(
    scope: InboundConnectionScope,
    timeline: SlackTimeline,
    expected: string,
    next: string,
  ) {
    return advanceSlackReplay(this.db, scope, timeline, expected, next);
  }

  async save(
    input: unknown,
    interaction?: InboundInteractionSave,
    history?: SlackTimeline,
  ): Promise<InboundSaveResult> {
    const signal = interaction?.signal;
    if (
      typeof input === 'object' &&
      input !== null &&
      'outcome' in input &&
      input.outcome === 'unsupported'
    )
      return { outcome: 'unsupported' };
    const parsed = inboundEventInputSchema.safeParse(input);
    if (!parsed.success) return { outcome: 'invalid' };
    const event = parsed.data;
    return this.db.transaction(async (tx) => {
      signal?.throwIfAborted();
      // The bound connection FIFO preserves call order; this lock prevents a
      // later worker's save from allocating/committing past an uncommitted save.
      await lockConnection(tx, event);
      signal?.throwIfAborted();
      if (history) {
        const outcome = await checkHistorySave(tx, event, history);
        if (outcome) return { outcome };
      }
      const identity = and(
        eq(events.appId, event.appId),
        eq(events.providerId, event.providerId),
        eq(events.connectionId, event.connectionId),
        eq(events.kind, event.kind),
        eq(events.eventKey, event.eventKey),
      );
      const [existing] = await tx
        .select()
        .from(events)
        .where(identity)
        .limit(1);
      if (existing) return { outcome: 'duplicate', event: fromRow(existing) };
      signal?.throwIfAborted();
      const [saved] = await tx
        .insert(events)
        .values({
          id: randomUUID(),
          ...event,
          failedOperation: event.kind === 'malformed' ? event.reason : null,
        })
        .returning();
      // Abort before returning control to the transaction's COMMIT. Once
      // COMMIT starts the transport cannot infer its outcome from a timeout.
      signal?.throwIfAborted();
      interaction?.onCommit();
      return { outcome: 'saved', event: fromRow(saved) };
    });
  }

  async get(id: string, appId: string): Promise<InboundEvent | null> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, id), eq(events.appId, appId)))
      .limit(1);
    return row ? fromRow(row) : null;
  }

  claimHeads(input: InboundClaimInput): Promise<InboundClaimedEvent[]> {
    return this.claim(input, false);
  }

  claimControls(input: InboundClaimInput): Promise<InboundClaimedEvent[]> {
    return this.claim(input, true);
  }

  private async claim(
    { scope, limit }: InboundClaimInput,
    controls: boolean,
  ): Promise<InboundClaimedEvent[]> {
    return this.db.transaction(async (tx) => {
      // A stable tuple avoids caller object key order changing the lock identity.
      // Control selection never waits for the ordinary lane's selection lock.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([
          'inbound-claim',
          scope.appId,
          scope.providerId,
          scope.connectionId,
          controls,
        ])}, 0))`,
      );
      const scoped = and(
        eq(events.appId, scope.appId),
        eq(events.providerId, scope.providerId),
        eq(events.connectionId, scope.connectionId),
      );
      const lane = controls
        ? sql`${events.control} IS NOT NULL`
        : sql`${events.control} IS NULL`;
      await tx
        .update(events)
        .set({
          state: 'set_aside',
          claimToken: null,
          claimExpiresAt: null,
          nextAttemptAt: null,
          failedOperation: sql`CASE WHEN ${events.deadlineAt} <= clock_timestamp() THEN 'deadline_expired' ELSE 'attempts_exhausted' END`,
        })
        .where(
          and(
            scoped,
            lane,
            sql`${events.state} IN ('pending', 'claimed')`,
            sql`(${events.deadlineAt} <= clock_timestamp() OR (${events.attempts} >= 6 AND (${events.claimExpiresAt} IS NULL OR ${events.claimExpiresAt} <= clock_timestamp())))`,
          ),
        );
      let capacity = Math.max(0, Math.min(4, Math.floor(limit)));
      if (!controls) {
        const [active] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(events)
          .where(
            and(
              scoped,
              lane,
              eq(events.state, 'claimed'),
              sql`${events.claimExpiresAt} > clock_timestamp()`,
            ),
          );
        capacity = Math.min(capacity, Math.max(0, 4 - active.count));
      }
      if (!capacity) return [];
      const heads = await tx
        .select()
        .from(events)
        .where(
          and(
            scoped,
            lane,
            sql`${events.state} IN ('pending', 'claimed')`,
            sql`(${events.claimExpiresAt} IS NULL OR ${events.claimExpiresAt} <= clock_timestamp())`,
            sql`(${events.nextAttemptAt} IS NULL OR ${events.nextAttemptAt} <= clock_timestamp())`,
            controls
              ? undefined
              : sql`NOT EXISTS (SELECT 1 FROM inbound_events previous WHERE previous.app_id = ${events.appId} AND previous.provider_id = ${events.providerId} AND previous.connection_id = ${events.connectionId} AND previous.raw_channel_id = ${events.rawChannelId} AND previous.raw_thread_id IS NOT DISTINCT FROM ${events.rawThreadId} AND previous.state IN ('pending', 'claimed') AND previous.seq < ${events.seq})`,
          ),
        )
        .orderBy(events.seq)
        .limit(capacity)
        .for('update', { skipLocked: true });
      const claimed: InboundClaimedEvent[] = [];
      for (const head of heads) {
        const [row] = await tx
          .update(events)
          .set({
            state: 'claimed',
            claimToken: randomUUID(),
            attempts: head.attempts + 1,
            claimExpiresAt: sql`least(clock_timestamp() + ${INBOUND_EVENT_CLAIM_MS} * interval '1 millisecond', coalesce(${events.deadlineAt}, date_trunc('milliseconds', clock_timestamp()) + ${INBOUND_EVENT_BUDGET_MS} * interval '1 millisecond'))`,
            deadlineAt: sql`coalesce(${events.deadlineAt}, date_trunc('milliseconds', clock_timestamp()) + ${INBOUND_EVENT_BUDGET_MS} * interval '1 millisecond')`,
            nextAttemptAt: null,
          })
          .where(
            and(
              eq(events.id, head.id),
              sql`(${events.deadlineAt} IS NULL OR ${events.deadlineAt} > clock_timestamp())`,
            ),
          )
          .returning();
        if (row) claimed.push(fromRow(row) as InboundClaimedEvent);
      }
      return claimed;
    });
  }

  private guard(input: InboundClaimGuard, requireLive = true) {
    return and(
      eq(events.appId, input.appId),
      eq(events.id, input.eventId),
      eq(events.state, 'claimed'),
      eq(events.claimToken, input.claimToken),
      eq(events.deadlineAt, input.deadlineAt),
      requireLive
        ? sql`${events.deadlineAt} > clock_timestamp() AND ${events.claimExpiresAt} > clock_timestamp()`
        : undefined,
    );
  }

  async release(input: InboundClaimGuard): Promise<InboundWriteResult> {
    const rows = await this.db
      .update(events)
      .set({ state: 'pending', claimToken: null, claimExpiresAt: null })
      .where(this.guard(input, false))
      .returning({ id: events.id });
    return { outcome: rows.length ? 'applied' : 'stale_claim' };
  }

  // Take the existing app admission lock before the row lock, just as handoff
  // does. Check the live fence AFTER waits, so a late DB result cannot write.
  private async withClaim<T>(
    input: InboundClaimGuard,
    apply: (tx: CanonicalTx, row: InboundEvent) => Promise<T>,
  ): Promise<T | { outcome: 'stale_claim' }> {
    const remaining = Math.floor(Date.parse(input.deadlineAt) - Date.now());
    if (!(remaining > 0)) return { outcome: 'stale_claim' };
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('statement_timeout', ${String(remaining)}, true), set_config('lock_timeout', ${String(remaining)}, true)`,
      );
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`live_admission_active_backlog:${input.appId}`}))`,
      );
      // Refresh the row-lock budget after waiting for admission ownership.
      await tx.execute(
        sql`select set_config('statement_timeout', greatest(1, floor(extract(epoch from (${input.deadlineAt}::timestamptz - clock_timestamp())) * 1000))::text, true), set_config('lock_timeout', greatest(1, floor(extract(epoch from (${input.deadlineAt}::timestamptz - clock_timestamp())) * 1000))::text, true)`,
      );
      await tx
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.appId, input.appId), eq(events.id, input.eventId)))
        .for('update');
      const [row] = await tx.select().from(events).where(this.guard(input));
      return row ? apply(tx, fromRow(row)) : { outcome: 'stale_claim' };
    });
  }

  async renew(input: InboundClaimGuard): Promise<InboundClaimedEvent | null> {
    const result = await this.withClaim(input, async (tx) => {
      const [row] = await tx
        .update(events)
        .set({
          claimExpiresAt: sql`least(${events.deadlineAt}, clock_timestamp() + ${INBOUND_EVENT_CLAIM_MS} * interval '1 millisecond')`,
        })
        .where(this.guard(input))
        .returning();
      return row ? (fromRow(row) as InboundClaimedEvent) : null;
    });
    return result && 'outcome' in result ? null : result;
  }

  cacheUnpacked(input: Parameters<InboundEventRepository['cacheUnpacked']>[0]) {
    return this.withClaim(
      input,
      async (tx, row): Promise<InboundWriteResult | { outcome: 'deleted' }> => {
        if (row.deleted) return { outcome: 'deleted' };
        // Successful decode and destination selection are pinned together.
        if (row.unpacked) return { outcome: 'applied' };
        const rows = await tx
          .update(events)
          .set({ unpacked: input.unpacked })
          .where(this.guard(input))
          .returning({ id: events.id });
        return { outcome: rows.length ? 'applied' : 'stale_claim' };
      },
    );
  }

  recordRouteReceipt(
    input: Parameters<InboundEventRepository['recordRouteReceipt']>[0],
  ) {
    const receipt = receiptSchema.parse(input.receipt);
    return this.withClaim(
      input,
      async (
        tx,
        row,
      ): Promise<
        | {
            outcome: 'recorded' | 'duplicate';
            receipt: InboundRouteReceipt;
          }
        | { outcome: 'stale_claim' }
      > => {
        const existing = row.routeReceipts.find((item) =>
          sameDestination(item, receipt),
        );
        if (existing) return { outcome: 'duplicate', receipt: existing };
        const recorded: InboundRouteReceipt = row.deleted
          ? {
              ...receipt,
              outcome: 'dropped',
              targetTurnId: null,
              commandId: null,
            }
          : receipt;
        const rows = await tx
          .update(events)
          .set({ routeReceipts: [...row.routeReceipts, recorded] })
          .where(this.guard(input))
          .returning({ id: events.id });
        return rows.length
          ? { outcome: 'recorded', receipt: recorded }
          : { outcome: 'stale_claim' };
      },
    );
  }

  async recordStop({
    origin,
    scope,
  }: InboundStopInput): Promise<InboundReceiptResult<InboundStopReceipt>> {
    const destination = receiptSchema.parse({
      providerAccountId: scope.providerAccountId,
      agentId: scope.agentId,
      conversationId: scope.conversationId,
      threadId: scope.threadId,
      outcome: 'control',
      targetTurnId: null,
      commandId: null,
    });
    const expired = new Error('Inbound stop claim expired');
    try {
      return await this.withClaim(origin, async (tx, row) => {
        if (
          scope.appId !== row.appId ||
          scope.providerId !== row.providerId ||
          scope.connectionId !== row.connectionId ||
          scope.rawChannelId !== row.rawChannelId ||
          scope.rawThreadId !== row.rawThreadId ||
          origin.seq !== row.seq ||
          origin.providerId !== row.providerId ||
          origin.connectionId !== row.connectionId ||
          origin.rawChannelId !== row.rawChannelId ||
          origin.rawThreadId !== row.rawThreadId
        )
          throw new Error('Inbound stop scope does not match the saved event');
        const existing = row.routeReceipts.find((receipt) =>
          sameDestination(receipt, destination),
        );
        if (existing) {
          if (existing.outcome !== 'control' && existing.outcome !== 'refused')
            throw new Error(
              'Inbound stop destination already has a different receipt',
            );
          return {
            outcome: 'duplicate' as const,
            receipt: existing as InboundStopReceipt,
          };
        }
        if (!row.control)
          throw new Error('Inbound stop requires a raw control');
        const receipt: InboundStopReceipt = {
          ...destination,
          outcome: row.deleted ? 'refused' : 'control',
        };
        if (!row.deleted) {
          await advanceInboundStopCutoff(tx, scope, row.seq);
          await cancelWaitingInboundPredecessors(tx, scope, row.seq);
          const turn = await findInboundStopTarget(tx, scope);
          receipt.targetTurnId = turn?.id ?? null;
          if (turn) {
            const appended = await appendLiveTurnCommandInTransaction(tx, {
              id: randomUUID(),
              liveTurnId: turn.id,
              commandType: 'stop',
              idempotencyKey: JSON.stringify([
                'inbound-stop',
                row.id,
                destination.providerAccountId,
                destination.agentId,
                destination.conversationId,
                destination.threadId,
              ]),
            });
            if (!appended.command)
              throw new Error(
                'Locked inbound stop target rejected its command',
              );
            receipt.commandId = appended.command.id;
          }
        }
        const written = await tx
          .update(events)
          .set({ routeReceipts: [...row.routeReceipts, receipt] })
          .where(this.guard(origin))
          .returning({ id: events.id });
        // Expiry after a lock wait rolls back the cutoff and command too.
        if (!written.length) throw expired;
        return { outcome: 'recorded' as const, receipt };
      });
    } catch (error) {
      if (error === expired) return { outcome: 'stale_claim' };
      throw error;
    }
  }

  settle(input: InboundClaimGuard) {
    return this.withClaim(
      input,
      async (
        tx,
        row,
      ): Promise<InboundWriteResult | { outcome: 'incomplete_routes' }> => {
        if (
          row.unpacked?.outcome === 'message' &&
          row.unpacked.value.destinations.some(
            (destination) =>
              !row.routeReceipts.some((receipt) =>
                sameDestination(destination, receipt),
              ),
          )
        )
          return { outcome: 'incomplete_routes' };
        const rows = await tx
          .update(events)
          .set({
            state: 'completed',
            payload: null,
            control: null,
            unpacked: null,
            claimToken: null,
            claimExpiresAt: null,
            nextAttemptAt: null,
            settledAt: sql`clock_timestamp()`,
          })
          .where(this.guard(input))
          .returning({ id: events.id });
        return { outcome: rows.length ? 'applied' : 'stale_claim' };
      },
    );
  }

  retryLater(input: Parameters<InboundEventRepository['retryLater']>[0]) {
    return this.withClaim(
      input,
      async (tx, row): Promise<InboundWriteResult> => {
        const exhausted = row.attempts >= 6;
        const gap = INBOUND_EVENT_RETRY_GAPS_MS[row.attempts - 1] ?? 40_000;
        const rows = await tx
          .update(events)
          .set({
            state: exhausted ? 'set_aside' : 'pending',
            claimToken: null,
            claimExpiresAt: null,
            nextAttemptAt: exhausted
              ? null
              : sql`least(${events.deadlineAt}, clock_timestamp() + ${gap} * interval '1 millisecond')`,
            failedOperation: exhausted
              ? 'attempts_exhausted'
              : input.failedOperation,
          })
          .where(this.guard(input))
          .returning({ id: events.id });
        return { outcome: rows.length ? 'applied' : 'stale_claim' };
      },
    );
  }

  async setAside(
    input: Parameters<InboundEventRepository['setAside']>[0],
  ): Promise<InboundWriteResult> {
    const rows = await this.db
      .update(events)
      .set({
        state: 'set_aside',
        claimToken: null,
        claimExpiresAt: null,
        nextAttemptAt: null,
        failedOperation: input.failedOperation,
      })
      .where(this.guard(input, false))
      .returning({ id: events.id });
    return { outcome: rows.length ? 'applied' : 'stale_claim' };
  }

  async countSetAside({ appId }: { appId: string }) {
    const rows = await this.db
      .select({
        provider: events.providerId,
        total: sql<number>`count(*)`.mapWith(Number),
      })
      .from(events)
      .where(and(eq(events.appId, appId), eq(events.state, 'set_aside')))
      .groupBy(events.providerId);
    return Object.fromEntries(
      rows.map(({ provider, total }) => [provider, total]),
    );
  }

  async sweepCompleted({
    appId,
    settledBefore,
    limit,
  }: InboundSweepInput): Promise<number> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return 0;
    const eligible = sql`inbox.app_id = ${appId} AND inbox.state = 'completed'
      AND inbox.settled_at < ${settledBefore}::timestamptz AND ${expirable}`;
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        SELECT id FROM ${events} AS inbox WHERE ${eligible}
        ORDER BY settled_at, id LIMIT ${limit} FOR UPDATE
      `);
      if (!rows.length) return 0;
      // A separate statement sees cursors committed while we waited for locks.
      const result = await tx.execute(sql`
        DELETE FROM ${events} AS inbox
        WHERE inbox.id = ANY(${sql.param(rows.map((row) => row.id))}::text[]) AND ${eligible}
      `);
      return result.rowCount ?? 0;
    });
  }

  async markHeldDeleted(scope: InboundHeldDeleteScope): Promise<number> {
    const ids = [...new Set(scope.rawMessageIds)].sort();
    if (!ids.length) return 0;
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`live_admission_active_backlog:${scope.appId}`}))`,
      );
      const rows = await tx
        .update(events)
        .set({ deleted: true })
        .where(
          and(
            eq(events.appId, scope.appId),
            eq(events.providerId, scope.providerId),
            eq(events.connectionId, scope.connectionId),
            eq(events.rawChannelId, scope.rawChannelId),
            inArray(events.rawMessageId, ids),
            sql`${events.state} IN ('pending', 'claimed', 'set_aside')`,
          ),
        )
        .returning({ id: events.id });
      return rows.length;
    });
  }
}

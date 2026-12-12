import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';

import type {
  LiveAdmissionWorkItem,
  LiveAdmissionClaimInput,
  LiveAdmissionWorkItemRepository,
  LiveAdmissionWorkItemEnqueueResult,
  LiveTurn,
  LiveTurnAgentRunCompletion,
  LiveTurnCommandAppendInput,
  LiveTurnCommand,
  LiveTurnCommandNotifier,
  LiveTurnCoordinationRepository,
  LiveTurnLeaseFence,
  LiveTurnScope,
  LiveTurnState,
} from '../../../../domain/ports/live-turns.js';
import {
  LIVE_TURN_TERMINAL_STATES,
  isTerminalLiveTurnState,
  makeLiveTurnScopeKey,
} from '../../../../domain/ports/live-turns.js';
import { nowIso as currentIso } from '../../../../shared/time/datetime.js';
import * as pgSchema from '../schema/schema.js';
import type { InboundStopScope } from '../../../../domain/ports/inbound-events.js';
import type {
  CanonicalDb,
  CanonicalExecutor,
} from './canonical-graph-repository.postgres.js';
import { activeRunLeaseFence } from './run-lease-fence.postgres.js';
import {
  claimLiveAdmissionWorkItems,
  consumeAll,
  consumeInputItem,
  deleteExpiredTerminalLiveAdmissionWorkItems,
  deferLiveAdmissionWorkItem,
  enqueueLiveAdmissionWorkItem,
  listUnconsumedLiveAdmissionQueueJids,
  nextLiveAdmissionDueAt,
  renewLiveAdmissionWorkItemClaim,
  releaseInput,
  settleLiveAdmissionWorkItem,
  takeInput,
} from './live-admission-work-item-repository.postgres.js';
import { getOldestWaitingLiveAdmission as queryOldestWaitingLiveAdmission } from './live-waiting-admission-query.postgres.js';
import {
  appendLiveTurnCommand as appendLiveTurnCommandRow,
  toLiveTurnCommand,
} from './live-turn-command-row.postgres.js';
import {
  isUniqueViolation,
  settleRunLeaseTx,
} from './worker-coordination-lease.postgres.js';

import { toLiveTurn, type LiveTurnRow } from './live-turn-row.postgres.js';

const TERMINAL_STATES = [...LIVE_TURN_TERMINAL_STATES];

export class PostgresLiveTurnRepository implements LiveTurnCoordinationRepository {
  constructor(
    private readonly db: CanonicalDb,
    private readonly commandNotifier?: LiveTurnCommandNotifier,
    private readonly maxLiveAdmissionBacklog = 100,
  ) {}

  async takeInput(
    input: Parameters<typeof takeInput>[1],
  ): Promise<LiveAdmissionWorkItem[]> {
    return takeInput(this.db, input);
  }

  async listUnconsumedLiveAdmissionQueueJids(input: {
    appId: string;
  }): Promise<string[]> {
    return listUnconsumedLiveAdmissionQueueJids(this.db, input);
  }

  async consumeInputItem(input: {
    id: string;
    consumedBy: string;
    expectedConsumedBy?: string;
  }): Promise<boolean> {
    return consumeInputItem(this.db, input);
  }

  async releaseInput(
    input: Parameters<LiveAdmissionWorkItemRepository['releaseInput']>[0],
  ): Promise<number> {
    return releaseInput(this.db, input);
  }

  async hasDeliveredOutputForRun(input: { runId: string }): Promise<boolean> {
    const deliveries = pgSchema.outboundDeliveriesPostgres;
    const deliveryItems = pgSchema.outboundDeliveryItemsPostgres;
    const sentDelivery = await this.db
      .select({ id: deliveryItems.id })
      .from(deliveryItems)
      .innerJoin(deliveries, eq(deliveryItems.deliveryId, deliveries.id))
      .where(
        and(
          eq(deliveries.runId, input.runId),
          inArray(deliveryItems.status, ['sent', 'partially_delivered']),
        ),
      )
      .limit(1);
    if (sentDelivery.length > 0) return true;

    const messages = pgSchema.messagesPostgres;
    const prefix = `streamed-outbound:${input.runId}:`;
    const sentStream = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          sql`left(${messages.externalRefJson} ->> 'id', ${prefix.length}) = ${prefix}`,
          inArray(messages.deliveryStatus, ['sent', 'partially_sent']),
        ),
      )
      .limit(1);
    return sentStream.length > 0;
  }

  async consumeAll(input: Parameters<typeof consumeAll>[1]): Promise<number> {
    return consumeAll(this.db, input);
  }

  async enqueueLiveAdmissionWorkItem(
    input: Parameters<
      LiveTurnCoordinationRepository['enqueueLiveAdmissionWorkItem']
    >[0],
  ): Promise<LiveAdmissionWorkItemEnqueueResult> {
    return enqueueLiveAdmissionWorkItem(
      this.db,
      input,
      this.maxLiveAdmissionBacklog,
    );
  }

  async claimLiveAdmissionWorkItems(
    input: LiveAdmissionClaimInput,
  ): Promise<LiveAdmissionWorkItem[]> {
    return claimLiveAdmissionWorkItems(this.db, input);
  }

  async nextLiveAdmissionDueAt(input: {
    appId: string;
  }): Promise<string | null> {
    return nextLiveAdmissionDueAt(this.db, input);
  }

  async renewLiveAdmissionWorkItemClaim(
    input: Parameters<typeof renewLiveAdmissionWorkItemClaim>[1],
  ): Promise<boolean> {
    return renewLiveAdmissionWorkItemClaim(this.db, input);
  }

  async deferLiveAdmissionWorkItem(input: {
    id: string;
    claimToken: string;
    workerInstanceId: string;
    reason: 'queued_capacity' | 'listener_degraded' | 'retry';
    deferUntil: string;
    countFailure?: boolean;
    now?: string;
  }): Promise<boolean> {
    return deferLiveAdmissionWorkItem(this.db, input);
  }

  async settleLiveAdmissionWorkItem(input: {
    id: string;
    claimToken: string;
    workerInstanceId: string;
    state: Extract<
      LiveAdmissionWorkItem['state'],
      'completed' | 'failed' | 'canceled'
    >;
    now?: string;
  }): Promise<boolean> {
    return settleLiveAdmissionWorkItem(this.db, input);
  }

  async deleteExpiredTerminalLiveAdmissionWorkItems(
    cutoffIso: string,
  ): Promise<{ deleted: number; more: boolean }> {
    return deleteExpiredTerminalLiveAdmissionWorkItems(this.db, cutoffIso);
  }

  async claimLiveTurn(input: {
    id: string;
    scope: LiveTurnScope;
    workerInstanceId: string;
    runId?: string | null;
    pendingMessage?: Record<string, unknown> | null;
    stopAliasJids?: string[];
    requiredContinuationUserId?: string | null;
    now?: string;
  }): Promise<LiveTurn | null> {
    const now = input.now ?? currentIso();
    const scopeKey = makeLiveTurnScopeKey(input.scope);
    const row: LiveTurnRow = {
      id: input.id,
      scopeKey,
      appId: input.scope.appId,
      agentSessionId: input.scope.agentSessionId ?? null,
      conversationId: input.scope.conversationId,
      threadId: input.scope.threadId ?? null,
      runId: input.runId ?? null,
      state: 'claimed',
      pendingMessageJson: input.pendingMessage ?? null,
      stopAliasJidsJson: input.stopAliasJids ?? [],
      requiredContinuationUserId: input.requiredContinuationUserId ?? null,
      retryCount: 0,
      nextCommandSeq: 1,
      workerInstanceId: input.workerInstanceId,
      leaseToken: null,
      fencingVersion: null,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
    };
    try {
      await this.db.insert(pgSchema.liveTurnsPostgres).values(row);
      return toLiveTurn(row);
    } catch (err) {
      // The partial unique index on (scope_key) where state is non-terminal
      // back-stops concurrent claims: the loser sees a unique violation.
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  async getActiveLiveTurn(input: {
    scope: LiveTurnScope;
  }): Promise<LiveTurn | null> {
    const scopeKey = makeLiveTurnScopeKey(input.scope);
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .select()
      .from(turns)
      .where(
        and(
          eq(turns.scopeKey, scopeKey),
          notInArray(turns.state, TERMINAL_STATES),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? toLiveTurn(row) : null;
  }

  async getLiveTurnById(id: string): Promise<LiveTurn | null> {
    const rows = await this.db
      .select()
      .from(pgSchema.liveTurnsPostgres)
      .where(eq(pgSchema.liveTurnsPostgres.id, id))
      .limit(1);
    const row = rows[0];
    return row ? toLiveTurn(row) : null;
  }

  async findActiveLiveTurnByStopAlias(input: {
    aliasJid: string;
  }): Promise<LiveTurn | null> {
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .select()
      .from(turns)
      .where(
        and(
          notInArray(turns.state, TERMINAL_STATES),
          sql`${turns.stopAliasJidsJson} @> ${JSON.stringify([
            input.aliasJid,
          ])}::jsonb`,
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? toLiveTurn(row) : null;
  }

  async findActiveLiveTurnByRunId(input: {
    runId: string;
  }): Promise<LiveTurn | null> {
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .select()
      .from(turns)
      .where(
        and(
          eq(turns.runId, input.runId),
          notInArray(turns.state, TERMINAL_STATES),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? toLiveTurn(row) : null;
  }

  async transitionLiveTurnState(input: {
    id: string;
    toState: LiveTurnState;
    fromStates: LiveTurnState[];
    agentRunCompletion?: LiveTurnAgentRunCompletion | null;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const turns = pgSchema.liveTurnsPostgres;
    if (!input.agentRunCompletion) {
      const rows = await this.db
        .update(turns)
        .set({
          state: input.toState,
          updatedAt: now,
          ...(isTerminalLiveTurnState(input.toState) ? { endedAt: now } : {}),
        })
        .where(
          and(eq(turns.id, input.id), inArray(turns.state, input.fromStates)),
        )
        .returning({ id: turns.id });
      return rows.length > 0;
    }
    const completion = input.agentRunCompletion;
    return this.db.transaction(async (tx) => {
      const turnRows = await tx
        .select({ id: turns.id, runId: turns.runId, state: turns.state })
        .from(turns)
        .where(eq(turns.id, input.id))
        .for('update');
      const turn = turnRows[0];
      if (!turn || !input.fromStates.includes(turn.state as LiveTurnState)) {
        return false;
      }
      const rows = await tx
        .update(turns)
        .set({
          state: input.toState,
          updatedAt: now,
          ...(isTerminalLiveTurnState(input.toState) ? { endedAt: now } : {}),
        })
        .where(eq(turns.id, input.id))
        .returning({ id: turns.id });
      if (rows.length === 0) return false;
      if (turn.runId) {
        const runUpdates: Partial<
          typeof pgSchema.agentRunsPostgres.$inferInsert
        > = {
          status: completion.status,
          endedAt: now,
        };
        if (completion.resultSummary !== undefined) {
          runUpdates.resultSummary = completion.resultSummary;
        }
        if (completion.errorSummary !== undefined) {
          runUpdates.errorSummary = completion.errorSummary;
        }
        await tx
          .update(pgSchema.agentRunsPostgres)
          .set(runUpdates)
          .where(eq(pgSchema.agentRunsPostgres.id, turn.runId));
      }
      return true;
    });
  }

  async attachLiveTurnLease(input: {
    id: string;
    runId: string;
    lease: LiveTurnLeaseFence;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .update(turns)
      .set({
        runId: input.runId,
        workerInstanceId: input.lease.workerInstanceId,
        leaseToken: input.lease.leaseToken,
        fencingVersion: input.lease.fencingVersion,
        updatedAt: now,
      })
      .where(
        and(
          eq(turns.id, input.id),
          eq(turns.state, 'claimed'),
          isNull(turns.leaseToken),
        ),
      )
      .returning({ id: turns.id });
    return rows.length > 0;
  }

  async updateLiveTurnRouting(input: {
    id: string;
    fence: LiveTurnLeaseFence;
    stopAliasJids?: string[];
    requiredContinuationUserId?: string | null;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const turns = pgSchema.liveTurnsPostgres;
    const updateValues: {
      stopAliasJidsJson?: string[];
      requiredContinuationUserId?: string | null;
      updatedAt: string;
    } = {
      updatedAt: now,
    };
    if (input.stopAliasJids !== undefined) {
      updateValues.stopAliasJidsJson = input.stopAliasJids;
    }
    if (input.requiredContinuationUserId !== undefined) {
      updateValues.requiredContinuationUserId =
        input.requiredContinuationUserId?.trim() || null;
    }
    const rows = await this.db
      .update(turns)
      .set(updateValues)
      .where(
        and(
          eq(turns.id, input.id),
          notInArray(turns.state, TERMINAL_STATES),
          activeRunLeaseFence({
            runId: sql`${turns.runId}`,
            fence: input.fence,
            now,
          }),
        ),
      )
      .returning({ id: turns.id });
    return rows.length > 0;
  }

  async transitionLiveTurnStateFenced(input: {
    id: string;
    toState: LiveTurnState;
    fromStates: LiveTurnState[];
    fence: LiveTurnLeaseFence;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .update(turns)
      .set({
        state: input.toState,
        updatedAt: now,
        ...(isTerminalLiveTurnState(input.toState) ? { endedAt: now } : {}),
      })
      .where(
        and(
          eq(turns.id, input.id),
          inArray(turns.state, input.fromStates),
          activeRunLeaseFence({
            runId: sql`${turns.runId}`,
            fence: input.fence,
            now,
          }),
        ),
      )
      .returning({ id: turns.id });
    return rows.length > 0;
  }

  async finalizeLiveTurnWithLease(input: {
    id: string;
    turnState: Extract<LiveTurnState, 'completed' | 'failed' | 'timed_out'>;
    leaseOutcome: 'completed' | 'failed' | 'released';
    fence: LiveTurnLeaseFence;
    agentRunCompletion?: LiveTurnAgentRunCompletion | null;
    requireNoPendingCommands?: boolean;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    return this.db.transaction(async (tx) => {
      const turns = pgSchema.liveTurnsPostgres;
      const turnRows = await tx
        .select({ id: turns.id, runId: turns.runId, state: turns.state })
        .from(turns)
        .where(eq(turns.id, input.id))
        .for('update');
      const turn = turnRows[0];
      if (!turn?.runId) return false;
      if (isTerminalLiveTurnState(turn.state as LiveTurnState)) return false;
      if (input.requireNoPendingCommands) {
        const commands = pgSchema.liveTurnCommandsPostgres;
        const pendingCommands = await tx
          .select({ id: commands.id })
          .from(commands)
          .where(
            and(
              eq(commands.liveTurnId, input.id),
              eq(commands.status, 'pending'),
            ),
          )
          .limit(1);
        if (pendingCommands.length > 0) {
          await settleRunLeaseTx(tx, {
            runId: turn.runId,
            leaseToken: input.fence.leaseToken,
            workerInstanceId: input.fence.workerInstanceId,
            fencingVersion: input.fence.fencingVersion,
            outcome: 'released',
          });
          return false;
        }
      }
      const settled = await settleRunLeaseTx(tx, {
        runId: turn.runId,
        leaseToken: input.fence.leaseToken,
        workerInstanceId: input.fence.workerInstanceId,
        fencingVersion: input.fence.fencingVersion,
        outcome: input.leaseOutcome,
      });
      if (!settled) return false;
      if (input.agentRunCompletion) {
        const runUpdates: Partial<
          typeof pgSchema.agentRunsPostgres.$inferInsert
        > = {
          status: input.agentRunCompletion.status,
          endedAt: now,
        };
        if (input.agentRunCompletion.resultSummary !== undefined) {
          runUpdates.resultSummary = input.agentRunCompletion.resultSummary;
        }
        if (input.agentRunCompletion.errorSummary !== undefined) {
          runUpdates.errorSummary = input.agentRunCompletion.errorSummary;
        }
        await tx
          .update(pgSchema.agentRunsPostgres)
          .set(runUpdates)
          .where(eq(pgSchema.agentRunsPostgres.id, turn.runId));
      }
      await tx
        .update(turns)
        .set({ state: input.turnState, updatedAt: now, endedAt: now })
        .where(eq(turns.id, input.id));
      return true;
    });
  }

  async takeOverLiveTurn(input: {
    id: string;
    lease: LiveTurnLeaseFence;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .update(turns)
      .set({
        state: 'recovered',
        workerInstanceId: input.lease.workerInstanceId,
        leaseToken: input.lease.leaseToken,
        fencingVersion: input.lease.fencingVersion,
        retryCount: sql`${turns.retryCount} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(turns.id, input.id),
          notInArray(turns.state, TERMINAL_STATES),
          // The takeover lease must outrank whatever the turn last saw; the
          // run lease claim already serialized recovery, this guards replays.
          or(
            isNull(turns.fencingVersion),
            sql`${turns.fencingVersion} < ${input.lease.fencingVersion}`,
          ),
        ),
      )
      .returning({ id: turns.id });
    return rows.length > 0;
  }

  async listRecoverableLiveTurns(input: {
    unleasedStaleBefore: string;
    limit: number;
    now?: string;
  }): Promise<LiveTurn[]> {
    const now = input.now ?? currentIso();
    const limit = Math.max(1, Math.floor(input.limit));
    const candidateLimit = limit * 4;
    const turns = pgSchema.liveTurnsPostgres;
    const leases = pgSchema.runLeasesPostgres;
    const lostOwnerCandidates = await this.db
      .select({ id: turns.id, updatedAt: turns.updatedAt })
      .from(turns)
      .where(
        and(
          notInArray(turns.state, TERMINAL_STATES),
          // Owner lost: the turn has a run but no live lease for it.
          sql`${turns.runId} IS NOT NULL`,
          sql`${turns.leaseToken} IS NOT NULL`,
          sql`${turns.fencingVersion} IS NOT NULL`,
          sql`NOT EXISTS (
                SELECT 1 FROM ${leases}
                WHERE ${leases.runId} = ${turns.runId}
                  AND ${leases.status} = 'active'
                  AND ${leases.expiresAt} > ${now}
              )`,
        ),
      )
      .orderBy(asc(turns.updatedAt))
      .limit(candidateLimit);
    const unleasedCandidates = await this.db
      .select({ id: turns.id, updatedAt: turns.updatedAt })
      .from(turns)
      .where(
        and(
          notInArray(turns.state, TERMINAL_STATES),
          // Never leased: the claim crashed before lease attach.
          isNull(turns.leaseToken),
          lte(turns.updatedAt, input.unleasedStaleBefore),
        ),
      )
      .orderBy(asc(turns.updatedAt))
      .limit(candidateLimit);
    const candidateIds = [...lostOwnerCandidates, ...unleasedCandidates]
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
      .slice(0, limit)
      .map((candidate) => candidate.id);
    if (candidateIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(turns)
      .where(inArray(turns.id, candidateIds));
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    return candidateIds
      .map((id) => rowsById.get(id))
      .filter((row): row is LiveTurnRow => row !== undefined)
      .map(toLiveTurn);
  }

  async getOldestWaitingLiveAdmission(input: {
    conversationJids: string[];
    now?: string;
  }): Promise<{
    conversationJid: string;
    threadId: string | null;
    waitingSince: string;
    ageSeconds: number;
  } | null> {
    return queryOldestWaitingLiveAdmission(this.db, input);
  }

  async appendLiveTurnCommand(input: LiveTurnCommandAppendInput) {
    return appendLiveTurnCommandRow(this.db, this.commandNotifier, input);
  }

  async listPendingLiveTurnCommands(input: {
    liveTurnId: string;
    limit: number;
  }): Promise<LiveTurnCommand[]> {
    const commands = pgSchema.liveTurnCommandsPostgres;
    const rows = await this.db
      .select()
      .from(commands)
      .where(
        and(
          eq(commands.liveTurnId, input.liveTurnId),
          eq(commands.status, 'pending'),
        ),
      )
      .orderBy(asc(commands.seq))
      .limit(Math.max(1, Math.floor(input.limit)));
    return rows.map(toLiveTurnCommand);
  }

  async isLiveTurnCommandFenceActive(input: {
    id: string;
    fence: LiveTurnLeaseFence;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const commands = pgSchema.liveTurnCommandsPostgres;
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .select({ id: commands.id })
      .from(commands)
      .where(
        and(
          eq(commands.id, input.id),
          eq(commands.status, 'pending'),
          activeRunLeaseFence({
            runId: sql`(SELECT ${turns.runId} FROM ${turns} WHERE ${turns.id} = ${commands.liveTurnId})`,
            fence: input.fence,
            now,
          }),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async markLiveTurnCommandApplied(input: {
    id: string;
    appliedByWorkerId: string;
    fence?: LiveTurnLeaseFence;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const commands = pgSchema.liveTurnCommandsPostgres;
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .update(commands)
      .set({
        status: 'applied',
        appliedByWorkerId: input.appliedByWorkerId,
        appliedAt: now,
      })
      .where(
        and(
          eq(commands.id, input.id),
          eq(commands.status, 'pending'),
          input.fence
            ? activeRunLeaseFence({
                runId: sql`(SELECT ${turns.runId} FROM ${turns} WHERE ${turns.id} = ${commands.liveTurnId})`,
                fence: input.fence,
                now,
              })
            : undefined,
        ),
      )
      .returning({ id: commands.id });
    return rows.length > 0;
  }

  async markLiveTurnCommandRejected(input: {
    id: string;
    reason: string;
    fence?: LiveTurnLeaseFence;
    now?: string;
  }): Promise<boolean> {
    const now = input.now ?? currentIso();
    const commands = pgSchema.liveTurnCommandsPostgres;
    const turns = pgSchema.liveTurnsPostgres;
    const rows = await this.db
      .update(commands)
      .set({
        status: 'rejected',
        rejectedReason: input.reason,
        appliedAt: now,
      })
      .where(
        and(
          eq(commands.id, input.id),
          eq(commands.status, 'pending'),
          input.fence
            ? activeRunLeaseFence({
                runId: sql`(SELECT ${turns.runId} FROM ${turns} WHERE ${turns.id} = ${commands.liveTurnId})`,
                fence: input.fence,
                now,
              })
            : undefined,
        ),
      )
      .returning({ id: commands.id });
    return rows.length > 0;
  }
}

// A destination is already authorised by the raw control lane. Resolve only
// its account/agent/session and exact thread, never a process-wide stop alias.
export async function findInboundStopTarget(
  tx: CanonicalExecutor,
  scope: InboundStopScope,
): Promise<{ id: string } | null> {
  const turns = pgSchema.liveTurnsPostgres;
  const sessions = pgSchema.agentSessionsPostgres;
  const conversations = pgSchema.conversationsPostgres;
  const [turn] = await tx
    .select({ id: turns.id })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.agentSessionId))
    .innerJoin(conversations, eq(conversations.id, sessions.conversationId))
    .where(
      and(
        eq(turns.appId, scope.appId),
        eq(sessions.appId, scope.appId),
        eq(conversations.appId, scope.appId),
        eq(turns.conversationId, scope.conversationId),
        sql`${turns.threadId} IS NOT DISTINCT FROM ${scope.threadId}`,
        sql`${sessions.agentId} IS NOT DISTINCT FROM ${scope.agentId}`,
        sql`${conversations.providerAccountId} IS NOT DISTINCT FROM ${scope.providerAccountId}`,
        notInArray(turns.state, TERMINAL_STATES),
      ),
    )
    .limit(1)
    .for('update', { of: turns });
  return turn ?? null;
}

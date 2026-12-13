import { sql } from 'drizzle-orm';
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { agentRunsPostgres } from './runs.js';

export const liveTurnsPostgres = pgTable(
  'live_turns',
  {
    id: text('id').primaryKey(),
    // Deterministic key over (appId, agentSessionId, conversationId,
    // threadId); see makeLiveTurnScopeKey.
    scopeKey: text('scope_key').notNull(),
    appId: text('app_id').notNull(),
    agentSessionId: text('agent_session_id'),
    conversationId: text('conversation_id').notNull(),
    threadId: text('thread_id'),
    runId: text('run_id').references(() => agentRunsPostgres.id, {
      onDelete: 'set null',
    }),
    // state is application-constrained to:
    // claimed | running | awaiting_interaction | setup_required | recovered |
    // completed | failed | timed_out.
    state: text('state').notNull().default('claimed'),
    pendingMessageJson: jsonb('pending_message_json'),
    stopAliasJidsJson: jsonb('stop_alias_jids_json')
      .notNull()
      .default(sql`'[]'::jsonb`),
    requiredContinuationUserId: text('required_continuation_user_id'),
    retryCount: integer('retry_count').notNull().default(0),
    // Per-turn command sequence allocator; bumped row-locked inside the
    // command append transaction.
    nextCommandSeq: integer('next_command_seq').notNull().default(1),
    // Owner projection only; run_leases stays the fencing authority.
    workerInstanceId: text('worker_instance_id'),
    leaseToken: text('lease_token'),
    fencingVersion: integer('fencing_version'),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    updatedAt: timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    endedAt: timestamp('ended_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (table) => ({
    // One non-terminal live turn per scope; concurrent claimers lose via
    // unique violation on this partial index.
    activeScopeUnique: uniqueIndex('uq_live_turns_active_scope')
      .on(table.scopeKey)
      .where(sql`${table.state} NOT IN ('completed', 'failed', 'timed_out')`),
    scopeCreatedIdx: index('idx_live_turns_scope').on(
      table.scopeKey,
      table.createdAt,
    ),
    runIdx: index('idx_live_turns_run').on(table.runId),
    stateIdx: index('idx_live_turns_state').on(table.state, table.updatedAt),
    recoverableLeasedIdx: index('idx_live_turns_recoverable_leased')
      .on(table.updatedAt, table.id, table.runId)
      .where(
        sql`${table.state} NOT IN ('completed', 'failed', 'timed_out')
          AND ${table.runId} IS NOT NULL
          AND ${table.leaseToken} IS NOT NULL
          AND ${table.fencingVersion} IS NOT NULL`,
      ),
    recoverableUnleasedIdx: index('idx_live_turns_recoverable_unleased')
      .on(table.updatedAt, table.id)
      .where(
        sql`${table.state} NOT IN ('completed', 'failed', 'timed_out')
          AND ${table.leaseToken} IS NULL`,
      ),
  }),
);

export const liveTurnCommandsPostgres = pgTable(
  'live_turn_commands',
  {
    id: text('id').primaryKey(),
    liveTurnId: text('live_turn_id')
      .notNull()
      .references(() => liveTurnsPostgres.id, { onDelete: 'cascade' }),
    scopeKey: text('scope_key').notNull(),
    // command_type is application-constrained to: continuation | stop |
    // close_stdin | new_session | compact | interaction_resolved.
    commandType: text('command_type').notNull(),
    seq: integer('seq').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadJson: jsonb('payload_json')
      .notNull()
      .default(sql`'{}'::jsonb`),
    // status is application-constrained to: pending | applied | rejected.
    status: text('status').notNull().default('pending'),
    // Fence snapshot of the turn at append time, for observability.
    fencingVersion: integer('fencing_version'),
    createdByWorkerId: text('created_by_worker_id'),
    appliedByWorkerId: text('applied_by_worker_id'),
    rejectedReason: text('rejected_reason'),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    appliedAt: timestamp('applied_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (table) => ({
    idempotencyUnique: uniqueIndex('uq_live_turn_commands_idempotency').on(
      table.liveTurnId,
      table.idempotencyKey,
    ),
    turnSeqUnique: uniqueIndex('uq_live_turn_commands_turn_seq').on(
      table.liveTurnId,
      table.seq,
    ),
    pendingIdx: index('idx_live_turn_commands_pending')
      .on(table.liveTurnId, table.seq)
      .where(sql`${table.status} = 'pending'`),
  }),
);

export const liveAdmissionWorkItemsPostgres = pgTable(
  'live_admission_work_items',
  {
    id: text('id').primaryKey(),
    appId: text('app_id').notNull(),
    agentId: text('agent_id'),
    agentSessionId: text('agent_session_id'),
    conversationId: text('conversation_id').notNull(),
    threadId: text('thread_id'),
    providerAccountId: text('provider_account_id'),
    queueJid: text('queue_jid').notNull(),
    messageId: text('message_id').notNull(),
    messageCursor: text('message_cursor').notNull(),
    receiveOrder: bigint('receive_order', { mode: 'number' }).default(
      sql`nextval('live_admission_receive_order_seq'::regclass)`,
    ),
    // Provenance only; receiveOrder remains the consumption cursor. No FK:
    // completed inbox identities expire independently of admission history.
    inboundEventId: text('inbound_event_id'),
    inboundSeq: bigint('inbound_seq', { mode: 'number' }),
    inboundProviderId: text('inbound_provider_id'),
    inboundConnectionId: text('inbound_connection_id'),
    inboundRawChannelId: text('inbound_raw_channel_id'),
    inboundRawThreadId: text('inbound_raw_thread_id'),
    consumedAt: timestamp('consumed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    consumedBy: text('consumed_by'),
    committedAt: timestamp('committed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    attemptCount: integer('attempt_count').notNull().default(0),
    senderUserId: text('sender_user_id'),
    senderDisplayName: text('sender_display_name'),
    idempotencyKey: text('idempotency_key').notNull(),
    // state is application-constrained to:
    // queued | claimed | deferred | completed | failed | canceled.
    state: text('state').notNull().default('queued'),
    sourceKind: text('source_kind').notNull().default('message'),
    triggerDecisionJson: jsonb('trigger_decision_json')
      .notNull()
      .default(sql`'{}'::jsonb`),
    claimWorkerInstanceId: text('claim_worker_instance_id'),
    claimToken: text('claim_token'),
    claimExpiresAt: timestamp('claim_expires_at', {
      withTimezone: true,
      mode: 'string',
    }),
    fencingVersion: integer('fencing_version').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    failureCount: integer('failure_count').notNull().default(0),
    deferUntil: timestamp('defer_until', {
      withTimezone: true,
      mode: 'string',
    }),
    deferredReason: text('deferred_reason'),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    })
      .notNull()
      .default(sql`clock_timestamp()`),
    updatedAt: timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    claimedAt: timestamp('claimed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    endedAt: timestamp('ended_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (table) => ({
    idempotencyUnique: uniqueIndex(
      'uq_live_admission_work_items_idempotency',
    ).on(table.idempotencyKey),
    unconsumedByScopeIdx: index('idx_live_admission_work_items_unconsumed')
      .on(
        table.appId,
        table.conversationId,
        table.threadId,
        table.agentId,
        table.providerAccountId,
        table.receiveOrder,
      )
      .where(sql`${table.consumedAt} IS NULL`),
    activeByAppIdx: index('idx_live_admission_work_items_active_by_app')
      .on(table.appId)
      .where(sql`${table.state} IN ('queued', 'claimed', 'deferred')`),
    queuedFifoIdx: index('idx_live_admission_work_items_queued_fifo')
      .on(table.appId, table.createdAt, table.id)
      .where(sql`${table.state} = 'queued'`),
    deferredDueIdx: index('idx_live_admission_work_items_deferred_due')
      .on(table.appId, table.deferUntil, table.createdAt, table.id)
      .where(
        sql`${table.state} = 'deferred' AND ${table.deferUntil} IS NOT NULL`,
      ),
    deferredNullFifoIdx: index(
      'idx_live_admission_work_items_deferred_null_fifo',
    )
      .on(table.appId, table.createdAt, table.id)
      .where(sql`${table.state} = 'deferred' AND ${table.deferUntil} IS NULL`),
    claimedExpiredIdx: index('idx_live_admission_work_items_claimed_expired')
      .on(table.appId, table.claimExpiresAt, table.createdAt, table.id)
      .where(
        sql`${table.state} = 'claimed' AND ${table.claimExpiresAt} IS NOT NULL`,
      ),
  }),
);

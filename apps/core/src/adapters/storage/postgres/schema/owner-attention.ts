import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { appsPostgres } from './apps.js';

// What AI employees got stuck on, for the owner's Waiting on you page.
// agent_id has no foreign key on purpose: an item outlives a deleted employee.
export const ownerAttentionItemsPostgres = pgTable(
  'owner_attention_items',
  {
    id: text('id').primaryKey(),
    appId: text('app_id')
      .notNull()
      .references(() => appsPostgres.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    agentId: text('agent_id'),
    conversationId: text('conversation_id'),
    summary: text('summary').notNull(),
    detailJson: jsonb('detail_json').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('open'),
    dedupeKey: text('dedupe_key').notNull(),
    count: integer('count').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', {
      withTimezone: true,
      mode: 'string',
    })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp('resolved_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (table) => ({
    dedupeUnique: uniqueIndex('owner_attention_items_app_dedupe_unique').on(
      table.appId,
      table.dedupeKey,
    ),
    openListIdx: index('idx_owner_attention_items_app_status_seen').on(
      table.appId,
      table.status,
      table.lastSeenAt,
    ),
    kindCheck: check(
      'owner_attention_items_kind_allowed',
      sql`${table.kind} IN ('access_refused', 'approval_not_delivered', 'credential_missing', 'internal_error')`,
    ),
    statusCheck: check(
      'owner_attention_items_status_allowed',
      sql`${table.status} IN ('open', 'resolved', 'dismissed')`,
    ),
    summaryCheck: check(
      'owner_attention_items_summary_length',
      sql`char_length(${table.summary}) BETWEEN 1 AND 1000`,
    ),
    detailCheck: check(
      'owner_attention_items_detail_json_object',
      sql`jsonb_typeof(${table.detailJson}) = 'object'`,
    ),
    countCheck: check(
      'owner_attention_items_count_positive',
      sql`${table.count} >= 1`,
    ),
  }),
);

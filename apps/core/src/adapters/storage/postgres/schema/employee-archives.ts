import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { appsPostgres } from './apps.js';

export type EmployeeArchiveKind = 'conversations' | 'memory';
export type EmployeeArchiveAttachment = {
  name: string | null;
  type: string | null;
  storageRef: string | null;
  workspaceFolder: string;
};

// Snapshot fields preserve source values without imposing new length limits.
// The approved archive identity is archive:<uuid>, as memory ownership uses text.
export const employeeArchivesPostgres = pgTable(
  'employee_archives',
  {
    id: text('id').primaryKey(),
    appId: text('app_id')
      .notNull()
      .references(() => appsPostgres.id, { onDelete: 'cascade' }),
    formerAgentId: text('former_agent_id').notNull(),
    name: text('name').notNull(),
    deletedAt: timestamp('deleted_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    deletedBy: text('deleted_by').notNull(),
    kindsKept: jsonb('kinds_kept').$type<EmployeeArchiveKind[]>().notNull(),
  },
  (table) => ({
    listIdx: index('idx_employee_archives_app_deleted').on(
      table.appId,
      table.deletedAt.desc(),
      table.id,
    ),
    kindsCheck: check(
      'employee_archives_kinds_kept_allowed',
      sql`jsonb_typeof(${table.kindsKept}) = 'array' AND ${table.kindsKept} <@ '["conversations", "memory"]'::jsonb AND jsonb_array_length(${table.kindsKept}) > 0`,
    ),
  }),
);

export const employeeArchiveMessagesPostgres = pgTable(
  'employee_archive_messages',
  {
    id: text('id').primaryKey(),
    archiveId: text('archive_id')
      .notNull()
      .references(() => employeeArchivesPostgres.id, { onDelete: 'cascade' }),
    appId: text('app_id')
      .notNull()
      .references(() => appsPostgres.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').notNull(),
    conversationLabel: text('conversation_label'),
    threadId: text('thread_id'),
    direction: text('direction').notNull(),
    senderDisplayName: text('sender_display_name'),
    sentAt: timestamp('sent_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    text: text('text').notNull(),
    attachments: jsonb('attachments')
      .$type<EmployeeArchiveAttachment[]>()
      .notNull(),
    originalMessageId: text('original_message_id').notNull(),
  },
  (table) => ({
    conversationIdx: index('idx_employee_archive_messages_conversation').on(
      table.archiveId,
      table.conversationId,
      table.sentAt,
    ),
    appIdx: index('idx_employee_archive_messages_app').on(table.appId),
    attachmentsCheck: check(
      'employee_archive_messages_attachments_array',
      sql`jsonb_typeof(${table.attachments}) = 'array'`,
    ),
  }),
);

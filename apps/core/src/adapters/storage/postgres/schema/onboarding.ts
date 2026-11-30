import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import type {
  OnboardingOperationResult,
  OnboardingVerificationStatus,
  OnboardingProjectionStatus,
} from '../../../../domain/onboarding/types.js';
import { appsPostgres, usersPostgres } from './apps.js';
import { agentsPostgres } from './agents.js';
import {
  conversationsPostgres,
  conversationThreadsPostgres,
} from './conversations.js';
import { messagesPostgres } from './messages.js';
import {
  conversationInstallsPostgres,
  providerAccountsPostgres,
} from './providers.js';
import { agentRunsPostgres } from './runs.js';

export const onboardingSetupsPostgres = pgTable(
  'onboarding_setups',
  {
    id: text('id').primaryKey(),
    appId: text('app_id')
      .notNull()
      .references(() => appsPostgres.id, { onDelete: 'cascade' }),
    agentId: text('agent_id')
      .notNull()
      .references(() => agentsPostgres.id, { onDelete: 'cascade' }),
    version: integer('version').notNull().default(1),
    modelChoiceFingerprint: text('model_choice_fingerprint'),
    modelValidationFingerprint: text('model_validation_fingerprint'),
    modelValidationVersion: integer('model_validation_version'),
    workspaceChoiceFingerprint: text('workspace_choice_fingerprint'),
    workspaceVersion: integer('workspace_version'),
    providerAccountId: text('provider_account_id').references(
      () => providerAccountsPostgres.id,
      { onDelete: 'set null' },
    ),
    assignmentChoiceFingerprint: text('assignment_choice_fingerprint'),
    assignmentVersion: integer('assignment_version'),
    conversationId: text('conversation_id').references(
      () => conversationsPostgres.id,
      { onDelete: 'set null' },
    ),
    installationId: text('installation_id').references(
      () => conversationInstallsPostgres.id,
      { onDelete: 'set null' },
    ),
    installationCreatedByOnboarding: boolean(
      'installation_created_by_onboarding',
    )
      .notNull()
      .default(false),
    approverPersonId: text('approver_person_id').references(
      () => usersPostgres.id,
      { onDelete: 'set null' },
    ),
    completedAt: timestamp('completed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    appUnique: uniqueIndex('idx_onboarding_setups_app_unique').on(table.appId),
    agentIdx: index('idx_onboarding_setups_agent').on(table.agentId),
    accountIdx: index('idx_onboarding_setups_account').on(
      table.providerAccountId,
    ),
    conversationIdx: index('idx_onboarding_setups_conversation').on(
      table.conversationId,
    ),
    installationIdx: index('idx_onboarding_setups_installation').on(
      table.installationId,
    ),
    approverIdx: index('idx_onboarding_setups_approver').on(
      table.approverPersonId,
    ),
    versionCheck: check(
      'onboarding_setups_version_check',
      sql`${table.version} > 0`,
    ),
    validationCheck: check(
      'onboarding_setups_validation_check',
      sql`(${table.modelValidationVersion} IS NULL AND ${table.modelValidationFingerprint} IS NULL) OR (${table.modelValidationVersion} IS NOT NULL AND ${table.modelValidationFingerprint} IS NOT NULL AND ${table.modelValidationVersion} BETWEEN 1 AND ${table.version})`,
    ),
    workspaceCheck: check(
      'onboarding_setups_workspace_check',
      sql`(${table.workspaceVersion} IS NULL AND ${table.workspaceChoiceFingerprint} IS NULL) OR (${table.workspaceVersion} IS NOT NULL AND ${table.workspaceChoiceFingerprint} IS NOT NULL AND ${table.workspaceVersion} BETWEEN 1 AND ${table.version})`,
    ),
    assignmentCheck: check(
      'onboarding_setups_assignment_check',
      sql`(${table.assignmentVersion} IS NULL AND ${table.assignmentChoiceFingerprint} IS NULL) OR (${table.installationId} IS NOT NULL AND ${table.assignmentVersion} IS NOT NULL AND ${table.assignmentChoiceFingerprint} IS NOT NULL AND ${table.assignmentVersion} BETWEEN 1 AND ${table.version})`,
    ),
  }),
);

export const onboardingOperationsPostgres = pgTable(
  'onboarding_operations',
  {
    setupId: text('setup_id')
      .notNull()
      .references(() => onboardingSetupsPostgres.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    resultJson: jsonb('result_json')
      .$type<OnboardingOperationResult>()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    key: primaryKey({ columns: [table.setupId, table.idempotencyKey] }),
    resultCheck: check(
      'onboarding_operations_result_check',
      sql`jsonb_typeof(${table.resultJson}) = 'object'`,
    ),
  }),
);

export const onboardingVerificationsPostgres = pgTable(
  'onboarding_verifications',
  {
    id: text('id').primaryKey(),
    setupId: text('setup_id')
      .notNull()
      .references(() => onboardingSetupsPostgres.id, { onDelete: 'cascade' }),
    setupVersion: integer('setup_version').notNull(),
    challengeHash: text('challenge_hash').notNull(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agentsPostgres.id, { onDelete: 'cascade' }),
    providerAccountId: text('provider_account_id')
      .notNull()
      .references(() => providerAccountsPostgres.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversationsPostgres.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').references(
      () => conversationThreadsPostgres.id,
      { onDelete: 'cascade' },
    ),
    inboundMessageId: text('inbound_message_id').references(
      () => messagesPostgres.id,
      { onDelete: 'cascade' },
    ),
    outboundMessageId: text('outbound_message_id').references(
      () => messagesPostgres.id,
      { onDelete: 'cascade' },
    ),
    runId: text('run_id').references(() => agentRunsPostgres.id, {
      onDelete: 'cascade',
    }),
    status: text('status')
      .$type<OnboardingVerificationStatus>()
      .notNull()
      .default('pending'),
    projectionStatus: text('projection_status')
      .$type<OnboardingProjectionStatus>()
      .notNull()
      .default('pending'),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    satisfiedAt: timestamp('satisfied_at', {
      withTimezone: true,
      mode: 'string',
    }),
    projectedAt: timestamp('projected_at', {
      withTimezone: true,
      mode: 'string',
    }),
    completedAt: timestamp('completed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    challengeUnique: uniqueIndex(
      'idx_onboarding_verifications_challenge_unique',
    ).on(table.challengeHash),
    activeUnique: uniqueIndex('idx_onboarding_verifications_active_unique')
      .on(table.setupId)
      .where(
        sql`${table.status} IN ('pending', 'inbound_received', 'satisfied')`,
      ),
    latestIdx: index('idx_onboarding_verifications_latest').on(
      table.setupId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    agentIdx: index('idx_onboarding_verifications_agent').on(table.agentId),
    accountIdx: index('idx_onboarding_verifications_account').on(
      table.providerAccountId,
    ),
    conversationIdx: index('idx_onboarding_verifications_conversation').on(
      table.conversationId,
    ),
    threadIdx: index('idx_onboarding_verifications_thread').on(table.threadId),
    inboundIdx: index('idx_onboarding_verifications_inbound').on(
      table.inboundMessageId,
    ),
    outboundIdx: index('idx_onboarding_verifications_outbound').on(
      table.outboundMessageId,
    ),
    runIdx: index('idx_onboarding_verifications_run').on(table.runId),
    versionCheck: check(
      'onboarding_verifications_version_check',
      sql`${table.setupVersion} > 0`,
    ),
    expiryCheck: check(
      'onboarding_verifications_expiry_check',
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    statusCheck: check(
      'onboarding_verifications_status_check',
      sql`${table.status} IN ('pending', 'inbound_received', 'satisfied', 'completed', 'expired', 'invalidated')`,
    ),
    projectionCheck: check(
      'onboarding_verifications_projection_check',
      sql`${table.projectionStatus} IN ('pending', 'failed', 'applied')`,
    ),
  }),
);

export const onboardingReminderDismissalsPostgres = pgTable(
  'onboarding_reminder_dismissals',
  {
    setupId: text('setup_id')
      .notNull()
      .references(() => onboardingSetupsPostgres.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => usersPostgres.id, { onDelete: 'cascade' }),
    dismissedAt: timestamp('dismissed_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
  },
  (table) => ({
    key: primaryKey({ columns: [table.setupId, table.personId] }),
    personIdx: index('idx_onboarding_reminder_dismissals_person').on(
      table.personId,
    ),
  }),
);

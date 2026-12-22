import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';

import type { RuntimeMessageRepository } from '../../../../domain/repositories/ops-repo.js';
import {
  admitInboundMessage,
  InboundHandoffAborted,
  saveGuardedInboundHandoff,
  type MessageSaveWithExecutorResult,
} from './inbound-message-handoff.postgres.js';
import type { NewMessage } from '../../../../domain/repositories/domain-types.js';
import type { LiveAdmissionWorkItemEnqueueResult } from '../../../../domain/ports/live-turns.js';
import type { LiveAdmissionInputScope } from '../../../../domain/ports/live-turns.js';
import {
  fallbackProviderAccountId,
  normalizeProviderId,
} from '../../../../channels/provider-registry.js';
import * as pgSchema from '../schema/schema.js';
import {
  CANONICAL_APP_ID,
  type CanonicalDb,
  type CanonicalExecutor,
  conversationIdForJid,
  jsonb,
  PostgresCanonicalGraphRepository,
  providerIdForJid,
  threadIdFor,
} from './canonical-graph-repository.postgres.js';
import {
  attachmentsJsonForMessage,
  replaceCanonicalMessageAttachments,
} from './canonical-message-attachments.postgres.js';
import { deletionMarkerTimestampForMessage } from './message-attachment-deletion-markers.postgres.js';
import {
  cleanupRemovedProviderAttachments as cleanupProviderAttachments,
  type ProviderAttachmentCleanup,
  type RemovedProviderAttachment,
} from './provider-attachment-cleanup.postgres.js';
import {
  type CanonicalOpsMessageRow,
  externalRefForMessage,
  messageConversationFilter,
  messageIdFor,
  messageThreadFilter,
  publicThreadIdForRow,
} from './canonical-message-repository-identifiers.js';

export {
  type CanonicalOpsMessageRow,
  externalRefForMessage,
  messageIdFor,
} from './canonical-message-repository-identifiers.js';

export type { MessageSaveWithExecutorResult } from './inbound-message-handoff.postgres.js';

export type MessageLiveAdmissionInput = Parameters<
  NonNullable<RuntimeMessageRepository['storeMessageWithLiveAdmission']>
>[1];

interface MessageListInput {
  jids: string[];
  ids?: readonly string[];
  appId?: string;
  exactProviderAccountId?: boolean;
  providerAccountId?: string | null;
  after?: { timestamp: string; chatJid: string; id: string };
  before?: { timestamp: string; chatJid: string; id: string };
  beforeOrAt?: { timestamp: string; chatJid: string; id: string };
  threadId?: string | null;
  hasThreadFilter?: boolean;
  includeSelfThreadRoots?: boolean;
  limit?: number;
  order?: 'asc' | 'desc';
}

export class PostgresCanonicalMessageRepository {
  private readonly graph: PostgresCanonicalGraphRepository;
  constructor(
    private readonly db: CanonicalDb,
    private readonly maxLiveAdmissionBacklog = 100,
    private readonly cleanupProviderAttachment: ProviderAttachmentCleanup = missingProviderAttachmentCleanup,
  ) {
    this.graph = new PostgresCanonicalGraphRepository(db);
  }
  async saveMessage(
    msg: NewMessage,
    options: { liveAdmission?: MessageLiveAdmissionInput } = {},
  ): Promise<LiveAdmissionWorkItemEnqueueResult | undefined> {
    let result: MessageSaveWithExecutorResult;
    try {
      result = await this.db.transaction((tx) =>
        this.saveMessageWithExecutor(tx, msg, options),
      );
    } catch (error) {
      if (error instanceof InboundHandoffAborted) return undefined;
      throw error;
    }
    await this.cleanupRemovedProviderAttachments(
      result.removedProviderStorageRefs,
    );
    return result.liveAdmissionResult;
  }

  async cleanupRemovedProviderAttachments(
    storageRefs: readonly RemovedProviderAttachment[],
  ): Promise<void> {
    if (storageRefs.length === 0) return;
    await cleanupProviderAttachments(
      this.db,
      storageRefs,
      this.cleanupProviderAttachment,
    );
  }

  async saveMessageWithExecutor(
    tx: CanonicalExecutor,
    msg: NewMessage,
    options: { liveAdmission?: MessageLiveAdmissionInput } = {},
  ): Promise<MessageSaveWithExecutorResult> {
    return saveGuardedInboundHandoff(tx, msg, options, (guardedOptions) =>
      this.saveCanonicalMessageWithExecutor(tx, msg, guardedOptions),
    );
  }

  private async saveCanonicalMessageWithExecutor(
    tx: CanonicalExecutor,
    msg: NewMessage,
    options: {
      liveAdmission?: MessageLiveAdmissionInput & { stopped?: boolean };
    },
  ): Promise<MessageSaveWithExecutorResult> {
    const providerId =
      normalizeProviderId(msg.provider ?? providerIdForJid(msg.chat_jid)) ||
      'app';
    const requestedProviderAccountId =
      msg.providerAccountId?.trim() ||
      options.liveAdmission?.providerAccountId?.trim() ||
      null;
    const existingConversationId = requestedProviderAccountId
      ? undefined
      : await this.graph.findConversationIdForJid(msg.chat_jid, tx);
    const providerAccountId =
      requestedProviderAccountId ??
      (existingConversationId
        ? await this.graph.getConversationInstallationId(
            existingConversationId,
            tx,
          )
        : undefined) ??
      fallbackProviderAccountId(CANONICAL_APP_ID, providerId);
    const conversationId = await this.graph.ensureConversation(
      msg.chat_jid,
      {
        name: msg.name,
        isGroup: msg.isGroup,
        timestamp: msg.timestamp,
        channel: providerId,
        providerAccountId,
      },
      tx,
    );
    const canonicalThreadId = await this.graph.ensureThread(
      msg.chat_jid,
      msg.thread_id,
      tx,
      { conversationId, providerAccountId },
    );
    let canonicalMessageId = messageIdFor(
      msg.chat_jid,
      msg.id,
      providerAccountId,
    );
    const direction =
      msg.is_from_me || msg.is_bot_message ? 'outbound' : 'inbound';
    const externalMessageId =
      msg.external_message_id ??
      (direction === 'inbound' ? msg.id || null : null);
    if (externalMessageId && externalMessageId !== msg.id) {
      const duplicateRows = await tx
        .select({ id: pgSchema.messagesPostgres.id })
        .from(pgSchema.messagesPostgres)
        .where(
          and(
            eq(pgSchema.messagesPostgres.providerId, providerId),
            eq(pgSchema.messagesPostgres.providerAccountId, providerAccountId),
            eq(pgSchema.messagesPostgres.conversationId, conversationId),
            canonicalThreadId
              ? eq(pgSchema.messagesPostgres.threadId, canonicalThreadId)
              : isNull(pgSchema.messagesPostgres.threadId),
            eq(pgSchema.messagesPostgres.externalMessageId, externalMessageId),
          ),
        )
        .limit(1);
      canonicalMessageId = duplicateRows[0]?.id ?? canonicalMessageId;
    }
    if (direction === 'inbound') {
      await this.graph.ensureParticipant(
        {
          conversationId,
          providerId: providerId,
          providerAccountId,
          externalUserId: msg.sender,
          displayName: msg.sender_name,
          timestamp: msg.timestamp,
        },
        tx,
      );
    }
    const [messageUpsertResult] = await tx
      .insert(pgSchema.messagesPostgres)
      .values({
        id: canonicalMessageId,
        appId: CANONICAL_APP_ID,
        providerId,
        providerAccountId,
        conversationId,
        threadId: canonicalThreadId,
        runId: msg.runId ?? null,
        externalMessageId,
        externalRefJson: jsonb(externalRefForMessage(msg)),
        direction,
        senderUserId: msg.sender,
        senderDisplayName: msg.sender_name,
        trust: msg.is_bot_message ? 'system' : 'trusted',
        createdAt: msg.timestamp,
        receivedAt: msg.timestamp,
        deliveryStatus: msg.delivery_status ?? null,
        deliveredAt: msg.delivered_at ?? null,
        deliveryError: msg.delivery_error ?? null,
        workingNotes: msg.working_notes ?? null,
        workingSteps: msg.working_steps?.length
          ? jsonb(msg.working_steps)
          : null,
      })
      .onConflictDoUpdate({
        target: pgSchema.messagesPostgres.id,
        set: {
          runId: sql`COALESCE(${pgSchema.messagesPostgres.runId}, excluded.run_id)`,
          externalMessageId,
          externalRefJson: sql`jsonb_strip_nulls(jsonb_build_object('hostNotice', ${pgSchema.messagesPostgres.externalRefJson}->'hostNotice')) || excluded.external_ref_json`,
          direction,
          senderUserId: msg.sender,
          senderDisplayName: msg.sender_name,
          trust: msg.is_bot_message ? 'system' : 'trusted',
          deliveryStatus: msg.delivery_status ?? null,
          deliveredAt: msg.delivered_at ?? null,
          deliveryError: msg.delivery_error ?? null,
          // A later write without them (a second persist, a status update)
          // must not clear the saved notes and steps.
          workingNotes: sql`COALESCE(excluded.working_notes, ${pgSchema.messagesPostgres.workingNotes})`,
          workingSteps: sql`COALESCE(excluded.working_steps, ${pgSchema.messagesPostgres.workingSteps})`,
        },
      })
      .returning({
        inserted: sql<boolean>`(xmax = 0)`,
      });
    await tx
      .insert(pgSchema.messagePartsPostgres)
      .values({
        messageId: canonicalMessageId,
        ordinal: 0,
        kind: 'text',
        payloadJson: jsonb({ kind: 'text', text: msg.content }),
      })
      .onConflictDoUpdate({
        target: [
          pgSchema.messagePartsPostgres.messageId,
          pgSchema.messagePartsPostgres.ordinal,
        ],
        set: {
          kind: sql`excluded.kind`,
          payloadJson: sql`excluded.payload_json`,
        },
      });
    const removedProviderStorageRefs =
      msg.attachments === undefined
        ? []
        : await replaceCanonicalMessageAttachments(tx, {
            messageId: canonicalMessageId,
            incomingAttachments: msg.attachments,
            messageInserted: messageUpsertResult?.inserted === true,
            trust: msg.is_bot_message ? 'system' : 'trusted',
            deletionMarkerTimestamp:
              msg.attachments.length > 0
                ? await deletionMarkerTimestampForMessage(tx, {
                    appId: CANONICAL_APP_ID,
                    providerId,
                    providerAccountId,
                    conversationJid: msg.chat_jid,
                    ...(msg.thread_id ? { threadId: msg.thread_id } : {}),
                    externalMessageId,
                    canonicalMessageId,
                    incomingHasProviderRefs: msg.attachments.some(
                      (incoming) =>
                        typeof incoming.storageRef === 'string' &&
                        incoming.storageRef.startsWith('provider-attachments/'),
                    ),
                  })
                : undefined,
          });
    if (direction !== 'inbound' || !options.liveAdmission) {
      return { liveAdmissionResult: undefined, removedProviderStorageRefs };
    }
    const liveAdmissionResult = await admitInboundMessage(
      tx,
      msg,
      options.liveAdmission,
      {
        providerId,
        providerAccountId,
        conversationId,
        canonicalThreadId,
        canonicalMessageId,
        maxLiveAdmissionBacklog: this.maxLiveAdmissionBacklog,
      },
    );
    return { liveAdmissionResult, removedProviderStorageRefs };
  }

  async listInboundMessages(
    input: MessageListInput,
  ): Promise<CanonicalOpsMessageRow[]> {
    return this.listMessages(input, 'inbound');
  }

  async getMessagesByIds(
    scope: LiveAdmissionInputScope,
    ids: readonly string[],
  ): Promise<CanonicalOpsMessageRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.listMessages(
      {
        jids: [scope.conversationId],
        ids,
        appId: CANONICAL_APP_ID,
        providerAccountId: scope.providerAccountId,
        exactProviderAccountId: true,
        limit: ids.length,
      },
      'inbound',
      scope,
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  }

  async listContextMessages(
    input: MessageListInput,
  ): Promise<CanonicalOpsMessageRow[]> {
    return this.listMessages(input, 'all');
  }

  private async listMessages(
    input: MessageListInput,
    direction: 'inbound' | 'all',
    admissionScope?: LiveAdmissionInputScope,
  ): Promise<CanonicalOpsMessageRow[]> {
    const jids = input.jids;
    if (jids.length === 0) return [];
    const after = input.after?.timestamp.trim() ? input.after : undefined;
    const afterConversationId = after
      ? conversationIdForJid(after.chatJid, input.providerAccountId)
      : '';
    const afterMessageId = after
      ? messageIdFor(after.chatJid, after.id, input.providerAccountId)
      : '';
    const before = input.before?.timestamp.trim() ? input.before : undefined;
    const beforeConversationId = before
      ? conversationIdForJid(before.chatJid, input.providerAccountId)
      : '';
    const beforeMessageId = before
      ? messageIdFor(before.chatJid, before.id, input.providerAccountId)
      : '';
    const beforeOrAt = input.beforeOrAt?.timestamp.trim()
      ? input.beforeOrAt
      : undefined;
    const beforeOrAtConversationId = beforeOrAt
      ? conversationIdForJid(beforeOrAt.chatJid, input.providerAccountId)
      : '';
    const beforeOrAtMessageId = beforeOrAt
      ? messageIdFor(beforeOrAt.chatJid, beforeOrAt.id, input.providerAccountId)
      : '';
    const threadId = input.threadId?.trim() || null;
    const m = pgSchema.messagesPostgres;
    const items = pgSchema.liveAdmissionWorkItemsPostgres;
    const p = pgSchema.messagePartsPostgres;
    const firstPart = this.db
      .select({ payloadJson: p.payloadJson })
      .from(p)
      .where(eq(p.messageId, m.id))
      .orderBy(
        sql`CASE WHEN ${p.kind} = 'text' THEN 0 ELSE 1 END`,
        asc(p.ordinal),
      )
      .limit(1)
      .as('first_part');
    const afterFilter = after
      ? or(
          gt(m.createdAt, after.timestamp),
          and(
            eq(m.createdAt, after.timestamp),
            or(
              gt(m.conversationId, afterConversationId),
              and(
                eq(m.conversationId, afterConversationId),
                gt(m.id, afterMessageId),
              ),
            ),
          ),
        )
      : undefined;
    const beforeFilter = before
      ? or(
          lt(m.createdAt, before.timestamp),
          and(
            eq(m.createdAt, before.timestamp),
            or(
              lt(m.conversationId, beforeConversationId),
              and(
                eq(m.conversationId, beforeConversationId),
                lt(m.id, beforeMessageId),
              ),
            ),
          ),
        )
      : undefined;
    const beforeOrAtFilter = beforeOrAt
      ? or(
          lt(m.createdAt, beforeOrAt.timestamp),
          and(
            eq(m.createdAt, beforeOrAt.timestamp),
            or(
              lt(m.conversationId, beforeOrAtConversationId),
              and(
                eq(m.conversationId, beforeOrAtConversationId),
                lte(m.id, beforeOrAtMessageId),
              ),
            ),
          ),
        )
      : undefined;
    const canonicalThreadId = threadId
      ? threadIdFor(jids[0] ?? '', threadId, input.providerAccountId)
      : null;
    const selfThreadRootFilter =
      input.includeSelfThreadRoots && !canonicalThreadId
        ? or(
            ...jids.map((jid) =>
              and(
                messageConversationFilter(m, [jid], input.providerAccountId),
                eq(
                  m.threadId,
                  input.providerAccountId
                    ? sql<string>`${`thread:${input.providerAccountId}:${jid}:`} || ${m.externalMessageId}`
                    : sql<string>`${`thread:${jid}:`} || ${m.externalMessageId}`,
                ),
              ),
            ),
          )
        : undefined;
    const threadFilter = input.hasThreadFilter
      ? threadId
        ? messageThreadFilter(m, jids, threadId, input.providerAccountId)
        : input.includeSelfThreadRoots
          ? or(isNull(m.threadId), selfThreadRootFilter)
          : isNull(m.threadId)
      : undefined;
    const directionFilter =
      direction === 'inbound'
        ? eq(m.direction, 'inbound')
        : or(
            eq(m.direction, 'inbound'),
            and(eq(m.direction, 'outbound'), eq(m.deliveryStatus, 'sent')),
          );
    return this.db
      .select({
        id: m.id,
        conversation_id: m.conversationId,
        thread_id: m.threadId,
        external_ref_json: sql<string | null>`${m.externalRefJson}::text`,
        direction: m.direction,
        sender_user_id: m.senderUserId,
        sender_display_name: m.senderDisplayName,
        trust: m.trust,
        created_at: m.createdAt,
        received_at: m.receivedAt,
        delivery_status: m.deliveryStatus,
        delivered_at: m.deliveredAt,
        delivery_error: m.deliveryError,
        payload_json: sql<string | null>`${firstPart.payloadJson}::text`,
        attachments_json: attachmentsJsonForMessage(m.id),
      })
      .from(m)
      .leftJoinLateral(firstPart, sql`true`)
      .where(
        and(
          admissionScope
            ? and(
                messageConversationFilter(
                  m,
                  jids,
                  admissionScope.providerAccountId,
                ),
                exists(
                  this.db
                    .select({ id: items.id })
                    .from(items)
                    .where(
                      and(
                        eq(items.messageId, m.id),
                        eq(items.appId, admissionScope.appId),
                        eq(items.conversationId, admissionScope.conversationId),
                        admissionScope.threadId === null
                          ? isNull(items.threadId)
                          : eq(items.threadId, admissionScope.threadId),
                        admissionScope.agentId === null
                          ? isNull(items.agentId)
                          : eq(items.agentId, admissionScope.agentId),
                        sql`${items.providerAccountId} IS NOT DISTINCT FROM ${admissionScope.providerAccountId}`,
                      ),
                    ),
                ),
              )
            : messageConversationFilter(m, jids, input.providerAccountId),
          input.appId ? eq(m.appId, input.appId) : undefined,
          input.exactProviderAccountId
            ? sql`${m.providerAccountId} IS NOT DISTINCT FROM ${input.providerAccountId}`
            : undefined,
          input.ids ? inArray(m.id, [...input.ids]) : undefined,
          directionFilter,
          afterFilter,
          beforeFilter,
          beforeOrAtFilter,
          threadFilter,
        ),
      )
      .orderBy(
        input.order === 'desc' ? desc(m.createdAt) : asc(m.createdAt),
        input.order === 'desc' ? desc(m.conversationId) : asc(m.conversationId),
        input.order === 'desc' ? desc(m.id) : asc(m.id),
      )
      .limit(input.limit ?? 200);
  }

  /**
   * Which of these top-level messages already have a reply in their own thread.
   * One query for the whole window. A message "has a reply" when its thread
   * holds a delivered row other than the message itself.
   */
  async listRepliedThreadRoots(
    chatJid: string,
    rootExternalIds: readonly string[],
    options: { providerAccountId?: string | null } = {},
  ): Promise<Set<string>> {
    const uniqueIds = [...new Set(rootExternalIds.filter(Boolean))];
    if (uniqueIds.length === 0) return new Set();
    const m = pgSchema.messagesPostgres;
    const threadPrefix = options.providerAccountId
      ? `thread:${options.providerAccountId}:${chatJid}:`
      : `thread:${chatJid}:`;
    const rows = await this.db
      .selectDistinct({ thread_id: m.threadId })
      .from(m)
      .where(
        and(
          messageConversationFilter(m, [chatJid], options.providerAccountId),
          inArray(
            m.threadId,
            uniqueIds.map((id) => `${threadPrefix}${id}`),
          ),
          or(
            eq(m.direction, 'inbound'),
            and(eq(m.direction, 'outbound'), eq(m.deliveryStatus, 'sent')),
          ),
          sql`${m.externalMessageId} IS DISTINCT FROM substr(${m.threadId}, ${threadPrefix.length + 1})`,
        ),
      );
    return new Set(
      rows.flatMap((row) =>
        row.thread_id?.startsWith(threadPrefix)
          ? [row.thread_id.slice(threadPrefix.length)]
          : [],
      ),
    );
  }

  async hasSentBotMessage(
    chatJid: string,
    input: {
      providerAccountId?: string | null;
      threadId?: string;
      externalMessageId?: string;
    },
  ): Promise<boolean> {
    const m = pgSchema.messagesPostgres;
    const isMessage = (id: string) =>
      or(
        eq(m.externalMessageId, id),
        sql`${m.externalRefJson}::jsonb->'external_message_ids' @> ${JSON.stringify([id])}::jsonb`,
      );
    const [row] = await this.db
      .select({ id: m.id })
      .from(m)
      .where(
        and(
          messageConversationFilter(m, [chatJid], input.providerAccountId),
          eq(m.direction, 'outbound'),
          inArray(m.deliveryStatus, ['sent', 'partially_sent']),
          input.threadId
            ? or(
                messageThreadFilter(
                  m,
                  [chatJid],
                  input.threadId,
                  input.providerAccountId,
                ),
                isMessage(input.threadId),
              )
            : undefined,
          input.externalMessageId
            ? isMessage(input.externalMessageId)
            : undefined,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async listThreadIds(
    chatJid: string,
    options: { providerAccountId?: string | null } = {},
  ): Promise<Array<string | null>> {
    const m = pgSchema.messagesPostgres;
    const rows = await this.db
      .select({
        thread_id: m.threadId,
        external_ref_json: sql<string | null>`min(${m.externalRefJson}::text)`,
      })
      .from(m)
      .where(messageConversationFilter(m, [chatJid], options.providerAccountId))
      .groupBy(m.threadId)
      .orderBy(sql`${m.threadId} ASC NULLS FIRST`);
    return rows.map((row) => {
      if (!row.thread_id) return null;
      return publicThreadIdForRow(
        chatJid,
        row.thread_id,
        row.external_ref_json,
      );
    });
  }

  async getLastBotMessageRow(
    chatJid: string,
    options: { providerAccountId?: string | null } = {},
  ): Promise<CanonicalOpsMessageRow | undefined> {
    const m = pgSchema.messagesPostgres;
    const p = pgSchema.messagePartsPostgres;
    const rows = await this.db
      .select({
        id: m.id,
        conversation_id: m.conversationId,
        thread_id: m.threadId,
        external_ref_json: sql<string | null>`${m.externalRefJson}::text`,
        direction: m.direction,
        sender_user_id: m.senderUserId,
        sender_display_name: m.senderDisplayName,
        trust: m.trust,
        created_at: m.createdAt,
        received_at: m.receivedAt,
        delivery_status: m.deliveryStatus,
        delivered_at: m.deliveredAt,
        delivery_error: m.deliveryError,
        payload_json: sql<string | null>`${p.payloadJson}::text`,
        attachments_json: attachmentsJsonForMessage(m.id),
      })
      .from(m)
      .innerJoin(p, and(eq(p.messageId, m.id), eq(p.ordinal, 0)))
      .where(
        and(
          messageConversationFilter(m, [chatJid], options.providerAccountId),
          eq(m.trust, 'system'),
        ),
      )
      .orderBy(desc(m.createdAt), desc(m.id))
      .limit(1);
    return rows[0];
  }
}

async function missingProviderAttachmentCleanup(): Promise<never> {
  throw new Error('Provider attachment cleanup dependency is not configured');
}

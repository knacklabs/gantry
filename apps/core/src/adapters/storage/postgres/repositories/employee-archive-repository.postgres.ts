import { randomUUID } from 'node:crypto';
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  inArray,
  sql,
} from 'drizzle-orm';

import * as s from '../schema/schema.js';
import type { EmployeeArchiveKind } from '../schema/employee-archives.js';
import type {
  CanonicalDb,
  CanonicalTx,
} from './canonical-graph-repository.postgres.js';

const archives = s.employeeArchivesPostgres;
const messages = s.employeeArchiveMessagesPostgres;
const items = s.memoryItemsPostgres;

export class PostgresEmployeeArchiveRepository {
  constructor(private readonly db: CanonicalDb) {}

  // The deletion owner supplies its transaction, before deleting channel accounts.
  async archiveWithExecutor(
    tx: CanonicalTx,
    input: {
      appId: string;
      agentId: string;
      folder: string;
      name: string;
      deletedAt: string;
      deletedBy: string;
      keep: EmployeeArchiveKind[];
    },
  ): Promise<string | null> {
    if (input.keep.length === 0) return null;
    const archiveId = `archive:${randomUUID()}`;
    await tx.insert(archives).values({
      id: archiveId,
      appId: input.appId,
      formerAgentId: input.agentId,
      name: input.name,
      deletedAt: input.deletedAt,
      deletedBy: input.deletedBy,
      kindsKept: [...new Set(input.keep)],
    });
    if (input.keep.includes('memory')) {
      // Embeddings predate an ownership column. Match the owning item to include
      // those rows, without ever taking shared items with a null agent_id.
      const ownedItems = tx
        .select({ id: items.id })
        .from(items)
        .where(
          and(eq(items.appId, input.appId), eq(items.agentId, input.agentId)),
        );
      await tx
        .update(s.memoryItemEmbeddingsPostgres)
        .set({ agentId: archiveId })
        .where(inArray(s.memoryItemEmbeddingsPostgres.itemId, ownedItems));
      await tx
        .update(s.memoryEvidencePostgres)
        .set({ agentId: archiveId })
        .where(
          and(
            eq(s.memoryEvidencePostgres.appId, input.appId),
            eq(s.memoryEvidencePostgres.agentId, input.agentId),
          ),
        );
      await tx
        .update(items)
        .set({
          agentId: archiveId,
          status: 'archived',
          updatedAt: input.deletedAt,
        })
        .where(
          and(eq(items.appId, input.appId), eq(items.agentId, input.agentId)),
        );
    }
    if (input.keep.includes('conversations')) {
      // Copy in SQL so parts and attachment refs form one snapshot without an
      // application-sized batch or dependence on live account/conversation FKs.
      const m = s.messagesPostgres;
      const c = s.conversationsPostgres;
      const pa = s.providerAccountsPostgres;
      await tx.insert(messages).select(
        tx
          .select({
            id: sql<string>`${archiveId} || ':' || ${m.id}`.as('id'),
            archiveId: sql<string>`${archiveId}`.as('archive_id'),
            appId: m.appId,
            conversationId: m.conversationId,
            conversationLabel: c.title,
            threadId: m.threadId,
            direction: m.direction,
            senderDisplayName: m.senderDisplayName,
            sentAt: m.createdAt,
            text: sql<string>`COALESCE((SELECT string_agg(p.payload_json->>'text', E'\\n' ORDER BY p.ordinal)
          FROM message_parts p WHERE p.message_id = ${m.id} AND p.kind = 'text'), '')`.as(
              'text',
            ),
            attachments: sql<
              typeof messages.$inferSelect.attachments
            >`COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.file_name,
          'type', a.content_type, 'storageRef', a.storage_ref,
          'workspaceFolder', ${input.folder}::text) ORDER BY a.id)
          FROM message_attachments a WHERE a.message_id = ${m.id}), '[]'::jsonb)`.as(
              'attachments',
            ),
            originalMessageId: m.id,
          })
          .from(m)
          .innerJoin(
            pa,
            and(eq(pa.id, m.providerAccountId), eq(pa.appId, m.appId)),
          )
          .innerJoin(c, and(eq(c.id, m.conversationId), eq(c.appId, m.appId)))
          .where(and(eq(m.appId, input.appId), eq(pa.agentId, input.agentId))),
      );
    }
    return archiveId;
  }

  async list(appId: string) {
    const rows = await this.db
      .select()
      .from(archives)
      .where(eq(archives.appId, appId))
      .orderBy(desc(archives.deletedAt), desc(archives.id));
    return Promise.all(
      rows.map(async (row) => {
        const [messageCounts] = await this.db
          .select({
            messages: count(),
            conversations: countDistinct(messages.conversationId),
          })
          .from(messages)
          .where(
            and(eq(messages.appId, appId), eq(messages.archiveId, row.id)),
          );
        const [memoryCounts] = await this.db
          .select({ memory: count() })
          .from(items)
          .where(and(eq(items.appId, appId), eq(items.agentId, row.id)));
        return {
          ...row,
          deletedAt: new Date(row.deletedAt).toISOString(),
          counts: {
            conversations: messageCounts.conversations,
            messages: messageCounts.messages,
            memory: memoryCounts.memory,
          },
        };
      }),
    );
  }

  async get(appId: string, archiveId: string) {
    const [archive] = await this.db
      .select()
      .from(archives)
      .where(and(eq(archives.appId, appId), eq(archives.id, archiveId)));
    if (!archive) return null;
    const conversations = await this.db
      .select({
        conversationId: messages.conversationId,
        label: messages.conversationLabel,
        messageCount: count(),
      })
      .from(messages)
      .where(and(eq(messages.appId, appId), eq(messages.archiveId, archiveId)))
      .groupBy(messages.conversationId, messages.conversationLabel)
      .orderBy(asc(messages.conversationId));
    const memory = await this.db
      .select({
        id: items.id,
        kind: items.kind,
        key: items.key,
        value: items.valueJson,
      })
      .from(items)
      .where(and(eq(items.appId, appId), eq(items.agentId, archiveId)))
      .orderBy(asc(items.id));
    return {
      ...archive,
      deletedAt: new Date(archive.deletedAt).toISOString(),
      conversations,
      memory,
    };
  }

  async getConversation(
    appId: string,
    archiveId: string,
    conversationId: string,
  ) {
    const rows = await this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.appId, appId),
          eq(messages.archiveId, archiveId),
          eq(messages.conversationId, conversationId),
        ),
      )
      .orderBy(asc(messages.sentAt), asc(messages.id));
    return rows.map((row) => ({
      ...row,
      sentAt: new Date(row.sentAt).toISOString(),
    }));
  }

  // Returning refs, rather than removing bytes here, keeps external cleanup
  // strictly after the transaction commits.
  async delete(
    appId: string,
    archiveId: string,
    kind?: EmployeeArchiveKind,
  ): Promise<{
    attachmentRefs: Array<{ storageRef: string; workspaceFolder: string }>;
  } | null> {
    return this.db.transaction(async (tx) => {
      const [archive] = await tx
        .select()
        .from(archives)
        .where(and(eq(archives.appId, appId), eq(archives.id, archiveId)))
        .for('update');
      if (!archive) return null;
      const attachmentRefs: Array<{
        storageRef: string;
        workspaceFolder: string;
      }> = [];
      if (!kind || kind === 'conversations') {
        const removed = await tx
          .delete(messages)
          .where(
            and(eq(messages.appId, appId), eq(messages.archiveId, archiveId)),
          )
          .returning({ attachments: messages.attachments });
        for (const row of removed)
          for (const attachment of row.attachments) {
            if (attachment.storageRef !== null)
              attachmentRefs.push({
                storageRef: attachment.storageRef,
                workspaceFolder: attachment.workspaceFolder,
              });
          }
      }
      if (!kind || kind === 'memory') {
        const ownedItems = tx
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.appId, appId), eq(items.agentId, archiveId)));
        await tx
          .delete(s.memoryItemEmbeddingsPostgres)
          .where(inArray(s.memoryItemEmbeddingsPostgres.itemId, ownedItems));
        await tx
          .delete(s.memoryEvidencePostgres)
          .where(
            and(
              eq(s.memoryEvidencePostgres.appId, appId),
              eq(s.memoryEvidencePostgres.agentId, archiveId),
            ),
          );
        await tx
          .delete(items)
          .where(and(eq(items.appId, appId), eq(items.agentId, archiveId)));
      }
      const remaining = kind
        ? archive.kindsKept.filter((kept) => kept !== kind)
        : [];
      if (remaining.length)
        await tx
          .update(archives)
          .set({ kindsKept: remaining })
          .where(eq(archives.id, archiveId));
      else await tx.delete(archives).where(eq(archives.id, archiveId));
      return { attachmentRefs };
    });
  }
}

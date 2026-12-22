import { and, count, desc, eq, or, sql } from 'drizzle-orm';

import type { AppId } from '../../../../domain/app/app.js';
import type {
  OwnerAttentionItem,
  OwnerAttentionKind,
  OwnerAttentionRecordInput,
  OwnerAttentionStatus,
} from '../../../../domain/attention/owner-attention.js';
import type { OwnerAttentionRepository } from '../../../../domain/ports/repositories.js';
import { nowIso } from '../../../../shared/time/datetime.js';
import * as pgSchema from '../schema/schema.js';
import type { CanonicalDb } from './canonical-graph-repository.postgres.js';

const items = pgSchema.ownerAttentionItemsPostgres;
type ItemRow = typeof items.$inferSelect;

export class PostgresOwnerAttentionRepository implements OwnerAttentionRepository {
  constructor(private readonly db: CanonicalDb) {}

  async record(input: OwnerAttentionRecordInput): Promise<OwnerAttentionItem> {
    const now = input.now ?? nowIso();
    const wasOpen = sql`${items.status} = 'open'`;
    const [row] = await this.db
      .insert(items)
      .values({
        id: `attention:${globalThis.crypto.randomUUID()}`,
        appId: input.appId,
        kind: input.kind,
        agentId: input.agentId,
        conversationId: input.conversationId ?? null,
        summary: input.summary,
        detailJson: input.detail,
        status: 'open',
        dedupeKey: input.dedupeKey,
        count: 1,
        createdAt: now,
        lastSeenAt: now,
        resolvedAt: null,
      })
      .onConflictDoUpdate({
        target: [items.appId, items.dedupeKey],
        set: {
          count: sql`CASE WHEN ${wasOpen} THEN ${items.count} + 1 ELSE 1 END`,
          createdAt: sql`CASE WHEN ${wasOpen} THEN ${items.createdAt} ELSE excluded.created_at END`,
          status: 'open',
          kind: sql`excluded.kind`,
          agentId: sql`excluded.agent_id`,
          conversationId: sql`excluded.conversation_id`,
          summary: sql`excluded.summary`,
          detailJson: sql`excluded.detail_json`,
          lastSeenAt: sql`excluded.last_seen_at`,
          resolvedAt: null,
        },
      })
      .returning();
    return toItem(row!);
  }

  async listOpen(input: {
    appId: AppId;
    limit?: number;
  }): Promise<OwnerAttentionItem[]> {
    const rows = await this.db
      .select()
      .from(items)
      .where(and(eq(items.appId, input.appId), eq(items.status, 'open')))
      .orderBy(desc(items.lastSeenAt), desc(items.id))
      .limit(Math.max(1, Math.min(input.limit ?? 100, 500)));
    return rows.map(toItem);
  }

  async countOpen(input: { appId: AppId }): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(items)
      .where(and(eq(items.appId, input.appId), eq(items.status, 'open')));
    return Number(row?.value ?? 0);
  }

  async dismiss(input: {
    appId: AppId;
    id: string;
    now?: string;
  }): Promise<boolean> {
    const rows = await this.db
      .update(items)
      .set({ status: 'dismissed', resolvedAt: input.now ?? nowIso() })
      .where(
        and(
          eq(items.appId, input.appId),
          eq(items.id, input.id),
          eq(items.status, 'open'),
        ),
      )
      .returning({ id: items.id });
    return rows.length > 0;
  }

  async resolveByKeyPrefix(input: {
    appId: AppId;
    prefix: string;
    now?: string;
  }): Promise<number> {
    // Match whole key segments: `a:b` resolves `a:b` and `a:b:c`, never
    // `a:bc`. starts_with keeps `_` and `%` in keys literal (LIKE would not).
    const prefix = input.prefix.replace(/:+$/, '');
    if (!prefix) return 0;
    const rows = await this.db
      .update(items)
      .set({ status: 'resolved', resolvedAt: input.now ?? nowIso() })
      .where(
        and(
          eq(items.appId, input.appId),
          eq(items.status, 'open'),
          or(
            eq(items.dedupeKey, prefix),
            sql`starts_with(${items.dedupeKey}, ${`${prefix}:`})`,
          ),
        ),
      )
      .returning({ id: items.id });
    return rows.length;
  }
}

function toItem(row: ItemRow): OwnerAttentionItem {
  return {
    id: row.id,
    appId: row.appId as AppId,
    kind: row.kind as OwnerAttentionKind,
    agentId: row.agentId,
    conversationId: row.conversationId,
    summary: row.summary,
    detail: row.detailJson ?? {},
    status: row.status as OwnerAttentionStatus,
    dedupeKey: row.dedupeKey,
    count: row.count,
    createdAt: toIso(row.createdAt),
    lastSeenAt: toIso(row.lastSeenAt),
    resolvedAt: row.resolvedAt ? toIso(row.resolvedAt) : null,
  };
}

function toIso(value: string): string {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
}

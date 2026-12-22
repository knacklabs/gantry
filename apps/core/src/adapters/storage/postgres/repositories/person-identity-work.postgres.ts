import { and, eq, inArray, isNotNull, max, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { PersonWorkRecord } from '../../../../application/identity/person-identity-service.js';
import * as pgSchema from '../schema/schema.js';

type Db = NodePgDatabase<typeof pgSchema>;

export interface PersonWork {
  work: PersonWorkRecord[];
  lastActiveAt: string | null;
}

function channelName(kind: string, title: string | null): string {
  if (kind === 'direct') return 'Direct message';
  return title ?? 'Unnamed channel';
}

/**
 * Reads, for at most one page of people, which AI employees each person works
 * with: one entry per conversation and employee where the person wrote or is
 * an approver. Last active is the newest participation time, which counts
 * conversations with no active employee too.
 */
export async function listPersonWork(
  db: Db,
  appId: string,
  personIds: string[],
): Promise<Map<string, PersonWork>> {
  const result = new Map<string, PersonWork>(
    personIds.map((id) => [id, { work: [], lastActiveAt: null }]),
  );
  if (personIds.length === 0) return result;
  const p = pgSchema.conversationParticipantsPostgres;
  const a = pgSchema.conversationApproversPostgres;

  const participations = await db
    .select({
      personId: p.userId,
      conversationId: p.conversationId,
      lastActiveAt: max(p.updatedAt),
    })
    .from(p)
    .where(
      and(
        eq(p.appId, appId),
        eq(p.status, 'active'),
        inArray(p.userId, personIds),
      ),
    )
    .groupBy(p.userId, p.conversationId);
  const approvals = await db
    .selectDistinct({ personId: a.personId, conversationId: a.conversationId })
    .from(a)
    .where(
      and(
        eq(a.appId, appId),
        isNotNull(a.personId),
        inArray(a.personId, personIds),
      ),
    );

  // personId -> conversationId -> link
  const links = new Map<
    string,
    Map<string, { role: 'approver' | 'member'; lastActiveAt: string | null }>
  >();
  const linkFor = (personId: string, conversationId: string) => {
    const byConversation = links.get(personId) ?? new Map();
    links.set(personId, byConversation);
    const link = byConversation.get(conversationId) ?? {
      role: 'member' as const,
      lastActiveAt: null,
    };
    byConversation.set(conversationId, link);
    return link;
  };
  for (const row of participations) {
    if (!row.personId || !row.lastActiveAt) continue;
    // max() returns Postgres text, not the ISO form the mapped columns use.
    const lastActiveAt = new Date(row.lastActiveAt).toISOString();
    linkFor(row.personId, row.conversationId).lastActiveAt = lastActiveAt;
    const person = result.get(row.personId)!;
    if (!person.lastActiveAt || lastActiveAt > person.lastActiveAt)
      person.lastActiveAt = lastActiveAt;
  }
  for (const row of approvals) {
    if (!row.personId) continue;
    linkFor(row.personId, row.conversationId).role = 'approver';
  }

  const conversationIds = [
    ...new Set([...links.values()].flatMap((byConv) => [...byConv.keys()])),
  ];
  if (conversationIds.length === 0) return result;
  const i = pgSchema.conversationInstallsPostgres;
  const c = pgSchema.conversationsPostgres;
  const account = pgSchema.providerAccountsPostgres;
  const agent = pgSchema.agentsPostgres;
  const installs = await db
    .selectDistinct({
      conversationId: i.conversationId,
      agentId: agent.id,
      agentName: agent.name,
      provider: account.providerId,
      workspaceName: account.label,
      channelName: c.title,
      channelKind: c.kind,
    })
    .from(i)
    .innerJoin(agent, eq(agent.id, i.agentId))
    .innerJoin(c, eq(c.id, i.conversationId))
    .innerJoin(account, eq(account.id, c.providerAccountId))
    .where(
      and(
        eq(i.appId, appId),
        eq(i.status, 'active'),
        ne(agent.status, 'offboarded'),
        inArray(i.conversationId, conversationIds),
      ),
    );

  for (const [personId, byConversation] of links) {
    const person = result.get(personId)!;
    for (const install of installs) {
      const link = byConversation.get(install.conversationId);
      if (!link) continue;
      person.work.push({
        agentId: install.agentId,
        agentName: install.agentName,
        provider: install.provider,
        workspaceName: install.workspaceName,
        channelName: channelName(install.channelKind, install.channelName),
        channelKind: install.channelKind,
        role: link.role,
        lastActiveAt: link.lastActiveAt,
      });
    }
    // Approver entries first, then the newest activity, then employee name.
    person.work.sort(
      (left, right) =>
        Number(right.role === 'approver') - Number(left.role === 'approver') ||
        (right.lastActiveAt ?? '').localeCompare(left.lastActiveAt ?? '') ||
        left.agentName.localeCompare(right.agentName),
    );
  }
  return result;
}

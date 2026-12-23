import { and, asc, eq, exists, ne, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import * as pgSchema from '../schema/schema.js';

type Db = NodePgDatabase<typeof pgSchema>;

export interface ConversationEmployee {
  id: string;
  name: string;
}

/**
 * The AI employees who work in each conversation, once each and by name.
 * Counts every active install row, including route rows made by the CLI or
 * the runtime. Disabled installs and offboarded employees do not count.
 */
export async function listConversationEmployees(
  db: Db,
  appId: string,
): Promise<Map<string, ConversationEmployee[]>> {
  const install = pgSchema.conversationInstallsPostgres;
  const agent = pgSchema.agentsPostgres;
  const rows = await db
    .selectDistinct({
      conversationId: install.conversationId,
      id: agent.id,
      name: agent.name,
    })
    .from(install)
    .innerJoin(agent, eq(agent.id, install.agentId))
    .where(
      and(
        eq(install.appId, appId),
        eq(install.status, 'active'),
        ne(agent.status, 'offboarded'),
      ),
    )
    .orderBy(asc(agent.name), asc(agent.id));
  const byConversation = new Map<string, ConversationEmployee[]>();
  for (const { conversationId, id, name } of rows) {
    const employees = byConversation.get(conversationId) ?? [];
    employees.push({ id, name });
    byConversation.set(conversationId, employees);
  }
  return byConversation;
}

/**
 * Ids of the app's conversations that have at least one stored message.
 * Probes each conversation through the conversation_id-led message indexes
 * instead of scanning the whole messages table.
 */
export async function listConversationIdsWithMessages(
  db: Db,
  appId: string,
): Promise<Set<string>> {
  const conversation = pgSchema.conversationsPostgres;
  const message = pgSchema.messagesPostgres;
  const rows = await db
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.appId, appId),
        exists(
          db
            .select({ one: sql`1` })
            .from(message)
            .where(eq(message.conversationId, conversation.id)),
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

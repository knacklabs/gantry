import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  AgentDeletionRefused,
  type DeleteAgentInput,
  type DeleteAgentResult,
} from '../../../../application/agents/delete-agent.js';
import { serializePrincipalRef } from '../../../../domain/identity/principal-ref.js';
import { RUNTIME_EVENT_TYPES } from '../../../../domain/events/runtime-event-types.js';
import * as s from '../schema/schema.js';
import type { CanonicalDb } from './canonical-graph-repository.postgres.js';
import { PostgresEmployeeArchiveRepository } from './employee-archive-repository.postgres.js';
import { PostgresRuntimeEventRepository } from './runtime-event-repository.postgres.js';
import { PostgresSettingsRevisionRepository } from './settings-revision-repository.postgres.js';
import { isUniqueViolation } from './worker-coordination-lease.postgres.js';

export class PostgresAgentDeletionRepository {
  constructor(private readonly db: CanonicalDb) {}

  async delete(input: DeleteAgentInput): Promise<DeleteAgentResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const [agent] = await tx
          .select()
          .from(s.agentsPostgres)
          .where(
            and(
              eq(s.agentsPostgres.appId, input.appId),
              eq(s.agentsPostgres.id, input.agentId),
            ),
          )
          .for('update');
        if (!agent)
          throw new AgentDeletionRefused('not_found', 'AI employee not found.');
        if (
          agent.id === input.defaultAgentId ||
          agent.id === 'agent:main_agent'
        )
          throw new AgentDeletionRefused(
            'default',
            'The default AI employee cannot be deleted.',
          );
        const [working] = await tx
          .select({ id: s.agentRunsPostgres.id })
          .from(s.agentRunsPostgres)
          .where(
            and(
              eq(s.agentRunsPostgres.appId, input.appId),
              eq(s.agentRunsPostgres.agentId, input.agentId),
              eq(s.agentRunsPostgres.status, 'leased'),
            ),
          )
          .limit(1);
        if (working)
          throw new AgentDeletionRefused(
            'working',
            `${agent.name} is working. Disable it and try again when its work stops.`,
          );
        const [head] = await tx
          .select()
          .from(s.settingsRevisionsPostgres)
          .where(eq(s.settingsRevisionsPostgres.appId, input.appId))
          .orderBy(desc(s.settingsRevisionsPostgres.revision))
          .for('update')
          .limit(1);
        if ((head?.revision ?? 0) !== input.expectedSettingsRevision)
          throw new AgentDeletionRefused(
            'settings_changed',
            'Settings changed while deleting. Try again.',
          );

        const accounts = await tx
          .select()
          .from(s.providerAccountsPostgres)
          .where(
            and(
              eq(s.providerAccountsPostgres.appId, input.appId),
              eq(s.providerAccountsPostgres.agentId, input.agentId),
            ),
          )
          .for('update');
        const ownedAccounts = sql`SELECT id FROM provider_accounts WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`;
        const ownedRuns = sql`SELECT id FROM agent_runs WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`;
        const ownedJobs = sql`SELECT id FROM jobs WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`;
        const ownedMessages = sql`SELECT id FROM messages WHERE app_id = ${input.appId} AND provider_account_id IN (${ownedAccounts})`;
        const shared = await tx.execute(sql`
          SELECT c.id FROM conversations c WHERE c.app_id = ${input.appId}
          AND c.provider_account_id IN (${ownedAccounts})
          AND EXISTS (SELECT 1 FROM conversation_installs i WHERE i.conversation_id = c.id AND i.agent_id <> ${input.agentId})
          AND NOT EXISTS (SELECT 1 FROM conversation_installs i JOIN provider_accounts p ON p.id = i.provider_account_id
            WHERE i.conversation_id = c.id AND i.agent_id <> ${input.agentId} AND p.agent_id <> ${input.agentId})
        `);
        if (shared.rows.length)
          throw new AgentDeletionRefused(
            'conversation_owner',
            `${agent.name} owns the channel connection for a conversation other employees still use. Remove them from that conversation first.`,
          );

        // All refusal checks precede the first write. Revision insertion is also
        // the concurrency fence: a competing writer rolls this transaction back.
        const revision = await new PostgresSettingsRevisionRepository(
          this.db,
        ).appendSettingsRevisionWithExecutor(tx, {
          appId: input.appId,
          expectedRevision: input.expectedSettingsRevision,
          settingsDocument: input.settingsDocument,
          minReaderVersion: input.minReaderVersion,
          createdBy: input.createdBy,
          note: `AI employee ${agent.name} deleted`,
          now: input.now,
        });
        if (revision.status === 'conflict')
          throw new AgentDeletionRefused(
            'settings_changed',
            'Settings changed while deleting. Try again.',
          );
        const counts: Record<string, number> = {};
        for (const [kind, query] of [
          [
            'memory',
            sql`SELECT count(*)::int AS count FROM memory_items WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`,
          ],
          [
            'conversations',
            sql`SELECT count(DISTINCT conversation_id)::int AS count FROM messages WHERE id IN (${ownedMessages})`,
          ],
          [
            'messages',
            sql`SELECT count(*)::int AS count FROM messages WHERE id IN (${ownedMessages})`,
          ],
        ] as const)
          counts[kind] = Number((await tx.execute(query)).rows[0].count);
        const archiveId = await new PostgresEmployeeArchiveRepository(
          this.db,
        ).archiveWithExecutor(tx, {
          appId: input.appId,
          agentId: input.agentId,
          folder: input.folder,
          name: agent.name,
          deletedAt: input.now,
          deletedBy: serializePrincipalRef(input.actor),
          keep: input.keep,
        });
        const attachmentRefs: DeleteAgentResult['attachmentRefs'] = [];
        if (!input.keep.includes('conversations')) {
          const attachments = await tx.execute(
            sql`SELECT storage_ref FROM message_attachments WHERE message_id IN (${ownedMessages}) AND storage_ref IS NOT NULL`,
          );
          for (const row of attachments.rows)
            attachmentRefs.push({
              storageRef: String(row.storage_ref),
              workspaceFolder: input.folder,
            });
        }
        if (!input.keep.includes('memory')) {
          await tx.execute(
            sql`DELETE FROM memory_item_embeddings WHERE item_id IN (SELECT id FROM memory_items WHERE app_id = ${input.appId} AND agent_id = ${input.agentId})`,
          );
          await tx.execute(
            sql`DELETE FROM memory_evidence WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`,
          );
          await tx.execute(
            sql`DELETE FROM memory_items WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`,
          );
        }

        // Break NO ACTION links before deleting either side. These can point
        // from another employee's state into this employee's completed work.
        await tx.execute(
          sql`UPDATE runtime_events SET run_id = NULL WHERE app_id = ${input.appId} AND run_id IN (${ownedRuns})`,
        );
        await tx.execute(
          sql`UPDATE jobs SET lease_run_id = NULL WHERE app_id = ${input.appId} AND lease_run_id IN (${ownedRuns})`,
        );
        await tx.execute(
          sql`UPDATE job_triggers SET run_id = NULL WHERE app_id = ${input.appId} AND run_id IN (${ownedRuns})`,
        );
        await tx.execute(
          sql`UPDATE agent_async_tasks SET parent_run_id = NULL WHERE app_id = ${input.appId} AND parent_run_id IN (${ownedRuns})`,
        );
        await tx.execute(
          sql`UPDATE agent_async_tasks SET parent_job_id = NULL WHERE app_id = ${input.appId} AND parent_job_id IN (${ownedJobs})`,
        );
        await tx.execute(
          sql`UPDATE permission_decisions SET run_id = NULL WHERE app_id = ${input.appId} AND run_id IN (${ownedRuns})`,
        );
        await tx.execute(
          sql`UPDATE agent_runs SET message_id = NULL WHERE app_id = ${input.appId} AND message_id IN (${ownedMessages})`,
        );
        await tx.execute(sql`UPDATE conversations c SET provider_account_id = (
          SELECT i.provider_account_id FROM conversation_installs i JOIN provider_accounts p ON p.id = i.provider_account_id
          WHERE i.conversation_id = c.id AND i.agent_id <> ${input.agentId} AND p.agent_id <> ${input.agentId} ORDER BY i.id LIMIT 1)
          WHERE c.app_id = ${input.appId} AND c.provider_account_id IN (${ownedAccounts})
          AND EXISTS (SELECT 1 FROM conversation_installs i JOIN provider_accounts p ON p.id = i.provider_account_id
            WHERE i.conversation_id = c.id AND i.agent_id <> ${input.agentId} AND p.agent_id <> ${input.agentId})`);
        const files = await tx
          .delete(s.fileArtifactsPostgres)
          .where(
            and(
              eq(s.fileArtifactsPostgres.appId, input.appId),
              eq(s.fileArtifactsPostgres.agentId, input.agentId),
            ),
          )
          .returning({ ref: s.fileArtifactsPostgres.storageRef });
        const skills = await tx
          .delete(s.skillCatalogPostgres)
          .where(
            and(
              eq(s.skillCatalogPostgres.appId, input.appId),
              eq(s.skillCatalogPostgres.agentId, input.agentId),
            ),
          )
          .returning({ id: s.skillCatalogPostgres.id });
        const browserProfiles = [...new Set(input.browserProfiles)].filter(
          (name) => name !== 'gantry',
        );
        if (browserProfiles.length)
          await tx
            .delete(s.browserProfilesPostgres)
            .where(
              and(
                inArray(s.browserProfilesPostgres.profileName, browserProfiles),
                or(
                  eq(s.browserProfilesPostgres.appId, input.appId),
                  isNull(s.browserProfilesPostgres.appId),
                ),
              ),
            );
        counts.files = files.length;
        counts.skills = skills.length;
        counts.browserProfiles = browserProfiles.length;
        counts.providerAccounts = accounts.length;
        for (const table of [
          'jobs',
          'agent_async_tasks',
          'control_http_webhooks',
          'pending_access_requests',
          'proactive_surfacing_opt_ins',
          'pattern_candidates',
          'live_admission_work_items',
          'memory_candidates',
          'memory_recall_events',
          'memory_review_requests',
          'memory_dream_decisions',
          'memory_dream_runs',
          'memory_embedding_backfill_runs',
          'conversation_installs',
        ]) {
          const removed = await tx.execute(
            sql`DELETE FROM ${sql.identifier(table)} WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}`,
          );
          counts[table] = removed.rowCount ?? 0;
        }
        await tx.execute(
          sql`DELETE FROM outbound_deliveries WHERE app_id = ${input.appId} AND agent_id = ${input.agentId} AND status NOT IN ('sent', 'partially_delivered')`,
        );
        for (const table of [
          'permission_decision_memory',
          'permission_promotion_counters',
        ])
          await tx.execute(
            sql`DELETE FROM ${sql.identifier(table)} WHERE app_id = ${input.appId} AND agent_folder = ${input.folder}`,
          );
        await tx.execute(
          sql`UPDATE pending_interactions SET status = 'cancelled', resolved_at = ${input.now} WHERE app_id = ${input.appId} AND source_agent_folder = ${input.folder} AND status = 'pending'`,
        );

        await tx.execute(
          sql`UPDATE permission_prompts SET settlement_state = 'cancelled', settled_at = ${input.now}, updated_at = ${input.now} WHERE app_id = ${input.appId} AND source_agent_folder = ${input.folder} AND settlement_state IN ('open', 'claimed')`,
        );

        // Only Gantry owns these values. Other account references and MCP
        // definitions keep shared names alive; model credentials are untouched.
        const secretNames = new Set<string>();
        const retainedNames = new Set<string>();
        const collect = (refs: Record<string, string>, target: Set<string>) => {
          for (const ref of Object.values(refs))
            if (ref.startsWith('gantry-secret:'))
              target.add(ref.slice('gantry-secret:'.length));
        };
        for (const account of accounts)
          collect(JSON.parse(account.runtimeSecretRefsJson), secretNames);
        for (const account of Object.values(input.providerAccounts))
          collect(
            account.runtimeSecretRefs,
            account.agentId === input.folder ? secretNames : retainedNames,
          );
        const otherAccounts = await tx
          .select()
          .from(s.providerAccountsPostgres)
          .where(eq(s.providerAccountsPostgres.appId, input.appId));
        for (const account of otherAccounts)
          if (account.agentId !== input.agentId)
            collect(JSON.parse(account.runtimeSecretRefsJson), retainedNames);
        const servers = await tx
          .select()
          .from(s.mcpServersPostgres)
          .where(eq(s.mcpServersPostgres.appId, input.appId));
        for (const server of servers)
          for (const ref of JSON.parse(server.credentialRefsJson) as Array<{
            name: string;
          }>)
            retainedNames.add(ref.name.replace(/^gantry-secret:/, ''));
        const removable = [...secretNames].filter(
          (name) => !retainedNames.has(name),
        );
        if (removable.length)
          await tx
            .delete(s.capabilitySecretsPostgres)
            .where(
              and(
                eq(s.capabilitySecretsPostgres.appId, input.appId),
                inArray(s.capabilitySecretsPostgres.name, removable),
              ),
            );
        await tx
          .delete(s.providerAccountsPostgres)
          .where(
            and(
              eq(s.providerAccountsPostgres.appId, input.appId),
              eq(s.providerAccountsPostgres.agentId, input.agentId),
            ),
          );
        const people = await tx
          .update(s.usersPostgres)
          .set({ status: 'offboarded', updatedAt: input.now })
          .where(
            and(
              eq(s.usersPostgres.appId, input.appId),
              eq(s.usersPostgres.agentId, input.agentId),
              eq(s.usersPostgres.kind, 'service'),
            ),
          )
          .returning({ id: s.usersPostgres.id });
        if (people.length)
          await tx
            .update(s.userAliasesPostgres)
            .set({
              retiredAt: input.now,
              retiredBy: serializePrincipalRef(input.actor),
              updatedAt: input.now,
            })
            .where(
              and(
                eq(s.userAliasesPostgres.appId, input.appId),
                inArray(
                  s.userAliasesPostgres.userId,
                  people.map((person) => person.id),
                ),
                isNull(s.userAliasesPostgres.retiredAt),
              ),
            );
        await tx
          .delete(s.agentsPostgres)
          .where(eq(s.agentsPostgres.id, input.agentId));
        await new PostgresRuntimeEventRepository(
          this.db,
        ).appendRuntimeEventWithExecutor(tx, {
          appId: input.appId as never,
          eventType: RUNTIME_EVENT_TYPES.IDENTITY_DELETED,
          actor: input.actor,
          payload: {
            agentId: agent.id,
            folder: input.folder,
            name: agent.name,
            counts,
            keep: input.keep,
            browserProfiles,
            deletedAt: input.now,
          },
          createdAt: input.now as never,
        });
        return {
          id: agent.id,
          name: agent.name,
          counts,
          archiveId,
          settingsRevision: revision.revision.revision,
          providerAccountIds: accounts.map((account) => account.id),
          fileRefs: files.map((file) => file.ref),
          skillIds: skills.map((skill) => skill.id),
          browserProfiles,
          attachmentRefs,
        };
      });
    } catch (error) {
      // Only the settings revision's unique key represents a settings race.
      if (
        isUniqueViolation(error) &&
        String(
          (error as { cause?: { constraint?: string } }).cause?.constraint ??
            '',
        ).includes('settings_revisions')
      )
        throw new AgentDeletionRefused(
          'settings_changed',
          'Settings changed while deleting. Try again.',
        );
      throw error;
    }
  }
}

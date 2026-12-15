import {
  and,
  count,
  countDistinct,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';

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
        const ownedAccounts = tx
          .select({ id: s.providerAccountsPostgres.id })
          .from(s.providerAccountsPostgres)
          .where(
            and(
              eq(s.providerAccountsPostgres.appId, input.appId),
              eq(s.providerAccountsPostgres.agentId, input.agentId),
            ),
          );
        const ownedRuns = tx
          .select({ id: s.agentRunsPostgres.id })
          .from(s.agentRunsPostgres)
          .where(
            and(
              eq(s.agentRunsPostgres.appId, input.appId),
              eq(s.agentRunsPostgres.agentId, input.agentId),
            ),
          );
        const ownedJobs = tx
          .select({ id: s.canonicalJobsPostgres.id })
          .from(s.canonicalJobsPostgres)
          .where(
            and(
              eq(s.canonicalJobsPostgres.appId, input.appId),
              eq(s.canonicalJobsPostgres.agentId, input.agentId),
            ),
          );
        const ownedMessages = tx
          .select({ id: s.messagesPostgres.id })
          .from(s.messagesPostgres)
          .where(
            and(
              eq(s.messagesPostgres.appId, input.appId),
              inArray(s.messagesPostgres.providerAccountId, ownedAccounts),
            ),
          );
        const shared = await tx
          .select({ id: s.conversationsPostgres.id })
          .from(s.conversationsPostgres)
          .where(
            and(
              eq(s.conversationsPostgres.appId, input.appId),
              inArray(s.conversationsPostgres.providerAccountId, ownedAccounts),
              sql`
          EXISTS (SELECT 1 FROM conversation_installs i WHERE i.conversation_id = ${s.conversationsPostgres.id} AND i.agent_id <> ${input.agentId})
          AND NOT EXISTS (SELECT 1 FROM conversation_installs i JOIN provider_accounts p ON p.id = i.provider_account_id
            WHERE i.conversation_id = ${s.conversationsPostgres.id} AND i.agent_id <> ${input.agentId} AND p.agent_id <> ${input.agentId})
        `,
            ),
          );
        if (shared.length)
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
        const [memoryCount] = await tx
          .select({ count: count() })
          .from(s.memoryItemsPostgres)
          .where(
            and(
              eq(s.memoryItemsPostgres.appId, input.appId),
              eq(s.memoryItemsPostgres.agentId, input.agentId),
            ),
          );
        const [messageCounts] = await tx
          .select({
            messages: count(),
            conversations: countDistinct(s.messagesPostgres.conversationId),
          })
          .from(s.messagesPostgres)
          .where(inArray(s.messagesPostgres.id, ownedMessages));
        counts.memory = memoryCount.count;
        counts.messages = messageCounts.messages;
        counts.conversations = messageCounts.conversations;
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
          const attachments = await tx
            .select({ storageRef: s.messageAttachmentsPostgres.storageRef })
            .from(s.messageAttachmentsPostgres)
            .where(
              and(
                inArray(s.messageAttachmentsPostgres.messageId, ownedMessages),
                isNotNull(s.messageAttachmentsPostgres.storageRef),
              ),
            );
          for (const row of attachments)
            attachmentRefs.push({
              storageRef: row.storageRef!,
              workspaceFolder: input.folder,
            });
        }
        if (!input.keep.includes('memory')) {
          const ownedItems = tx
            .select({ id: s.memoryItemsPostgres.id })
            .from(s.memoryItemsPostgres)
            .where(
              and(
                eq(s.memoryItemsPostgres.appId, input.appId),
                eq(s.memoryItemsPostgres.agentId, input.agentId),
              ),
            );
          await tx
            .delete(s.memoryItemEmbeddingsPostgres)
            .where(inArray(s.memoryItemEmbeddingsPostgres.itemId, ownedItems));
          await tx
            .delete(s.memoryEvidencePostgres)
            .where(
              and(
                eq(s.memoryEvidencePostgres.appId, input.appId),
                eq(s.memoryEvidencePostgres.agentId, input.agentId),
              ),
            );
          await tx
            .delete(s.memoryItemsPostgres)
            .where(
              and(
                eq(s.memoryItemsPostgres.appId, input.appId),
                eq(s.memoryItemsPostgres.agentId, input.agentId),
              ),
            );
        }

        // Break NO ACTION links before deleting either side. These can point
        // from another employee's state into this employee's completed work.
        await tx
          .update(s.runtimeEventsPostgres)
          .set({ runId: null })
          .where(
            and(
              eq(s.runtimeEventsPostgres.appId, input.appId),
              inArray(s.runtimeEventsPostgres.runId, ownedRuns),
            ),
          );
        await tx
          .update(s.canonicalJobsPostgres)
          .set({ leaseRunId: null })
          .where(
            and(
              eq(s.canonicalJobsPostgres.appId, input.appId),
              inArray(s.canonicalJobsPostgres.leaseRunId, ownedRuns),
            ),
          );
        await tx
          .update(s.canonicalJobTriggersPostgres)
          .set({ runId: null })
          .where(
            and(
              eq(s.canonicalJobTriggersPostgres.appId, input.appId),
              inArray(s.canonicalJobTriggersPostgres.runId, ownedRuns),
            ),
          );
        await tx
          .update(s.agentAsyncTasksPostgres)
          .set({ parentRunId: null })
          .where(
            and(
              eq(s.agentAsyncTasksPostgres.appId, input.appId),
              inArray(s.agentAsyncTasksPostgres.parentRunId, ownedRuns),
            ),
          );
        await tx
          .update(s.agentAsyncTasksPostgres)
          .set({ parentJobId: null })
          .where(
            and(
              eq(s.agentAsyncTasksPostgres.appId, input.appId),
              inArray(s.agentAsyncTasksPostgres.parentJobId, ownedJobs),
            ),
          );
        await tx
          .update(s.permissionDecisionsPostgres)
          .set({ runId: null })
          .where(
            and(
              eq(s.permissionDecisionsPostgres.appId, input.appId),
              inArray(s.permissionDecisionsPostgres.runId, ownedRuns),
            ),
          );
        await tx
          .update(s.agentRunsPostgres)
          .set({ messageId: null })
          .where(
            and(
              eq(s.agentRunsPostgres.appId, input.appId),
              inArray(s.agentRunsPostgres.messageId, ownedMessages),
            ),
          );
        await tx
          .update(s.conversationsPostgres)
          .set({
            providerAccountId: sql`(
          SELECT i.provider_account_id FROM conversation_installs i JOIN provider_accounts p ON p.id = i.provider_account_id
          WHERE i.conversation_id = ${s.conversationsPostgres.id} AND i.agent_id <> ${input.agentId} AND p.agent_id <> ${input.agentId} ORDER BY i.id LIMIT 1)`,
          })
          .where(
            and(
              eq(s.conversationsPostgres.appId, input.appId),
              inArray(s.conversationsPostgres.providerAccountId, ownedAccounts),
              sql`EXISTS (SELECT 1 FROM conversation_installs i JOIN provider_accounts p ON p.id = i.provider_account_id
            WHERE i.conversation_id = ${s.conversationsPostgres.id} AND i.agent_id <> ${input.agentId} AND p.agent_id <> ${input.agentId})`,
            ),
          );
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
        for (const [name, table] of [
          ['jobs', s.canonicalJobsPostgres],
          ['agent_async_tasks', s.agentAsyncTasksPostgres],
          ['control_http_webhooks', s.controlHttpWebhooksPostgres],
          ['pending_access_requests', s.pendingAccessRequestsPostgres],
          ['proactive_surfacing_opt_ins', s.proactiveSurfacingOptInsPostgres],
          ['pattern_candidates', s.patternCandidatesPostgres],
          ['live_admission_work_items', s.liveAdmissionWorkItemsPostgres],
          ['memory_candidates', s.memoryCandidatesPostgres],
          ['memory_recall_events', s.memoryRecallEventsPostgres],
          ['memory_review_requests', s.memoryReviewRequestsPostgres],
          ['memory_dream_decisions', s.memoryDreamDecisionsPostgres],
          ['memory_dream_runs', s.memoryDreamRunsPostgres],
          [
            'memory_embedding_backfill_runs',
            s.memoryEmbeddingBackfillRunsPostgres,
          ],
          ['conversation_installs', s.conversationInstallsPostgres],
        ] as const) {
          const removed = await tx
            .delete(table)
            .where(
              and(
                eq(table.appId, input.appId),
                eq(table.agentId, input.agentId),
              ),
            );
          counts[name] = removed.rowCount ?? 0;
        }
        await tx
          .delete(s.outboundDeliveriesPostgres)
          .where(
            and(
              eq(s.outboundDeliveriesPostgres.appId, input.appId),
              eq(s.outboundDeliveriesPostgres.agentId, input.agentId),
              notInArray(s.outboundDeliveriesPostgres.status, [
                'sent',
                'partially_delivered',
              ]),
            ),
          );
        for (const table of [
          s.permissionDecisionMemoryPostgres,
          s.permissionPromotionCountersPostgres,
        ])
          await tx
            .delete(table)
            .where(
              and(
                eq(table.appId, input.appId),
                eq(table.agentFolder, input.folder),
              ),
            );
        await tx
          .update(s.pendingInteractionsPostgres)
          .set({ status: 'cancelled', resolvedAt: input.now })
          .where(
            and(
              eq(s.pendingInteractionsPostgres.appId, input.appId),
              eq(s.pendingInteractionsPostgres.sourceAgentFolder, input.folder),
              eq(s.pendingInteractionsPostgres.status, 'pending'),
            ),
          );
        await tx
          .update(s.permissionPromptsPostgres)
          .set({
            settlementState: 'cancelled',
            settledAt: input.now,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(s.permissionPromptsPostgres.appId, input.appId),
              eq(s.permissionPromptsPostgres.sourceAgentFolder, input.folder),
              inArray(s.permissionPromptsPostgres.settlementState, [
                'open',
                'claimed',
              ]),
            ),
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
